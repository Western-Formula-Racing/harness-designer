/**
 * Splices put into a line: where something joins a CAN trunk, or any other wire.
 *
 * H and L of a bus are cut at the same place and each is joined to the wire of the
 * node, so the two joints are one part here. Another wire has one joint. Either has
 * a cavity table like a connector, with a row for each wire crimped into `H`, `L`
 * or `1`, and that is all there is to it: a wire from one splice to the next is
 * `S1.H → S2.H`, and lengths, cables, nets and exports read it as they read any
 * other wire.
 */
import { autoLinkRow, insertCavityRow, type LengthLink } from "./autolink";
import { segmentPath } from "./branchpath";
import { cableKey, cableStates, cutLengths, endsOf, findCable, uncutWires, type CutLength } from "./cables";
import {
  cavityTables,
  cell,
  DEST_RE,
  destLabel,
  insertColumn,
  isAutoLinkEnabled,
  isBlankCell,
  isFreeRow,
  isUnwrittenRow,
  setCell,
  tableColumns,
  writeDest,
  type CavityTable,
} from "./cavity";
import { collapseTable } from "./collapse";
import {
  CAN_SPLICE,
  findNode,
  findSegment,
  isCanSplice,
  isLineSplice,
  jointsOf,
  nodeDegree,
  tableForNode,
  WIRE_SPLICE,
} from "./doc";
import { cavityTable, cavityTableFor } from "./factories";
import { fixedType } from "./fixedpins";
import { alongPolyline, dist } from "./geometry";
import { connectNodes, nextSpliceName, splitSegment } from "./graphedit";
import { uid } from "./ids";
import { mmText, parseCutLengthMm, parseLengthMm } from "./length";
import { endRow, inDoubt, type PinRow } from "./lengthrule";
import type { SplicePlace } from "./lineplace";
import { clearSpot } from "./netconnect";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import { endpointConnector, namedNodes, pathNodes, routeWires, type RoutedWire } from "./routing";
import type { Cable, HarnessDoc, HNode, Point, Table, WireRow } from "./types";
import { dropLength } from "./wirelengths";
import { wireKey } from "./wirekey";
import type { Translate } from "@/i18n";

export type CanConductor = "H" | "L";

const CAN_WORD = /\bcan ?(\d*) ?(high|low|h|l)\b/;

/**
 * Which wire of a CAN bus a name is of, and what is left of the name without
 * saying which: `CAN1_H` and `CAN1_L` leave the same, and so are a pair.
 */
export function canLine(name: string): { conductor: CanConductor; bus: string } | null {
  const text = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const m = CAN_WORD.exec(text);
  if (!m) return null;
  return { conductor: m[2]!.startsWith("h") ? "H" : "L", bus: text.replace(CAN_WORD, `can${m[1] ?? ""}`) };
}

/**
 * Where on a bus the end of a wire is. H and L may each end at a splice of its
 * own: `BUS_CAN_H_SPL` and `BUS_CAN_L_SPL` are one place.
 */
export function canPlaces(doc: HarnessDoc): (endpoint: string) => string {
  const plain = new Set(doc.nodes.filter((n) => n.style === "splice").map((n) => n.name.trim()));
  return (endpoint) => {
    const name = endpointConnector(endpoint);
    return (plain.has(name) && canLine(name)?.bus) || name;
  };
}

/** What is cut at one place: the H and L wires of a bus that run together through a branch, or one other wire. */
export interface Line {
  /** each wire from the same end to the same end, as the tables write them, by the joint it gets */
  wires: Readonly<Record<string, readonly [string, string]>>;
  /** what is at the two ends, to be shown */
  ends: readonly [string, string];
  /** the branch is drawn from the first of the ends towards the second */
  forward: boolean;
}

/** One wire that is not of a bus, and what it is called. */
export interface WireLine extends Line {
  net: string;
  func: string;
  color: string;
}

/** Every CAN pair a branch carries. A wire with no partner beside it is not a bus that can be spliced. */
export const canTrunks = (doc: HarnessDoc, segmentId: string): Line[] => linesIn(doc, segmentId).trunks;

/** Every wire of a branch that is not of a CAN pair, by the name of its net, with those on none last. */
export const wireLines = (doc: HarnessDoc, segmentId: string): WireLine[] =>
  linesIn(doc, segmentId).wires.sort(
    (a, b) =>
      Number(!a.net) - Number(!b.net) ||
      (a.net || a.func).localeCompare(b.net || b.func, undefined, { numeric: true }),
  );

