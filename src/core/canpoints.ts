/**
 * The splice points of a CAN trunk, all at once: how far along the trunk each
 * one is, the node it goes to, and how long the stub to that node is.
 *
 * Nothing new is kept for this. A trunk is the wires from one CAN splice to the
 * next, so the distances are the lengths of those wires added up, and a stub is
 * the length of the wires from a splice to its node.
 */
import { segmentPath } from "./branchpath";
import {
  addCanNode,
  CONDUCTORS,
  cutLength,
  spliceCan,
  type CanConductor,
  type CanNode,
  type CanOutcome,
  type CanRefusal,
  type CanTrunk,
  type SplicePlace,
} from "./cansplice";
import { cableKey, deleteCable, renameCable } from "./cables";
import { cavityTables, cell, destLabel, isFreeRow, type CavityTable } from "./cavity";
import { cloneDoc, findNode, findSegment, isCanSplice, nodeDegree } from "./doc";
import { polylineLength } from "./geometry";
import { parseLengthMm } from "./length";
import { endpointConnector, findPath, pathNodes, routeWires } from "./routing";
import { disconnectWire } from "./rewire";
import type { HarnessDoc, HNode } from "./types";
import { wireKey } from "./wirekey";
import { addLengthColumn, setWireLengths } from "./wirelengths";
import type { Translate } from "@/i18n";

type Pair = Record<CanConductor, string>;

/** One splice on the trunk, there already or to be made. */
export interface CanPoint {
  /** id and name of the splice, when it is there */
  splice?: string;
  name?: string;
  /** how far it is from the start of the trunk; empty when nobody has measured it */
  at: string;
  /** what is joined there: nothing yet, or one node as a rule */
  nodes: CanNode[];
}

/** A trunk from one end to the other, through every splice on the way. */
export interface CanBus {
  /** what is at the two ends, and their pins as the tables write them */
  ends: readonly [string, string];
  pins: readonly [Pair, Pair];
  points: CanPoint[];
  /** from one end to the other, when it is known */
  total: string;
}

const text = (mm: number): string => String(Number(mm.toFixed(1)));
const canNodeOf = (doc: HarnessDoc, name: string): HNode | undefined =>
  doc.nodes.find((n) => isCanSplice(n) && n.name.trim() === name);

/** The wires of one conductor of a splice: the first two are the trunk and the rest go to its nodes. */
const wiresOf = (ct: CavityTable, conductor: CanConductor): string[] =>
  ct.table.rows
    .filter((row) => cell(row, ct.cols.cavity) === conductor && !isFreeRow(row, ct.cols))
    .map((row) => destLabel(row, ct.cols));

/** Follows a trunk both ways from any of its legs to where it ends. */
export function readCanBus(doc: HarnessDoc, trunk: Pick<CanTrunk, "wires">): CanBus | null {
  const tables = new Map(cavityTables(doc).map((ct) => [ct.owner, ct]));
  const seen = new Set<string>();

  /** The splices from an end of the leg outwards, and what is after the last of them. */
  const walk = (from: Pair, start: Pair): { through: HNode[]; end: Pair } => {
    const through: HNode[] = [];
    let [behind, end] = [from, start];
    for (;;) {
      const name = endpointConnector(end.H);
      const splice = canNodeOf(doc, name);
      const ct = tables.get(name);
      if (!splice || !ct || seen.has(name) || endpointConnector(end.L) !== name) break;
      const next = {} as Pair;
      for (const c of CONDUCTORS) {
        const legs = wiresOf(ct, c).slice(0, 2);
        const came = legs.indexOf(behind[c]);
        // reached by the wire to one of its nodes, it is where that stub starts and no trunk goes on
        const on = came < 0 ? undefined : legs[1 - came];
        if (on) next[c] = on;
      }
      if (!next.H || !next.L) break;
      seen.add(name);
      through.push(splice);
      behind = { H: `${name}.H`, L: `${name}.L` };
      end = next;
    }
    return { through, end };
  };
  const [a, b] = [0, 1].map((i) => ({ H: trunk.wires.H[i]!, L: trunk.wires.L[i]! })) as [Pair, Pair];
  const back = walk(b, a);
  const on = walk(a, b);
  const splices = [...back.through.reverse(), ...on.through];

  const measured = new Map(routeWires(doc).map((r) => [wireKey(r.wire.from, r.wire.to), r.lengthMm]));
  // a splice drawn at a junction leaves no branch between it and the next, which is not a length
  const length = (from: Pair, to: Pair): number | null => {
    const [h, l] = CONDUCTORS.map((c) => measured.get(wireKey(from[c], to[c])));
    return h && h === l ? h : null;
  };
  let [here, sum]: [Pair, number | null] = [back.end, 0];
  const advance = (to: Pair): string => {
    const leg = length(here, to);
    sum = sum === null || leg === null ? null : sum + leg;
    here = to;
    return sum === null ? "" : text(sum);
  };
  const points = splices.map((splice): CanPoint => {
    const name = splice.name.trim();
    const own: Pair = { H: `${name}.H`, L: `${name}.L` };
    const ct = tables.get(name)!;
    const low = wiresOf(ct, "L").slice(2);
    const nodes = wiresOf(ct, "H")
      .slice(2)
      .flatMap((high): CanNode[] => {
        const connector = endpointConnector(high);
        const at = low.findIndex((end) => endpointConnector(end) === connector);
        if (at < 0) return [];
        const [other] = low.splice(at, 1) as [string];
        const stub = length(own, { H: high, L: other });
        const pin = (end: string): string => end.slice(connector.length + 1);
        return [{ connector, pins: { H: pin(high), L: pin(other) }, stub: stub === null ? "" : text(stub) }];
      });
    return { splice: splice.id, name, at: advance(own), nodes };
  });
  const total = advance(on.end);
  return {
    ends: [endpointConnector(back.end.H), endpointConnector(on.end.H)],
    pins: [back.end, on.end],
    points,
    total,
  };
}

