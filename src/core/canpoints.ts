/**
 * The splices of a CAN bus, all at once: how far along the trunk each one is,
 * the node it goes to, and how long the stub to that node is. What is given is
 * how the bus should be, and it is made so: splices are put in, taken out and
 * moved along the trunk as the list says.
 */
import { segmentPath } from "./branchpath";
import { cableKey, deleteCable, findCable, renameCable } from "./cables";
import {
  busOfSplice,
  conductorsOf,
  eachOf,
  jointsOf,
  leadOf,
  mmText,
  pairOf,
  readCanBus,
  wiresBetween,
  type CanBus,
  type CanNode,
  type CanPair,
  type CanPoint,
  type CanTrunk,
} from "./canbus";
import {
  addCanNode,
  anchorOf,
  cutLength,
  moveSplice,
  spliceCan,
  type CanOutcome,
  type CanRefusal,
  type SplicePlace,
} from "./cansplice";
import { cavityTables, cell, DEST_RE, destLabel, type CavityTable } from "./cavity";
import { cloneDoc, findNode, findSegment, isLineSplice, nodeDegree, segmentsOf } from "./doc";
import { polylineLength } from "./geometry";
import { parseLengthMm } from "./length";
import { rowNet } from "./netgraph";
import { findNet } from "./nets";
import { endpointConnector, findPath, pathNodes } from "./routing";
import { deleteConnector, disconnectWire } from "./rewire";
import type { HarnessDoc, HNode } from "./types";
import { addLengthColumn, setWireLengths } from "./wirelengths";
import type { Translate } from "@/i18n";

export interface CanPlan {
  points: readonly CanPoint[];
  /** from one end to the other */
  total: string;
}

/**
 * What is written about a bus, measured from its other end. Null when there
 * are distances and the whole length is not known, as nothing can be told then.
 */
export function turnPlan(plan: CanPlan): CanPlan | null {
  const total = parseLengthMm(plan.total);
  const points = plan.points.map((point): CanPoint | null => {
    if (!point.at.trim()) return point;
    const at = parseLengthMm(point.at);
    return at === null || total === null || at >= total ? null : { ...point, at: mmText(total - at) };
  });
  const known = points.filter((point) => point !== null);
  return known.length === points.length ? { ...plan, points: known.reverse() } : null;
}

/**
 * Points in the order they come along the trunk, whatever order they were
 * written in. One nobody has measured stays after the one it was written after.
 */
export function inTrunkOrder<T>(points: readonly T[], at: (point: T) => number | null): T[] {
  const runs: { at: number; points: T[] }[] = [{ at: -1, points: [] }];
  for (const point of points) {
    const mm = at(point);
    if (mm === null) runs.at(-1)!.points.push(point);
    else runs.push({ at: mm, points: [point] });
  }
  return runs.sort((a, b) => a.at - b.at).flatMap((run) => run.points);
}

export type CanPointsOutcome =
  | {
      ok: true;
      /** names of the splices made, in order */
      splices: string[];
      /** the connectors made for nodes that were not on the drawing, with their tables */
      made: { node: string; table: string }[];
    }
  /** `row` is the point it is about, counting from zero in the order given */
  | ((CanRefusal | { ok: false; reason: "length" | "same" | "total" }) & { row: number });

/**
 * Makes a bus have the splices given, and no others. A splice that is there keeps
 * its name and its wires, and one whose place among the others changes is taken
 * out and put back where it goes. Mutates the document only when all of it can be
 * done, so it is tried first on a copy.
 */
export function applyCanPoints(
  doc: HarnessDoc,
  t: Translate,
  trunk: CanTrunk,
  plan: CanPlan,
): CanPointsOutcome {
  const trial = make(cloneDoc(doc), t, trunk, plan);
  return trial.ok ? make(doc, t, trunk, plan) : trial;
}

/** Millimetres, `null` for nothing written, `undefined` for something that is no length. */
const read = (value: string): number | null | undefined =>
  value.trim() ? (parseLengthMm(value) ?? undefined) : null;

interface Row {
  /** where it was in the list */
  row: number;
  point: CanPoint;
  at: number | null;
  stubs: (number | null)[];
}