function linesIn(doc: HarnessDoc, segmentId: string): { trunks: Line[]; wires: WireLine[] } {
  const seg = findSegment(doc, segmentId);
  if (!seg) return { trunks: [], wires: [] };
  const placeOf = canPlaces(doc);
  const byName = namedNodes(doc);
  const runsForward = (path: readonly string[], from: string): boolean => {
    const start = byName.get(endpointConnector(from));
    const nodes = start ? pathNodes(doc, start.id, path) : [];
    return nodes.indexOf(seg.a) <= nodes.indexOf(seg.b);
  };

  type Waiting = {
    conductor: CanConductor;
    ends: readonly [string, string];
    flipped: boolean;
    route: RoutedWire;
  };
  const waiting = new Map<string, Waiting[]>();
  const trunks: Line[] = [];
  const wires: WireLine[] = [];
  const alone = ({ wire, path }: RoutedWire): WireLine => ({
    wires: { [jointsOf(undefined)[0]!]: [wire.from, wire.to] },
    ends: [endpointConnector(wire.from), endpointConnector(wire.to)],
    forward: runsForward(path, wire.from),
    net: wire.net ?? "",
    func: isBlankCell(wire.func) ? "" : wire.func,
    color: isBlankCell(wire.color) ? "" : wire.color,
  });
  // a wire at a CAN splice is H or L whatever it is called, and from one to the next it may be called nothing
  const buses = new Set(doc.nodes.filter(isCanSplice).map((n) => n.name.trim()));
  const atJoint = (wire: WireRow): ReturnType<typeof canLine> => {
    const end = [wire.from, wire.to].map((e) => DEST_RE.exec(e)).find((m) => m && buses.has(m[1]!));
    return end?.[2] === "H" || end?.[2] === "L" ? { conductor: end[2], bus: "" } : null;
  };
  for (const route of routeWires(doc)) {
    const { wire, path, jointed } = route;
    if (jointed || !path.includes(segmentId)) continue;
    const line = atJoint(wire) ?? lineOf(wire);
    if (!line) {
      wires.push(alone(route));
      continue;
    }
    const flipped = placeOf(wire.from) > placeOf(wire.to);
    const ends = flipped ? ([wire.to, wire.from] as const) : ([wire.from, wire.to] as const);
    const key = [line.bus, ...ends.map(placeOf)].join("\u0000");
    const found = waiting.get(key) ?? [];
    waiting.set(key, found);
    const at = found.findIndex((w) => w.conductor !== line.conductor);
    if (at < 0) {
      found.push({ conductor: line.conductor, ends, flipped, route });
      continue;
    }
    const other = found.splice(at, 1)[0]!;
    // from the end the tables come to first, as any other wire
    const way = ([a, b]: readonly [string, string]) =>
      other.flipped ? ([b, a] as const) : ([a, b] as const);
    const [one, two] = [way(ends), way(other.ends)];
    trunks.push({
      wires: line.conductor === "H" ? { H: one, L: two } : { H: two, L: one },
      ends: [endpointConnector(two[0]), endpointConnector(two[1])],
      forward: runsForward(other.route.path, two[0]),
    });
  }
  for (const found of waiting.values()) for (const { route } of found) wires.push(alone(route));
  return { trunks, wires };
}

/** Which wire of a bus a wire is, by its net or, in a drawing with no nets, by what it does. */
export const lineOf = (wire: WireRow): ReturnType<typeof canLine> =>
  canLine(wire.net ?? "") ?? canLine(wire.func);

/** The pins something goes to, which their own rows need not say. */
const takenPins = (doc: HarnessDoc): Set<string> => new Set(buildNetGraph(doc).wires.map((w) => w.b));

/** The pins of a connector that are named as a CAN pair, by their net or what they do. */
export function canPins(doc: HarnessDoc, connector: string): Partial<Record<CanConductor, string>> {
  const out: Partial<Record<CanConductor, string>> = {};
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  const taken = takenPins(doc);
  for (const row of ct?.table.rows ?? []) {
    const line = canLine(cell(row, ct!.cols.net)) ?? canLine(cell(row, ct!.cols.func));
    const cavity = cell(row, ct!.cols.cavity);
    if (line && cavity && isFreeRow(row, ct!.cols) && !taken.has(`${connector}.${cavity}`))
      out[line.conductor] ??= cavity;
  }
  return out;
}

/**
 * The free pins of a connector that belong on a line, by joint: those named as a CAN
 * pair, or one that is on the net of the wire. A joint nothing is free for is left out.
 */
export function freePins(
  doc: HarnessDoc,
  connector: string,
  joints: readonly string[],
  net: string,
): Record<string, string> {
  if (joints.length > 1) return { ...canPins(doc, connector) };
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  const taken = takenPins(doc);
  const row = ct?.table.rows.find(
    (r) =>
      net &&
      netKey(rowNet(r, ct.cols.net)) === netKey(net) &&
      isFreeRow(r, ct.cols) &&
      !taken.has(`${connector}.${cell(r, ct.cols.cavity)}`),
  );
  const cavity = cell(row, ct?.cols.cavity);
  return cavity ? { [joints[0]!]: cavity } : {};
}

/** Something to join to a line. */
export interface LineNode {
  /** a connector of the drawing, or the name of one to make */
  connector: string;
  /** by joint */
  pins: Readonly<Record<string, string>>;
  /** length of its wires and of the branch drawn to it, for one that has no branch yet */
  stub: string;
}

export type SpliceRefusal =
  /** `connector` is the one it is about */
  | { ok: false; reason: "gone" | "name" | "pins" | "table" | "stub"; connector?: string }
  /** the connector type has no such pin, or the pin has a wire, or it is on another net */
  | { ok: false; reason: "no-pin" | "occupied" | "net"; pin: string };