/** The same trunk seen from its other end. */
export const turned = ({ wires: { H, L } }: Pick<CanTrunk, "wires">): Pick<CanTrunk, "wires"> => ({
  wires: { H: [H[1], H[0]], L: [L[1], L[0]] },
});

/**
 * A trunk the way round it is measured: from the connector its net starts at,
 * when the net says one, and otherwise as it comes.
 */
export function fromSource(doc: HarnessDoc, trunk: Pick<CanTrunk, "wires">): Pick<CanTrunk, "wires"> {
  const bus = readCanBus(doc, trunk);
  const starts = new Set((doc.nets ?? []).map((net) => net.from));
  return bus && starts.has(bus.pins[1].H) && !starts.has(bus.pins[0].H) ? turned(trunk) : trunk;
}

/**
 * What is written about a trunk, measured from its other end. Null when there
 * are distances and the whole length is not known, as nothing can be told then.
 */
export function turnPlan(plan: CanPlan): CanPlan | null {
  const total = parseLengthMm(plan.total);
  const points = plan.points.map((point): CanPoint | null => {
    if (!point.at.trim()) return point;
    const at = parseLengthMm(point.at);
    return at === null || total === null || at >= total ? null : { ...point, at: text(total - at) };
  });
  const known = points.filter((point) => point !== null);
  return known.length === points.length ? { ...plan, points: known.reverse() } : null;
}

/** The trunk a CAN splice is on, from its first wire. */
export function busOfSplice(doc: HarnessDoc, spliceId: string): Pick<CanTrunk, "wires"> | null {
  const name = findNode(doc, spliceId)?.name.trim();
  const ct = name ? cavityTables(doc).find((c) => c.owner === name) : undefined;
  const [high, low] = ct ? CONDUCTORS.map((c) => wiresOf(ct, c)[0]) : [];
  return high && low ? { wires: { H: [`${name}.H`, high], L: [`${name}.L`, low] } } : null;
}

export type CanPointsOutcome =
  | {
      ok: true;
      /** names of the splices made, in order */
      splices: string[];
      /** the connectors that stubs of splices already there were sent to */
      moved: string[];
      /** the connectors made for nodes that were not on the drawing, with their tables */
      made: { node: string; table: string }[];
    }
  /** `row` is the point it is about, counting from zero in the order given */
  | ((CanRefusal | { ok: false; reason: "length" | "order" | "total" }) & { row: number });

export interface CanPlan {
  points: readonly CanPoint[];
  total: string;
}

/**
 * Makes a trunk have the splice points given. Those that are there keep their
 * splice and take the lengths written, and a stub of theirs that is given
 * another connector or other pins is moved there; the others are cut in, in order. A point
 * nobody has measured goes where it is in the list. Mutates the document only
 * when all of it can be done, so it is tried first on a copy.
 */
export function applyCanPoints(
  doc: HarnessDoc,
  t: Translate,
  trunk: Pick<CanTrunk, "wires">,
  plan: CanPlan,
): CanPointsOutcome {
  const trial = make(cloneDoc(doc), t, trunk, plan);
  return trial.ok ? make(doc, t, trunk, plan) : trial;
}

/** Millimetres, `null` for nothing written, `undefined` for something that is no length. */
const read = (value: string): number | null | undefined =>
  value.trim() ? (parseLengthMm(value) ?? undefined) : null;