/** The plan as numbers, in the order of the trunk, or what is wrong with it. */
function readPlan(
  plan: CanPlan,
): { rows: Row[]; total: number | null } | Extract<CanPointsOutcome, { ok: false }> {
  const rows: Row[] = [];
  for (const [row, point] of plan.points.entries()) {
    const at = read(point.at);
    const stubs = point.nodes.map((node) => read(node.stub));
    if (at === undefined || stubs.includes(undefined) || read(point.stub ?? "") === undefined)
      return { ok: false, reason: "length", row };
    rows.push({ row, point, at, stubs: stubs as Row["stubs"] });
  }
  const total = read(plan.total);
  if (total === undefined) return { ok: false, reason: "length", row: rows.length };
  const sorted = inTrunkOrder(rows, (r) => r.at);
  let reached = 0;
  for (const { at, row } of sorted) {
    if (at === null) continue;
    if (at === reached) return { ok: false, reason: "same", row };
    reached = at;
  }
  if (total !== null && total <= reached) return { ok: false, reason: "total", row: rows.length };
  return { rows: sorted, total };
}

function make(doc: HarnessDoc, t: Translate, trunk: CanTrunk, plan: CanPlan): CanPointsOutcome {
  const bus = readCanBus(doc, trunk);
  const asked = readPlan(plan);
  if ("ok" in asked) return asked;
  const { rows, total } = asked;
  const there = new Map(bus?.points.map((point, i) => [point.splice!, { point, i }]));
  if (!bus || rows.some((r) => r.point.splice && !there.has(r.point.splice)))
    return { ok: false, reason: "gone", row: 0 };

  const written = [total, ...rows.flatMap((r) => [r.at, ...r.stubs])];
  if (written.some((mm) => mm !== null)) addLengthColumn(doc, t("table.head.length"));

  const outcome = {
    ok: true as const,
    splices: [] as string[],
    made: [] as { node: string; table: string }[],
  };
  const wasAt = new Map(bus.points.map((point) => [point.name!, point.at]));
  const cables = trunkCables(doc, bus);
  const staying = longestRun(rows.flatMap((r) => (r.point.splice ? [there.get(r.point.splice)!.i] : [])));
  const stays = (r: Row): boolean => !!r.point.splice && staying.has(there.get(r.point.splice)!.i);
  const out = new Map<string, TakenOut>();
  for (const [id, { point, i }] of there) {
    if (staying.has(i)) continue;
    const taken = takeOut(doc, point);
    if (!taken) return { ok: false, reason: "gone", row: 0 };
    out.set(id, taken);
  }
  // every stub that goes is off before any is put on, so that two splices can change nodes
  const changes = new Map<string, NodeChange>();
  for (const r of rows.filter(stays)) {
    const change = dropNodes(doc, there.get(r.point.splice!)!.point, r.point.nodes);
    if (!change) return { ok: false, reason: "gone", row: r.row };
    changes.set(r.point.splice!, change);
  }

  // on the drawing, those that stay are where they were unless what is known of their place changed
  const settled = (r: Row): boolean =>
    stays(r) &&
    (r.at === null ||
      total === null ||
      (mmText(r.at) === wasAt.get(r.point.name!) && mmText(total) === bus.total));
  const legs: { ends: [CanPair, CanPair]; mm: number | null; same: boolean }[] = [];
  let [behind, from, same]: [CanPair, number | null, boolean] = [bus.pins[0], 0, true];
  for (const [i, r] of rows.entries()) {
    const { row, point, at } = r;
    const later = rows.slice(i);
    const next = later.findIndex((other, n) => n > 0 && settled(other));
    const ahead = later[next];
    const place = (connector: string | undefined, own?: string): SplicePlace | null =>
      placeFor(doc, [leadOf(behind), ahead ? ahead.point.name! : leadOf(bus.pins[1])], connector, {
        from,
        at,
        to: ahead ? ahead.at : total,
        left: next < 0 ? later.length : next,
        own,
        spot: point.spot,
      });
    let name = point.name ?? "";
    if (stays(r)) {
      const splice = findNode(doc, point.splice ?? "")!;
      const done = addNodes(doc, t, splice, changes.get(splice.id)!);
      if (!done.ok) return { ...done, row };
      outcome.made.push(...done.made);
      if (!settled(r)) {
        const connectors = point.nodes.map((node) => node.connector);
        const spot = place(connectors[0], splice.id);
        const here = anchorOf(doc, splice).id;
        const stay = !spot || ("node" in spot && spot.node === here);
        if (!stay && !moveSplice(doc, splice, connectors, () => place(connectors[0])))
          return { ok: false, reason: "gone", row };
      }
    } else {
      const [first, ...others] = point.nodes;
      const spot = place(first?.connector);
      if (!spot) return { ok: false, reason: "gone", row };
      const beyond = later.slice(1).find(stays);
      const end = beyond ? pairOf(beyond.point.name!, behind) : bus.pins[1];
      const wires = wiresBetween(behind, end);
      const old = point.splice === undefined ? undefined : out.get(point.splice);
      const cut = spliceCan(doc, t, spot, { wires }, first, old?.node);
      if (!cut.ok) return { ...cut, row };
      if (cut.made) outcome.made.push(cut.made);
      for (const node of others) {
        const more = addCanNode(doc, t, cut.splice, node);
        if (!more.ok) return { ...more, row };
        if (more.made) outcome.made.push(more.made);
      }
      name = cut.name;
      if (old) old.restore(doc);
      else outcome.splices.push(name);
    }
    const shown = doc.nodes.find((n) => isLineSplice(n) && n.name.trim() === name);
    const stub = point.nodes.length ? null : read(point.stub ?? "");
    if (shown && stub) shown.stub = mmText(stub);
    else delete shown?.stub;
    const own = pairOf(name, behind);
    const kept = wasAt.has(name) && stays(r) && (at === null ? "" : mmText(at)) === wasAt.get(name);
    legs.push({ ends: [behind, own], mm: gap(from, at), same: same && kept });
    [behind, from, same] = [own, at, kept];
    const had = stays(r) ? there.get(point.splice!)!.point.nodes : [];
    for (const [n, node] of point.nodes.entries()) {
      const { connector, pins } = node;
      const pin = eachOf(conductorsOf(own), (c) => `${connector}.${pins[c]}`);
      const mm = r.stubs[n]!;
      const was = had.find((other) => samePlace(other, node));
      legs.push({ ends: [own, pin], mm, same: was?.stub === (mm === null ? "" : mmText(mm)) });
    }
  }
  const whole = (total === null ? "" : mmText(total)) === bus.total;
  legs.push({ ends: [behind, bus.pins[1]], mm: gap(from, total), same: same && whole });
  for (const { ends, mm, same: untouched } of legs) {
    // a piece nobody has told how long it is keeps what its tables say, which may be known without the rest
    if (mm === null && untouched) continue;
    const wires = Object.values(wiresBetween(...ends));
    setWireLengths(doc, wires, mm === null ? "" : mmText(mm));
  }
  if (out.size) nameTrunk(doc, bus, cables);
  measureFrom(doc, bus, outcome.splices[0] ?? rows[0]?.point.name);
  return outcome;
}