export type SpliceOutcome =
  | {
      ok: true;
      /** id and name of the splice */
      splice: string;
      name: string;
      /** the connectors made because they were not on the drawing, with their tables */
      made: { node: string; table: string }[];
      /** the line had a length typed for it, which was that of neither piece */
      unmeasured?: boolean;
    }
  | SpliceRefusal;

/** Why something cannot be joined, or null when all of it can. Decided before anything is written. */
function refusal(
  doc: HarnessDoc,
  nodes: readonly LineNode[],
  nets: Readonly<Record<string, string>>,
): SpliceRefusal | null {
  const taken = new Set<string>();
  for (const node of nodes) {
    const no = refusalOf(doc, node, nets);
    if (no) return no;
    for (const pin of Object.keys(nets).map((c) => `${node.connector}.${node.pins[c]}`)) {
      if (taken.has(pin)) return { ok: false, reason: "occupied", pin };
      taken.add(pin);
    }
  }
  return null;
}

function refusalOf(
  doc: HarnessDoc,
  { connector, pins, stub }: LineNode,
  nets: Readonly<Record<string, string>>,
): SpliceRefusal | null {
  const joints = Object.keys(nets);
  if (!DEST_RE.test(`${connector}.1`)) return { ok: false, reason: "name", connector };
  const different = new Set(joints.map((c) => pins[c]));
  if (joints.some((c) => !DEST_RE.test(`X.${pins[c] ?? ""}`)) || different.size < joints.length)
    return { ok: false, reason: "pins", connector };
  if (stub.trim() && parseCutLengthMm(stub) === null) return { ok: false, reason: "stub", connector };
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  const drawn = doc.nodes.find((n) => n.name.trim() === connector);
  if (!ct) return drawn ? { ok: false, reason: "table", connector } : null;
  if (!drawn || isLineSplice(drawn)) return { ok: false, reason: "name", connector };
  if (!isAutoLinkEnabled(ct.table)) return { ok: false, reason: "table", connector };
  const graph = buildNetGraph(doc);
  const type = fixedType(ct.table);
  for (const c of joints) {
    const pin = `${connector}.${pins[c]}`;
    const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === pins[c]);
    if (!rows.length && type && !type.labels.includes(pins[c]!)) return { ok: false, reason: "no-pin", pin };
    // a wire may be written at its other end only
    if (rows.some((r) => !isFreeRow(r, ct.cols)) || graph.wires.some((w) => w.b === pin))
      return { ok: false, reason: "occupied", pin };
    const net = rows.map((r) => rowNet(r, ct.cols.net)).find(Boolean);
    if (net && nets[c] && netKey(net) !== netKey(nets[c])) return { ok: false, reason: "net", pin };
  }
  return null;
}

/** The row of an end that goes to the other, when that end has a table. */
function rowBetween(
  tables: readonly CavityTable[],
  end: string,
  other: string,
): { ct: CavityTable; row: string[] } | null {
  const m = DEST_RE.exec(end);
  for (const ct of m ? tables : []) {
    if (ct.owner !== m![1]) continue;
    const row = ct.table.rows.find(
      (r) => cell(r, ct.cols.cavity) === m![2] && destLabel(r, ct.cols) === other,
    );
    if (row) return { ct, row };
  }
  return null;
}

/**
 * The row of a pin that has a wire to `other` without saying so, as when the wire is
 * only written at its other end. A length in it would be taken for that of whichever
 * wire is linked to it next.
 */
function looseRow(tables: readonly CavityTable[], end: string, other: string): PinRow | null {
  const [pin, to] = [DEST_RE.exec(end), DEST_RE.exec(other)];
  if (!pin) return null;
  const place = to ? { connector: to[1]!, cavity: to[2]! } : { connector: other };
  return endRow(tables, { connector: pin[1]!, cavity: pin[2]! }, place);
}

/** Sends a row to an end as the tables write it: a pin, or a plain splice, which has none. */
function send(ct: CavityTable, row: string[], end: string): void {
  const m = DEST_RE.exec(end);
  if (m) writeDest(row, ct.cols, { connector: m[1]!, cavity: m[2]! });
  else {
    setCell(row, ct.cols.dest, end);
    if (ct.cols.destPin !== undefined) setCell(row, ct.cols.destPin, "");
  }
}

const link = (doc: HarnessDoc, at: PinRow, lengths?: LengthLink): void =>
  void autoLinkRow(doc, at.ct.table.id, at.ct.table.rows.indexOf(at.row), lengths);

const PROPS = ["net", "color", "section", "type", "func"] as const;

/** Fills what a row does not say about its wire from another row of the same table. */
function describe(ct: CavityTable, row: string[], like: string[]): void {
  for (const prop of PROPS) {
    const col = ct.cols[prop];
    if (col !== undefined && isBlankCell(cell(row, col))) setCell(row, col, cell(like, col));
  }
}

/** A cable like another, under a free name made from its own. */
function addPiece(doc: HarnessDoc, like: Cable): Cable {
  let i = 2;
  while (findCable(doc, `${like.name}-${i}`)) i++;
  const piece: Cable = { ...like, name: `${like.name}-${i}` };
  delete piece.grounds;
  doc.cables!.push(piece);
  return piece;
}