function make(
  doc: HarnessDoc,
  t: Translate,
  trunk: Pick<CanTrunk, "wires">,
  plan: CanPlan,
): CanPointsOutcome {
  const bus = readCanBus(doc, trunk);
  if (!bus) return { ok: false, reason: "gone", row: 0 };
  const rows = plan.points.map((point, row) => ({
    row,
    point,
    at: read(point.at),
    stubs: point.nodes.map((node) => read(node.stub)),
  }));
  const unread = rows.find((r) => r.at === undefined || r.stubs.includes(undefined));
  if (unread) return { ok: false, reason: "length", row: unread.row };
  const total = read(plan.total);
  if (total === undefined) return { ok: false, reason: "length", row: rows.length };

  // the order they were typed in only matters where a distance is missing
  if (rows.every((r) => r.at !== null)) rows.sort((a, b) => a.at! - b.at!);
  let reached = 0;
  for (const { at, row } of rows) {
    if (at === null || at === undefined) continue;
    if (at <= reached) return { ok: false, reason: "order", row };
    reached = at;
  }
  if (total !== null && total <= reached) return { ok: false, reason: "total", row: rows.length };
  const there = rows.filter((r) => r.point.splice);
  if (there.length !== bus.points.length) return { ok: false, reason: "gone", row: 0 };
  const moved = there.find((r, i) => r.point.splice !== bus.points[i]!.splice);
  if (moved) return { ok: false, reason: "order", row: moved.row };

  const written = [total, ...rows.flatMap((r) => [r.at, ...r.stubs])];
  if (written.some((mm) => mm !== null)) addLengthColumn(doc, t("table.head.length"));

  const outcome = {
    ok: true as const,
    splices: [] as string[],
    moved: [] as string[],
    made: [] as { node: string; table: string }[],
  };
  const legs: { ends: [Pair, Pair]; mm: number | null }[] = [];
  let [behind, from]: [Pair, number | null] = [bus.pins[0], 0];
  for (const [i, { row, point, at }] of rows.entries()) {
    let name = point.name ?? "";
    if (!point.splice) {
      const later = rows.slice(i);
      const next = later.findIndex((r) => r.point.splice);
      const ahead = next < 0 ? undefined : later[next];
      const end = ahead ? pairOf(ahead.point.name!) : bus.pins[1];
      const to = ahead ? ahead.at! : total!;
      const [first, ...others] = point.nodes;
      const place = placeFor(doc, [behind.H, end.H], first?.connector, {
        from,
        at: at!,
        to,
        left: next < 0 ? later.length : next,
      });
      if (!place) return { ok: false, reason: "gone", row };
      const wires = { H: [behind.H, end.H] as const, L: [behind.L, end.L] as const };
      const cut = spliceCan(doc, t, place, { wires }, first);
      if (!cut.ok) return { ...cut, row };
      if (cut.made) outcome.made.push(cut.made);
      for (const node of others) {
        const more = addCanNode(doc, t, cut.splice, node);
        if (!more.ok) return { ...more, row };
        if (more.made) outcome.made.push(more.made);
      }
      name = cut.name;
      outcome.splices.push(name);
    } else {
      const had = bus.points.find((p) => p.splice === point.splice)!.nodes;
      if (point.nodes.length < had.length) return { ok: false, reason: "name", row };
      for (const [n, node] of point.nodes.entries()) {
        const was = had[n];
        if (was && samePlace(was, node)) continue;
        const done = was
          ? moveStub(doc, t, findNode(doc, point.splice)!, was, node)
          : addCanNode(doc, t, point.splice, node);
        if (!done.ok) return { ...done, row };
        if (done.made) outcome.made.push(done.made);
        outcome.moved.push(node.connector);
      }
    }
    const own = pairOf(name);
    legs.push({ ends: [behind, own], mm: gap(from, at!) });
    [behind, from] = [own, at!];
    for (const [n, node] of point.nodes.entries()) {
      const { connector, pins } = node;
      const pin = { H: `${connector}.${pins.H}`, L: `${connector}.${pins.L}` };
      legs.push({ ends: [own, pin], mm: rows[i]!.stubs[n]! });
    }
  }
  legs.push({ ends: [behind, bus.pins[1]], mm: gap(from, total) });
  for (const { ends, mm } of legs) {
    const wires = CONDUCTORS.map((c) => [ends[0][c], ends[1][c]] as const);
    setWireLengths(doc, wires, mm === null ? "" : text(mm));
  }
  return outcome;
}

/**
 * Sends the stub of a splice to another node, or to other pins of the same one.
 * The pins it leaves have no wire any more, and its cable goes along. For a
 * document this has been tried on a copy of: refused, it leaves the stub off.
 */