/** The most of the splices that are in the same order as before, by where they were on the bus. */
function longestRun(places: readonly number[]): Set<number> {
  let best: number[] = [];
  const runs: number[][] = [];
  for (const place of places) {
    const before = runs.filter((run) => run.at(-1)! < place).sort((a, b) => b.length - a.length)[0] ?? [];
    const run = [...before, place];
    runs.push(run);
    if (run.length > best.length) best = run;
  }
  return new Set(best);
}

/* ---------------- taking out and putting back ---------------- */

interface TakenOut {
  node: Pick<HNode, "id" | "name">;
  /** gives it back what it had besides its wires, once it is in the bus again */
  restore(doc: HarnessDoc): void;
}

/** Takes a splice out of its bus, which goes on without it. Null when nobody can tell which wires were the trunk. */
function takeOut(doc: HarnessDoc, point: CanPoint): TakenOut | null {
  const node = findNode(doc, point.splice ?? "");
  const [name, before] = [point.name!, trunkLegs(doc, point.name!)];
  if (!node || !before) return null;
  const stubs = point.nodes.map((n) => ({ connector: n.connector, cable: dropStub(doc, node, n) }));
  const placed = doc.schematic?.[name];
  const refs = node.refs;
  deleteConnector(doc, name, node.id);
  // the two ends it was between go to each other now
  const [a, b] = before;
  const joined = cavityTables(doc).some(
    (ct) =>
      [a, b].includes(ct.owner) &&
      ct.table.rows.some((r) => [a, b].includes(endpointConnector(destLabel(r, ct.cols)))),
  );
  if (!joined || stubs.some((s) => s.cable === null)) return null;
  return {
    node: { id: node.id, name },
    restore(now) {
      const back = findNode(now, node.id);
      if (back) back.refs = refs;
      if (placed) (now.schematic ??= {})[name] = placed;
      for (const { connector, cable } of stubs) {
        const piece = cableTo(now, name, connector);
        if (cable && piece && !findCable(now, cable)) renameCable(now, piece, cable);
      }
    },
  };
}