/**
 * The shield goes on through the splice, so a piece not grounded at an end of
 * its own is grounded there. A shield nobody has grounded is left for the check.
 */
function groundPiece(piece: Cable, splice: string): void {
  if (piece.shielded && !piece.grounds?.length) piece.grounds = [{ end: splice, to: splice }];
}

/** The table of a splice, with the columns its wires need and no rows. */
function spliceTable(doc: HarnessDoc, t: Translate, node: HNode, typed: boolean): Table {
  const table = cavityTable(t, node.x + 60, node.y - 120, node.name, doc.wireUnit);
  table.node = node.id;
  // it is not a connector somebody makes, so it has no type to be told, nor pins to note things on
  delete table.connector;
  table.rows = [];
  table.head!.pop();
  if (typed) insertColumn(table, table.head!.length, t("table.head.type"));
  if (doc.cables) insertColumn(table, table.head!.length, t("table.head.cable"));
  collapseTable(doc, table);
  return table;
}

/**
 * Both lengths of a branch cut part of the way along, in the unit it was written in.
 * A place that was pointed at is no more exact than two figures.
 */
export function cutLength(len: string, share: number, exact = false): [string, string] {
  const m = parseLengthMm(len) === null ? null : /^([0-9]+(?:[.,][0-9]+)?)(.*)$/.exec(len.trim());
  if (!m) return ["", ""];
  const whole = Number(m[1]!.replace(",", "."));
  let first = whole * share;
  // close to the far end two figures can be more than there is
  for (let figures = 2, rough = whole; !exact && rough >= whole && figures < 9; figures++)
    rough = first = Number((whole * share).toPrecision(figures));
  const text = (n: number): string => {
    const digits = String(Number(n.toFixed(4)));
    return (m[1]!.includes(",") ? digits.replace(".", ",") : digits) + m[2]!;
  };
  return [text(first), text(whole - first)];
}

/** One wire of a line as the tables have it now: the rows of its two ends that say so. */
interface Cut {
  joint: string;
  a: string;
  b: string;
  near: PinRow | null;
  far: PinRow | null;
}

/** What is to be cut, or null when a wire is no longer in the tables. */
function readLine(tables: readonly CavityTable[], line: Line): Cut[] | null {
  const cuts = Object.entries(line.wires).map(([joint, [a, b]]) => ({
    joint,
    a,
    b,
    near: rowBetween(tables, a, b),
    far: rowBetween(tables, b, a),
  }));
  return cuts.every(({ near, far }) => near || far) ? cuts : null;
}

const said = (at: PinRow | null, prop: "net" | "cable" | "type" | "length"): string => {
  const value = at ? cell(at.row, at.ct.cols[prop]) : "";
  return isBlankCell(value) ? "" : value;
};

/** A cable that goes on past a splice as one, with what was known of it before. */
interface WholeCable {
  lengthMm: number | null;
  /** its wires that ran all the way in one piece, whose length is that of the cable */
  uncut: ReadonlySet<string>;
}

/**
 * The cables that are not cut with the wires, by their key: one that has other wires
 * between the same two places. Its jacket is opened at the splice, and it stays one cable.
 */
function wholeCables(doc: HarnessDoc, cut: readonly Cut[]): Map<string, WholeCable> {
  const own = new Set(cut.map(({ a, b }) => wireKey(a, b)));
  const keyOf = ({ wire }: RoutedWire): string => wireKey(wire.from, wire.to);
  const out = new Map<string, WholeCable>();
  for (const { cable, runs, lengthMm } of cableStates(doc)) {
    const isCut = (run: readonly RoutedWire[]): boolean => run.some((r) => own.has(keyOf(r)));
    const between = (run: readonly RoutedWire[]): string => wireKey(...endsOf(run));
    const past = new Set(runs.filter((run) => !isCut(run)).map(between));
    const mine = runs.filter(isCut);
    if (!mine.length || !mine.every((run) => past.has(between(run)))) continue;
    out.set(cableKey(cable.name), { lengthMm, uncut: new Set(uncutWires(runs).map(keyOf)) });
  }
  return out;
}

/** The rows a wire is written in, at either end, where there is a column for its length. */
function lengthRows(doc: HarnessDoc, { wire }: RoutedWire): PinRow[] {
  const tables = cavityTables(doc);
  const ends = [
    [wire.from, wire.to],
    [wire.to, wire.from],
  ] as const;
  return ends.flatMap(([a, b]) => {
    const at = rowBetween(tables, a, b);
    return at && at.ct.cols.length !== undefined ? [at] : [];
  });
}

/**
 * Leaves a cable that goes on with the length it had, when that was typed for a wire that
 * is cut now: another wire that runs all the way gets it. Where its wires disagreed it had
 * none, and one of them being cut does not settle which was right. False when a length is lost.
 */