function moveStub(doc: HarnessDoc, t: Translate, splice: HNode, was: CanNode, now: CanNode): CanOutcome {
  const name = splice.name.trim();
  const own = (): CavityTable | undefined => cavityTables(doc).find((ct) => ct.owner === name);
  const rowTo = (c: CanConductor, node: CanNode): string[] | undefined => {
    const ct = own();
    const pin = `${node.connector}.${node.pins[c]}`;
    return ct?.table.rows.find((r) => cell(r, ct.cols.cavity) === c && destLabel(r, ct.cols) === pin);
  };
  const cableOf = (node: CanNode): string => cell(rowTo("H", node), own()?.cols.cable);
  const cable = cableOf(was);
  for (const c of CONDUCTORS) {
    const row = rowTo(c, was);
    if (!row || !disconnectWire(doc, [`${name}.${c}`, `${was.connector}.${was.pins[c]}`]))
      return { ok: false, reason: "gone" };
    // a row of a splice is there for its wire, and goes with it
    const { table } = own()!;
    table.rows = table.rows.filter((r) => r !== row);
  }
  const done = addCanNode(doc, t, splice.id, now);
  const piece = done.ok ? cableOf(now) : "";
  const used = cavityTables(doc).some(({ table, cols }) =>
    table.rows.some((r) => cableKey(cell(r, cols.cable)) === cableKey(cable)),
  );
  if (cable && piece && !used) {
    deleteCable(doc, cable);
    renameCable(doc, piece, cable);
  }
  return done;
}

const samePlace = (a: CanNode, b: CanNode): boolean =>
  a.connector === b.connector && CONDUCTORS.every((c) => a.pins[c] === b.pins[c]);
const pairOf = (splice: string): Pair => ({ H: `${splice}.H`, L: `${splice}.L` });
const gap = (from: number | null, to: number | null): number | null =>
  from === null || to === null ? null : to - from;

/** Whether a CAN splice is shown at a junction. */
const hasSplice = (doc: HarnessDoc, junction: string): boolean =>
  doc.segments.some(
    (s) =>
      (s.a === junction && isCanSplice(findNode(doc, s.b))) ||
      (s.b === junction && isCanSplice(findNode(doc, s.a))),
  );

/**
 * Where on the drawing a splice goes, on the leg between two points of the trunk.
 *
 * At the junction where the branch of its node leaves the bundle, when the node
 * is drawn: that is where somebody would look for it. Otherwise, and where that
 * junction has a splice already, as far along the leg as it is on the trunk, or
 * sharing it out evenly with the others.
 */
function placeFor(
  doc: HarnessDoc,
  leg: readonly [string, string],
  connector: string | undefined,
  span: { from: number | null; at: number | null; to: number | null; left: number },
): SplicePlace | null {
  const named = (name: string): HNode | undefined => doc.nodes.find((n) => n.name.trim() === name);
  const [a, b] = [named(endpointConnector(leg[0])), named(endpointConnector(leg[1]))];
  const path = a && b ? findPath(doc, a.id, b.id) : null;
  if (!a || !b || !path?.length) return null;
  const nodes = pathNodes(doc, a.id, path);

  const device = connector ? named(connector) : undefined;
  const way = device && nodeDegree(doc, device.id) > 0 ? findPath(doc, a.id, device.id) : null;
  if (device && way) {
    const reached = new Set(pathNodes(doc, a.id, way));
    const leaves = findNode(doc, nodes.filter((id) => reached.has(id)).at(-1) ?? "");
    if (leaves?.kind === "junction" && !hasSplice(doc, leaves.id)) return { node: leaves.id };
  }

  // the branch that shows a splice beside the bundle is not part of the way
  const onSplice = (id: string): boolean => {
    const node = findNode(doc, id);
    return !!node && isCanSplice(node);
  };
  const steps = path.flatMap((id, i) => {
    const [seg, start, end] = [findSegment(doc, id), nodes[i]!, nodes[i + 1]!];
    const drawn = seg && !onSplice(start) && !onSplice(end) ? segmentPath(doc, seg) : null;
    return seg && drawn ? [{ seg, long: polylineLength(drawn), forward: seg.a === start }] : [];
  });
  const long = steps.reduce((sum, step) => sum + step.long, 0);
  if (!long) {
    const junction = nodes.map((id) => findNode(doc, id)).find((n) => n?.kind === "junction");
    return junction ? { node: junction.id } : null;
  }
  const { from, at, to, left } = span;
  const known = from !== null && at !== null && to !== null;
  let rest = long * (known ? (at - from) / (to - from) : 1 / (left + 1));
  for (const step of steps) {
    if (rest > step.long && step !== steps.at(-1)) {
      rest -= step.long;
      continue;
    }
    const along = Math.min(1, rest / step.long);
    const share = step.forward ? along : 1 - along;
    // a leg of one branch is as long as was written, and its halves with it
    const halves: [string, string] | null =
      known && steps.length === 1 ? [`${text(at - from)} mm`, `${text(to - at)} mm`] : null;
    const lengths = halves
      ? ((step.forward ? halves : halves.reverse()) as [string, string])
      : cutLength(step.seg.len, share);
    return { segment: step.seg.id, share, lengths };
  }
  return null;
}