/** The joint of a splice that stands for all of them. */
const leadJoint = (doc: HarnessDoc, splice: string): string =>
  jointsOf(doc.nodes.find((n) => isLineSplice(n) && n.name.trim() === splice))[0]!;

/** The connectors or splices on the two sides of a splice. */
function trunkLegs(doc: HarnessDoc, splice: string): [string, string] | null {
  const ct = cavityTables(doc).find((c) => c.owner === splice);
  const [a, b] = (ct?.table.rows ?? [])
    .filter((r) => cell(r, ct!.cols.cavity) === leadJoint(doc, splice))
    .map((r) => endpointConnector(destLabel(r, ct!.cols)));
  return a && b ? [a, b] : null;
}

/** The cable of the wire, or of H, from a splice to a connector or another splice. */
function cableTo(doc: HarnessDoc, splice: string, connector: string): string {
  const joint = leadJoint(doc, splice);
  const ct = cavityTables(doc).find((c) => c.owner === splice);
  const row = ct?.table.rows.find(
    (r) => cell(r, ct.cols.cavity) === joint && endpointConnector(destLabel(r, ct.cols)) === connector,
  );
  return row ? cell(row, ct!.cols.cable) : "";
}

/** The cables of the pieces of a trunk, from one end to the other. */
function trunkCables(doc: HarnessDoc, bus: CanBus): string[] {
  const names = bus.points.map((p) => p.name!);
  return names.length
    ? [...names, bus.ends[1]].map((name, i) => cableTo(doc, i ? names[i - 1]! : name, i ? name : bus.ends[0]))
    : [];
}

/** After splices changed places, the pieces of the trunk are called as they were from one end to the other. */
function nameTrunk(doc: HarnessDoc, bus: CanBus, names: readonly string[]): void {
  const now = readCanBus(doc, firstLeg(doc, bus));
  const pieces = now ? trunkCables(doc, now) : [];
  const different = (list: readonly string[]): boolean =>
    list.every(Boolean) && new Set(list.map(cableKey)).size === list.length;
  if (pieces.length !== names.length || !different(pieces) || !different(names)) return;
  const taken = names.some((name) => findCable(doc, name) && !pieces.map(cableKey).includes(cableKey(name)));
  if (taken) return;
  pieces.forEach((piece, i) => void renameCable(doc, piece, `\u0000${i}`));
  names.forEach((name, i) => void renameCable(doc, `\u0000${i}`, name));
}

/** The first piece of a bus as the tables have it now. */
function firstLeg(doc: HarnessDoc, bus: CanBus): CanTrunk {
  const [start] = bus.pins;
  const next = (c: string): string => {
    const [, connector, cavity] = DEST_RE.exec(start[c]!) ?? [];
    const ct = cavityTables(doc).find((x) => x.owner === connector);
    const row = ct?.table.rows.find((r) => cell(r, ct.cols.cavity) === cavity);
    return row ? destLabel(row, ct!.cols) : "";
  };
  return { wires: wiresBetween(start, eachOf(conductorsOf(start), next)) };
}

/**
 * A bus measured from the end its nets do not start at: from now on they do, so
 * that it reads the same way when it is looked at again.
 */
function measureFrom(doc: HarnessDoc, bus: CanBus, splice: string | undefined): void {
  const node = doc.nodes.find((n) => isLineSplice(n) && n.name.trim() === splice);
  const now = node && busOfSplice(doc, node.id);
  if (!now || leadOf(now.pins[0]) === leadOf(bus.pins[0])) return;
  const tables = cavityTables(doc);
  for (const end of Object.values(bus.pins[0])) {
    const [, connector, cavity] = DEST_RE.exec(end) ?? [];
    const ct = tables.find((x) => x.owner === connector);
    const row = ct?.table.rows.find((r) => cell(r, ct.cols.cavity) === cavity);
    const net = row && findNet(doc, rowNet(row, ct!.cols.net));
    if (net) net.from = end;
  }
}

/* ---------------- stubs ---------------- */

interface NodeChange {
  fresh: CanNode[];
  /** the cables of the stubs taken off, which the new ones are in instead */
  cables: string[];
}

/** Takes off a splice the nodes nobody asks for any more. Null when their wires are not there. */
function dropNodes(doc: HarnessDoc, point: CanPoint, asked: readonly CanNode[]): NodeChange | null {
  const splice = findNode(doc, point.splice ?? "");
  const left = point.nodes.filter((node) => !asked.some((other) => samePlace(node, other)));
  const fresh = asked.filter((node) => !point.nodes.some((other) => samePlace(node, other)));
  const cables = left.map((node) => splice && dropStub(doc, splice, node));
  return cables.every((cable) => typeof cable === "string") ? { fresh, cables } : null;
}