function settleCable(doc: HarnessDoc, name: string, before: WholeCable, text: string): boolean {
  const state = cableStates(doc).find(({ cable }) => cableKey(cable.name) === name);
  const uncut = state?.ends ? uncutWires(state.runs) : [];
  if (before.lengthMm === null) {
    if (state?.lengthMm !== null)
      for (const at of uncut.flatMap((route) => lengthRows(doc, route))) dropLength(at.ct, at.row);
    return false;
  }
  if (state && state.lengthMm !== null) return true;
  const at = uncut.flatMap((route) => lengthRows(doc, route))[0];
  if (!at) return false;
  setCell(at.row, at.ct.cols.length!, text);
  link(doc, at);
  return true;
}

/**
 * Cuts a line where it is told to and joins it again through a splice, with the wires
 * of what goes there when that is given. A cable whose wires are all cut is cut with
 * them: the piece past the splice, and the one to the node, are cables of their own.
 *
 * The splice is drawn beside the bundle on a branch of no length, like any
 * other. Mutates the document only when it can all be done.
 */
export function spliceLine(
  doc: HarnessDoc,
  t: Translate,
  at: SplicePlace,
  line: Line,
  nodes: readonly LineNode[],
): SpliceOutcome {
  const tables = cavityTables(doc);
  const cut = readLine(tables, line);
  if (!cut) return { ok: false, reason: "gone" };
  const nets = Object.fromEntries(
    cut.map(({ joint, near, far }) => [joint, said(near, "net") || said(far, "net")]),
  );
  const no = refusal(doc, nodes, nets);
  if (no) return no;
  const whole = wholeCables(doc, cut);
  const anchor = anchorAt(doc, at);
  if (!anchor) return { ok: false, reason: "gone" };

  const splice: HNode = {
    id: uid("n"),
    ...clearSpot(doc, anchor),
    kind: "connector",
    // one about to be made may be called what the splice would have been
    name: freeSpliceName(
      doc,
      nodes.map((n) => n.connector),
    ),
    style: cut.length > 1 ? CAN_SPLICE : WIRE_SPLICE,
    refs: "",
  };
  doc.nodes.push(splice);
  const show = connectNodes(doc, anchor.id, splice.id);
  if (show) show.len = "0 mm";
  const typed = cut.some(({ near, far }) => said(near, "type") || said(far, "type"));
  const table = spliceTable(doc, t, splice, typed);
  doc.tables.push(table);

  const own = cavityTables(doc).find((c) => c.table === table)!;
  const pieces = new Map<string, Cable>();
  const cabled = new Map<string, string>();
  let unmeasured = false;
  for (const { joint, a, b, near, far } of cut) {
    const name = said(near, "cable") || said(far, "cable");
    const cable = name ? findCable(doc, name) : undefined;
    const goesOn = cable && whole.get(cableKey(cable.name));
    for (const end of [near ?? looseRow(tables, a, b), far ?? looseRow(tables, b, a)]) {
      const text = said(end, "length");
      if (!end || !dropLength(end.ct, end.row)) continue;
      // the length of a piece is its own, and that of a wire all the way is the cable's
      if (cable && goesOn?.uncut.has(wireKey(a, b))) cabled.set(cableKey(cable.name), text);
      else unmeasured = true;
    }
    const here = { connector: splice.name, cavity: joint };
    for (const end of [near, far]) if (end) writeDest(end.row, end.ct.cols, here);
    const rows = [a, b].map((end) => {
      const row = insertCavityRow(own, joint);
      send(own, row, end);
      return row;
    });
    // each half is described by its own end, and by the other where that says nothing
    for (const end of [near, far]) if (end) link(doc, end);
    if (own.cols.net !== undefined) for (const row of rows) setCell(row, own.cols.net, nets[joint]!);
    describe(own, rows[0]!, rows[1]!);
    describe(own, rows[1]!, rows[0]!);

    if (!cable || own.cols.cable === undefined) continue;
    if (goesOn) {
      for (const row of rows) setCell(row, own.cols.cable, cable.name);
      continue;
    }
    const key = cableKey(cable.name);
    const piece = pieces.get(key) ?? addPiece(doc, cable);
    pieces.set(key, piece);
    setCell(rows[0]!, own.cols.cable, cable.name);
    setCell(rows[1]!, own.cols.cable, piece.name);
    if (far?.ct.cols.cable !== undefined) setCell(far.row, far.ct.cols.cable, piece.name);
  }
  for (const [key, piece] of pieces) {
    const cable = findCable(doc, key)!;
    if (!cable.grounds?.length) continue;
    const far = cut.map(({ b }) => endpointConnector(b));
    const beyond = cable.grounds.filter((g) => far.includes(g.end));
    cable.grounds = cable.grounds.filter((g) => !far.includes(g.end));
    if (beyond.length) piece.grounds = beyond;
    groundPiece(cable, splice.name);
    groundPiece(piece, splice.name);
  }
  for (const [name, text] of cabled) if (!settleCable(doc, name, whole.get(name)!, text)) unmeasured = true;

  const made = attach(doc, t, splice, nodes);
  return { ok: true, splice: splice.id, name: splice.name, made, ...(unmeasured ? { unmeasured } : {}) };
}

/** The point of the bundle a splice is to be at, where a branch is cut unless there is one already. */
function anchorAt(doc: HarnessDoc, at: SplicePlace): HNode | null {
  const gains = at.measured && findSegment(doc, at.measured.segment);
  if (gains) gains.len = at.measured!.len;
  if ("node" in at) return findNode(doc, at.node) ?? null;
  const seg = findSegment(doc, at.segment);
  const tail = doc.segments.length;
  const anchor = seg && splitSegment(doc, seg, at.share);
  if (!anchor) return null;
  seg.len = at.lengths[0].trim();
  doc.segments[tail]!.len = at.lengths[1].trim();
  return anchor;
}

function freeSpliceName(doc: HarnessDoc, besides: readonly string[]): string {
  const name = nextSpliceName(doc);
  if (!besides.includes(name)) return name;
  const taken = new Set([...doc.nodes.map((n) => n.name.trim()), ...besides]);
  let i = 1;
  while (taken.has(`CS${i}`)) i++;
  return `CS${i}`;
}

/** Whether a wire of a splice is still without a length to be cut to. */
export function awaitsLength(doc: HarnessDoc, splice: string): boolean {
  const routes = routeWires(doc);
  const cuts = cutLengths(doc, routes);
  return routes.some(
    ({ wire }) =>
      cuts.get(wire.index)!.mm === null &&
      [wire.from, wire.to].some((end) => endpointConnector(end) === splice),
  );
}

/** The net of a wire splice, or nothing when its wires are on none. */
export function netOfSplice(doc: HarnessDoc, spliceId: string): string {
  const splice = findNode(doc, spliceId);
  return (splice && Object.values(netsOf(doc, splice)).find(Boolean)) ?? "";
}

/** The net of each joint of a splice. */
function netsOf(doc: HarnessDoc, splice: HNode): Record<string, string> {
  const own = cavityTables(doc).find((c) => c.owner === splice.name.trim());
  return Object.fromEntries(
    jointsOf(splice).map((joint) => [
      joint,
      own?.table.rows
        .filter((r) => cell(r, own.cols.cavity) === joint)
        .map((r) => rowNet(r, own.cols.net))
        .find(Boolean) ?? "",
    ]),
  );
}

/** Joins more to a splice that is there. */
export function addLineNodes(
  doc: HarnessDoc,
  t: Translate,
  spliceId: string,
  nodes: readonly LineNode[],
): SpliceOutcome {
  const splice = findNode(doc, spliceId);
  if (!splice || !isLineSplice(splice) || !cavityTables(doc).some((c) => c.owner === splice.name))
    return { ok: false, reason: "gone" };
  const no = refusal(doc, nodes, netsOf(doc, splice));
  if (no) return no;
  return { ok: true, splice: splice.id, name: splice.name, made: attach(doc, t, splice, nodes) };
}

/** Wires what was already found to be possible to a splice, making connectors and branches where there are none. */
function attach(
  doc: HarnessDoc,
  t: Translate,
  splice: HNode,
  nodes: readonly LineNode[],
): { node: string; table: string }[] {
  const joints = jointsOf(splice);
  // one with a branch is reached through the bundle: its wire is no stub, and is longer than one
  const reached = new Set(doc.nodes.filter((n) => nodeDegree(doc, n.id) > 0).map((n) => n.name.trim()));
  const out = nodes.flatMap(
    (node) =>
      attachOne(doc, t, splice, joints, reached.has(node.connector) ? { ...node, stub: "" } : node) ?? [],
  );
  const own = cavityTables(doc).find((c) => c.owner === splice.name)!;
  const order = (row: string[]): number => joints.indexOf(cell(row, own.cols.cavity));
  own.table.rows.sort((a, b) => order(a) - order(b));
  return out;
}