/** Joins the nodes that a splice did not have. */
function addNodes(
  doc: HarnessDoc,
  t: Translate,
  splice: HNode,
  { fresh, cables }: NodeChange,
): { ok: true; made: { node: string; table: string }[] } | CanRefusal {
  const made: { node: string; table: string }[] = [];
  for (const [i, node] of fresh.entries()) {
    const done: CanOutcome = addCanNode(doc, t, splice.id, node);
    if (!done.ok) return done;
    if (done.made) made.push(done.made);
    // a stub sent somewhere else is in the cable it was in
    const [cable, piece] = [cables[i], cableTo(doc, splice.name.trim(), node.connector)];
    if (cable && piece && !findCable(doc, cable)) renameCable(doc, piece, cable);
  }
  return { ok: true, made };
}

/**
 * Takes a stub off a splice, and its cable off the list when it has no other
 * wires. Returns the name of that cable, or null when the wires are not there.
 */
function dropStub(doc: HarnessDoc, splice: HNode, node: CanNode): string | null {
  const name = splice.name.trim();
  const own = (): CavityTable | undefined => cavityTables(doc).find((ct) => ct.owner === name);
  const cable = cableTo(doc, name, node.connector);
  for (const c of jointsOf(splice)) {
    const ct = own();
    const pin = `${node.connector}.${node.pins[c]}`;
    const row = ct?.table.rows.find((r) => cell(r, ct.cols.cavity) === c && destLabel(r, ct.cols) === pin);
    if (!ct || !row || !disconnectWire(doc, [`${name}.${c}`, pin])) return null;
    // a row of a splice is there for its wire, and goes with it
    ct.table.rows = ct.table.rows.filter((r) => r !== row);
  }
  const spliced = cavityTables(doc).some(({ table, cols }) =>
    table.rows.some((r) => destLabel(r, cols) && cableKey(cell(r, cols.cable)) === cableKey(cable)),
  );
  if (cable && !spliced) deleteCable(doc, cable);
  return spliced ? "" : cable;
}

const samePlace = (a: CanNode, b: CanNode): boolean =>
  a.connector === b.connector && conductorsOf(a.pins).every((c) => a.pins[c] === b.pins[c]);
const gap = (from: number | null, to: number | null): number | null =>
  from === null || to === null ? null : to - from;

/* ---------------- on the drawing ---------------- */

/** Whether a splice is shown at a junction, other than the one that is asking. */
const hasSplice = (doc: HarnessDoc, junction: string, own?: string): boolean =>
  segmentsOf(doc, junction).some((s) => {
    const other = s.a === junction ? s.b : s.a;
    return other !== own && isLineSplice(findNode(doc, other));
  });

/** How near a junction has to be for a splice to be at it, on the sheet. */
const AT_JUNCTION = 20;
/** The same for the junction where its node leaves the bundle, as a share of the leg: a drawing is not to scale. */
const AT_NODE = 0.1;

/** The run of a leg on the drawing: its branches, and how far along each place on it is. */
function walkLeg(doc: HarnessDoc, leg: readonly [string, string]) {
  const named = (end: string): HNode | undefined =>
    doc.nodes.find((n) => n.name.trim() === endpointConnector(end));
  const [a, b] = [named(leg[0]), named(leg[1])];
  const path = a && b ? findPath(doc, a.id, b.id) : null;
  if (!a || !b || !path?.length) return null;
  const nodes = pathNodes(doc, a.id, path);
  // the branch that shows a splice beside the bundle is not part of the way
  const onSplice = (id: string): boolean => isLineSplice(findNode(doc, id));
  let long = 0;
  const along = new Map([[nodes[0]!, 0]]);
  const steps = path.flatMap((id, i) => {
    const [seg, start, end] = [findSegment(doc, id), nodes[i]!, nodes[i + 1]!];
    const drawn = seg && !onSplice(start) && !onSplice(end) ? segmentPath(doc, seg) : null;
    const step = drawn ? polylineLength(drawn) : 0;
    long += step;
    along.set(end, long);
    return seg && step ? [{ seg, long: step, forward: seg.a === start }] : [];
  });
  return { nodes, along, steps, long };
}