function attachOne(
  doc: HarnessDoc,
  t: Translate,
  splice: HNode,
  joints: readonly string[],
  node: LineNode,
): { node: string; table: string } | undefined {
  const anchor = anchorOf(doc, splice);
  const mm = parseCutLengthMm(node.stub);
  let made: { node: string; table: string } | undefined;
  let device = doc.nodes.find((n) => n.name.trim() === node.connector);
  if (!device) {
    device = {
      id: uid("n"),
      ...besideBundle(doc, anchor),
      kind: "connector",
      name: node.connector,
      style: "plug",
      refs: "",
    };
    doc.nodes.push(device);
    const table = cavityTableFor(t, device, doc.wireUnit);
    const { cavity } = tableColumns(table);
    table.rows = table.rows.slice(0, joints.length);
    joints.forEach((c, i) => setCell(table.rows[i]!, cavity!, node.pins[c]!));
    if (doc.cables) insertColumn(table, table.head!.length - 1, t("table.head.cable"));
    doc.tables.push(table);
    made = { node: device.id, table: table.id };
  }
  if (!nodeDegree(doc, device.id)) {
    const stub = connectNodes(doc, anchor.id, device.id);
    if (stub) stub.len = mm === null ? "" : `${mmText(mm)} mm`;
  }

  const tables = cavityTables(doc);
  const own = tables.find((c) => c.owner === splice.name)!;
  const theirs = tables.find((c) => c.owner === node.connector)!;
  const pieces = new Map<string, Cable>();
  for (const c of joints) {
    const rows = own.table.rows.filter((r) => cell(r, own.cols.cavity) === c);
    const [trunk, onward] = rows.filter((r) => !isFreeRow(r, own.cols));
    const row = rows.find((r) => isUnwrittenRow(r, own.cols)) ?? insertCavityRow(own, c);
    send(own, row, `${node.connector}.${node.pins[c]}`);
    // what the pin already says about its wire is kept, and the rest is as the trunk
    link(doc, { ct: own, row });
    const pin = rowBetween(tables, `${node.connector}.${node.pins[c]}`, `${splice.name}.${c}`);
    if (pin) link(doc, pin);
    if (trunk) describe(own, row, trunk);
    if (mm !== null && own.cols.length !== undefined) setCell(row, own.cols.length, mmText(mm));
    link(doc, { ct: own, row }, mm === null ? "fill" : "typed");
    if (pin?.ct.cols.net !== undefined && own.cols.net !== undefined && !said(pin, "net"))
      setCell(pin.row, pin.ct.cols.net, cell(row, own.cols.net));

    const name = trunk && own.cols.cable !== undefined ? cell(trunk, own.cols.cable) : "";
    const cable = isBlankCell(name) ? undefined : findCable(doc, name);
    // one that goes on past the splice has nothing cut from it
    if (!cable || (onward && cableKey(cell(onward, own.cols.cable)) === cableKey(name))) continue;
    const key = cableKey(cable.name);
    const piece = pieces.get(key) ?? addPiece(doc, cable);
    pieces.set(key, piece);
    if (cable.grounds?.length) groundPiece(piece, splice.name);
    setCell(row, own.cols.cable!, piece.name);
    if (theirs.cols.cable !== undefined && pin) setCell(pin.row, theirs.cols.cable, piece.name);
  }
  return made;
}

/** The point of the bundle a splice is at: the other end of the branch that shows it. */
function anchorOf(doc: HarnessDoc, splice: HNode): HNode {
  const show = doc.segments.find((s) => s.a === splice.id || s.b === splice.id);
  return (show && findNode(doc, show.a === splice.id ? show.b : show.a)) ?? splice;
}

/** How far from the bundle the connector of a new node is put. */
const NODE_OFF = 160;

/** A place square to the bundle, on the side with more room. */
function besideBundle(doc: HarnessDoc, anchor: HNode): Point {
  const along = doc.segments.find((s) => s.b === anchor.id || s.a === anchor.id);
  const path = along ? segmentPath(doc, along) : null;
  const angle = path ? alongPolyline(path, along!.b === anchor.id ? 1 : 0).angle : 0;
  const spots = [1, -1].map((side) => ({
    x: Math.round(anchor.x - Math.sin(angle) * NODE_OFF * side),
    y: Math.round(anchor.y + Math.cos(angle) * NODE_OFF * side),
  }));
  const room = (p: Point): number => Math.min(...doc.nodes.map((n) => dist(n, p)));
  return room(spots[1]!) > room(spots[0]!) ? spots[1]! : spots[0]!;
}

export type RejoinOutcome =
  | { ok: false }
  | {
      ok: true;
      /** a length typed for a piece is gone, and the whole wire has none in its place */
      unmeasured?: boolean;
    };

/**
 * Joins the line again where a splice is about to be taken away, so that it does
 * not end there. The first two wires of a joint are the line; the others are left
 * to be disconnected. Where H and L do not run between the same two places, or
 * there is more than one node on it, nobody can tell which wires were the line,
 * and nothing is joined.
 */
export function rejoinTrunk(doc: HarnessDoc, splice: string): RejoinOutcome {
  const own = cavityTables(doc).find((c) => c.owner === splice);
  if (!own) return { ok: false };
  const joints = jointsOf(doc.nodes.find((n) => n.name.trim() === splice));
  const legs = joints.map((c) =>
    own.table.rows.filter((r) => cell(r, own.cols.cavity) === c && !isFreeRow(r, own.cols)),
  );
  const endOf = (row: string[]): string => destLabel(row, own.cols);
  const placeOf = (row: string[]): string => {
    const name = endpointConnector(endOf(row));
    return canLine(name)?.bus ?? name;
  };
  if (legs.some((rows) => rows.length < 2 || rows.length > 3)) return { ok: false };
  if (legs.some((rows) => [0, 1].some((i) => placeOf(rows[i]!) !== placeOf(legs[0]![i]!))))
    return { ok: false };
  // one wire written twice, or two of one connector, would be joined to itself
  if (legs.some(([a, b]) => endpointConnector(endOf(a!)) === endpointConnector(endOf(b!))))
    return { ok: false };

  const tables = cavityTables(doc);
  const routes = routeWires(doc);
  const states = cableStates(doc, routes);
  const lengths = cutLengths(doc, routes, states);
  // all of it is read and checked before any of it is written
  const cuts = legs.map((rows, i) => {
    const [a, b] = [endOf(rows[0]!), endOf(rows[1]!)];
    const here = `${splice}.${joints[i]}`;
    const [near, far] = [rowBetween(tables, a, here), rowBetween(tables, b, here)];
    const pins = [near ?? looseRow(tables, a, here), far ?? looseRow(tables, b, here)];
    const doubted = pins.some((pin, end) => pin && inDoubt(doc, { ct: own, row: rows[end]! }, pin));
    // a piece is what both of its ends say, and not only its row at the splice
    const pieces = [a, b].map(
      (end) => routes.find(({ wire }) => wireKey(wire.from, wire.to) === wireKey(end, here))!.wire,
    );
    const [one, other] = pieces.map((wire) => cableKey(wire.cable ?? ""));
    return {
      a,
      b,
      near,
      far,
      pins,
      // one that runs all the way in a cable that was not cut here is as long as the cable
      measured:
        one === other &&
        states.some(
          ({ cable, lengthMm, runs }) =>
            cableKey(cable.name) === one &&
            lengthMm !== null &&
            runs.some((run) => run.length === 2 && pieces.every((wire) => run.some((r) => r.wire === wire))),
        ),
      whole: doubted ? "" : wholeLength(pieces.map((wire) => lengths.get(wire.index)!)),
      written: [{ ct: own, row: rows[0]! }, { ct: own, row: rows[1]! }, ...pins].some(
        (end) => end && !isBlankCell(cell(end.row, end.ct.cols.length)),
      ),
      cables: pieces.map((wire) => wire.cable ?? "") as [string, string],
    };
  });
  if (cuts.some(({ near, far }) => !near && !far)) return { ok: false };

  const gone = new Set(own.table.rows.map((r) => cableKey(cell(r, own.cols.cable))).filter((name) => name));
  let unmeasured = false;
  for (const { a, b, near, far, pins, measured, whole, written, cables } of cuts) {
    // no end keeps the length of a piece, or linking would make it that of the whole wire
    for (const pin of pins) if (pin) dropLength(pin.ct, pin.row);
    if (near) send(near.ct, near.row, b);
    if (far) send(far.ct, far.row, a);
    link(doc, (near ?? far)!, "leave");
    const [cable, piece] = firstMade(doc, ...cables);
    let kept = measured;
    // a pin that did not say where its wire goes may say so now
    for (const [i, end] of [near ?? rowBetween(tables, a, b), far ?? rowBetween(tables, b, a)].entries()) {
      if (!end) continue;
      const { length, cable: col } = end.ct.cols;
      if (length !== undefined && !measured) {
        setCell(end.row, length, whole);
        kept ||= whole !== "";
      }
      if (col !== undefined && (cables[i] !== cable || isBlankCell(cell(end.row, col))))
        setCell(end.row, col, cable);
    }
    if (written && !kept) unmeasured = true;
    joinPieces(doc, splice, cable, piece);
    if (piece) gone.add(cableKey(piece));
  }
  // the pieces that were cables only of the splice went with it
  for (const { table, cols, owner } of tables) {
    if (owner === splice || cols.cable === undefined) continue;
    for (const row of table.rows)
      if (endpointConnector(destLabel(row, cols)) !== splice) gone.delete(cableKey(cell(row, cols.cable)));
  }
  if (gone.size) doc.cables = doc.cables?.filter((c) => !gone.has(cableKey(c.name)));
  return { ok: true, ...(unmeasured ? { unmeasured } : {}) };
}

/** What is typed for a wire that is whole again: nothing unless both its pieces are known, and one was typed. */
function wholeLength(pieces: readonly CutLength[]): string {
  const known = pieces.flatMap(({ mm }) => mm ?? []);
  if (known.length < pieces.length || !pieces.some(({ typed }) => typed)) return "";
  return String(Number(known.reduce((sum, mm) => sum + mm, 0).toFixed(1)));
}

/**
 * Two cables that are one again, the one it goes on as first. That is the one
 * there was before the other was cut from it, which is put after it in the list.
 * Where only one of the pieces is in a cable, the whole wire is in that one.
 */
function firstMade(doc: HarnessDoc, a: string, b: string): [string, string] {
  if (!a) return [b, a];
  const at = (name: string): number =>
    doc.cables?.findIndex((c) => cableKey(c.name) === cableKey(name)) ?? -1;
  return at(b) >= 0 && at(b) < at(a) ? [b, a] : [a, b];
}

/** Gives a cable the grounds of the piece it is one with again. */
function joinPieces(doc: HarnessDoc, splice: string, name: string, pieceName: string): void {
  const cable = findCable(doc, name);
  const piece = findCable(doc, pieceName);
  if (!cable || !piece || cable === piece) return;
  const grounds = [...(cable.grounds ?? []), ...(piece.grounds ?? [])].filter((g) => g.end !== splice);
  delete piece.grounds;
  if (grounds.length) cable.grounds = grounds;
  else delete cable.grounds;
}

/** The splice a table is of, when it is one that is not there without it. */
export const lineSpliceOfTable = (doc: HarnessDoc, tableId: string): HNode | undefined =>
  doc.nodes.find((n) => isLineSplice(n) && tableForNode(doc, n.id)?.id === tableId);