/** How far along a leg a place on one of its branches is, or null when the branch is not on it. */
function alongLeg(
  { steps }: NonNullable<ReturnType<typeof walkLeg>>,
  { segment, share }: NonNullable<CanPoint["spot"]>,
): number | null {
  let before = 0;
  for (const { seg, long, forward } of steps) {
    if (seg.id === segment) return before + long * (forward ? share : 1 - share);
    before += long;
  }
  return null;
}

/**
 * A splice where a bus was pointed at on the drawing: which of its splices it
 * comes before, and about how far along it is, when that can be told.
 */
export function pointOnBus(
  doc: HarnessDoc,
  bus: CanBus,
  spot: NonNullable<CanPoint["spot"]>,
): { index: number; point: CanPoint } | null {
  const ends = [leadOf(bus.pins[0]), ...bus.points.map((p) => p.name!), leadOf(bus.pins[1])];
  const marks = ["0", ...bus.points.map((p) => p.at), bus.total].map((at) => (at ? Number(at) : null));
  for (let index = 0; index < ends.length - 1; index++) {
    const walked = walkLeg(doc, [ends[index]!, ends[index + 1]!]);
    const run = walked && alongLeg(walked, spot);
    if (!walked || run === null) continue;
    const [from, to] = [marks[index]!, marks[index + 1]!];
    let at = "";
    if (from !== null && to !== null) {
      const exact = from + ((to - from) * run) / walked.long;
      const tens = Math.round(exact / 10) * 10;
      at = mmText(tens > from && tens < to ? tens : Math.min(Math.max(exact, from + 1), to - 1));
    }
    return { index, point: { at, nodes: [], spot } };
  }
  return null;
}

interface Span {
  /** how far along the trunk the leg starts, the splice is and the leg ends, when it is known */
  from: number | null;
  at: number | null;
  to: number | null;
  /** how many splices are still to be put on the leg */
  left: number;
  /** the splice asking, when it is there already */
  own?: string | undefined;
  /** where somebody asked for it */
  spot?: CanPoint["spot"] | undefined;
}

/**
 * Where on the drawing a splice goes, on the leg between two points of the trunk.
 *
 * As far along the leg as it is on the trunk, when that is known, and at the
 * junction where the branch of its node leaves the bundle if that is about there.
 * Otherwise at that junction, which is where somebody would look for it, or
 * sharing the leg out evenly with the others.
 */
function placeFor(
  doc: HarnessDoc,
  leg: readonly [string, string],
  connector: string | undefined,
  span: Span,
): SplicePlace | null {
  const walked = walkLeg(doc, leg);
  if (!walked) return null;
  const { nodes, along, steps, long } = walked;

  const device = connector ? doc.nodes.find((n) => n.name.trim() === connector) : undefined;
  const way = device && nodeDegree(doc, device.id) > 0 ? findPath(doc, nodes[0]!, device.id) : null;
  const reached = new Set(device && way ? pathNodes(doc, nodes[0]!, way) : []);
  const leaves = nodes.filter((id) => reached.has(id)).at(-1);
  const junctions = nodes.filter((id) => findNode(doc, id)?.kind === "junction");
  if (!long) return junctions[0] === undefined ? null : { node: junctions[0] };

  const { from, at, to, left, own, spot: asked } = span;
  const known = from !== null && at !== null && to !== null;
  const pointed = known || !asked ? null : alongLeg(walked, asked);
  const spot = pointed ?? long * (known ? (at - from) / (to - from) : 1 / (left + 1));
  const off = (id: string): number => Math.abs(along.get(id)! - spot);
  const near = junctions
    .filter((id) => !hasSplice(doc, id, own))
    .filter((id) =>
      id === leaves
        ? (!known && pointed === null) || off(id) <= Math.max(AT_JUNCTION, long * AT_NODE)
        : off(id) <= AT_JUNCTION,
    )
    .sort((x, y) => Number(y === leaves) - Number(x === leaves) || off(x) - off(y))[0];
  if (near !== undefined) return { node: near };

  let rest = spot;
  for (const step of steps) {
    if (rest > step.long && step !== steps.at(-1)) {
      rest -= step.long;
      continue;
    }
    const part = Math.min(1, rest / step.long);
    const share = step.forward ? part : 1 - part;
    // a leg of one branch is as long as was written, and its halves with it
    const halves: [string, string] | null =
      known && steps.length === 1 ? [`${mmText(at - from)} mm`, `${mmText(to - at)} mm`] : null;
    const lengths = halves
      ? ((step.forward ? halves : halves.reverse()) as [string, string])
      : cutLength(step.seg.len, share);
    return { segment: step.seg.id, share, lengths };
  }
  return null;
}
