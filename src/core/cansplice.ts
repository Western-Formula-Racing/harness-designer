/**
 * CAN splices: where a node joins a CAN trunk.
 *
 * H and L are cut at the same place and each is joined to the wire of the node,
 * so the two joints are one part here. It has a cavity table like a connector,
 * with a row for each wire crimped into `H` or `L`, and that is all there is to
 * it: a wire from one splice to the next is `S1.H → S2.H`, and lengths, cables,
 * nets and exports read it as they read any other wire.
 */
import { autoLinkRow, insertCavityRow } from "./autolink";
import { segmentPath } from "./branchpath";
import { cableKey, findCable } from "./cables";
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
import { CAN_SPLICE, findNode, findSegment, isCanSplice, nextName, nodeDegree, tableForNode } from "./doc";
import { cavityTable, cavityTableFor } from "./factories";
import { fixedType } from "./fixedpins";
import { alongPolyline, dist } from "./geometry";
import { connectNodes, nextSpliceName, splitSegment } from "./graphedit";
import { uid } from "./ids";
import { parseLengthMm } from "./length";
import { clearSpot, SPLICE_ROOM } from "./netconnect";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import { endpointConnector, pathNodes, routeWires } from "./routing";
import type { Cable, HarnessDoc, HNode, Point, Table, WireRow } from "./types";
import { usesLengths } from "./wirelengths";
import type { Translate } from "@/i18n";

export type CanConductor = "H" | "L";
export const CONDUCTORS: readonly CanConductor[] = ["H", "L"];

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

/** The H and L wires of a bus that run together through a branch. */
export interface CanTrunk {
  /** each wire from the same end to the same end, as the tables write them */
  wires: Record<CanConductor, readonly [string, string]>;
  /** what is at the two ends, to be shown */
  ends: readonly [string, string];
  /** the branch is drawn from the first of the ends towards the second */
  forward: boolean;
}

/** Every CAN pair a branch carries. A wire with no partner beside it is not a bus that can be spliced. */
export function canTrunks(doc: HarnessDoc, segmentId: string): CanTrunk[] {
  const seg = findSegment(doc, segmentId);
  if (!seg) return [];
  const plain = new Set(doc.nodes.filter((n) => n.style === "splice").map((n) => n.name.trim()));
  // H and L may each end at a splice of its own: `BUS_CAN_H_SPL` and `BUS_CAN_L_SPL` are one place
  const placeOf = (endpoint: string): string => {
    const name = endpointConnector(endpoint);
    return (plain.has(name) && canLine(name)?.bus) || name;
  };

  const waiting = new Map<string, { conductor: CanConductor; ends: readonly [string, string] }[]>();
  const out: CanTrunk[] = [];
  for (const { wire, path, jointed } of routeWires(doc)) {
    if (jointed || !path.includes(segmentId)) continue;
    const line = lineOf(wire);
    if (!line) continue;
    const flipped = placeOf(wire.from) > placeOf(wire.to);
    const ends = flipped ? ([wire.to, wire.from] as const) : ([wire.from, wire.to] as const);
    const key = [line.bus, ...ends.map(placeOf)].join("\u0000");
    const found = waiting.get(key) ?? [];
    waiting.set(key, found);
    const at = found.findIndex((w) => w.conductor !== line.conductor);
    if (at < 0) {
      found.push({ conductor: line.conductor, ends });
      continue;
    }
    const other = found.splice(at, 1)[0]!;
    const start = doc.nodes.find((n) => n.name.trim() === endpointConnector(ends[0]));
    const nodes = start ? pathNodes(doc, start.id, flipped ? [...path].reverse() : path) : [];
    out.push({
      wires: line.conductor === "H" ? { H: ends, L: other.ends } : { H: other.ends, L: ends },
      ends: [endpointConnector(ends[0]), endpointConnector(ends[1])],
      forward: nodes.indexOf(seg.a) <= nodes.indexOf(seg.b),
    });
  }
  return out;
}

const lineOf = (wire: WireRow): ReturnType<typeof canLine> => canLine(wire.net ?? "") ?? canLine(wire.func);

/** The pins of a connector that are named as a CAN pair, by their net or what they do. */
export function canPins(doc: HarnessDoc, connector: string): Partial<Record<CanConductor, string>> {
  const out: Partial<Record<CanConductor, string>> = {};
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  for (const row of ct?.table.rows ?? []) {
    const line = canLine(cell(row, ct!.cols.net)) ?? canLine(cell(row, ct!.cols.func));
    const cavity = cell(row, ct!.cols.cavity);
    if (line && cavity && isFreeRow(row, ct!.cols)) out[line.conductor] ??= cavity;
  }
  return out;
}

/** The node to join to the bus. */
export interface CanNode {
  /** a connector of the drawing, or the name of one to make */
  connector: string;
  pins: Record<CanConductor, string>;
  /** length of the branch drawn to it, when it has none yet */
  stub: string;
}

export type CanRefusal =
  | { ok: false; reason: "gone" | "name" | "pins" | "table" }
  /** the connector type has no such pin, or the pin has a wire, or it is on another net */
  | { ok: false; reason: "no-pin" | "occupied" | "net"; pin: string };

export type CanOutcome =
  | {
      ok: true;
      /** id and name of the splice */
      splice: string;
      name: string;
      /** the connector made for the node, with its table, when it was not on the drawing */
      made?: { node: string; table: string };
    }
  | CanRefusal;

/** Why a node cannot be joined, or null when it can. Decided before anything is written. */
function refusal(doc: HarnessDoc, node: CanNode, nets: Record<CanConductor, string>): CanRefusal | null {
  const { connector, pins } = node;
  if (!DEST_RE.test(`${connector}.1`)) return { ok: false, reason: "name" };
  if (CONDUCTORS.some((c) => !DEST_RE.test(`X.${pins[c]}`)) || pins.H === pins.L)
    return { ok: false, reason: "pins" };
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  const drawn = doc.nodes.find((n) => n.name.trim() === connector);
  if (!ct) return drawn ? { ok: false, reason: "table" } : null;
  if (!drawn || isCanSplice(drawn)) return { ok: false, reason: "name" };
  if (!isAutoLinkEnabled(ct.table)) return { ok: false, reason: "table" };
  const graph = buildNetGraph(doc);
  const type = fixedType(ct.table);
  for (const c of CONDUCTORS) {
    const pin = `${connector}.${pins[c]}`;
    const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === pins[c]);
    if (!rows.length && type && !type.labels.includes(pins[c])) return { ok: false, reason: "no-pin", pin };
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

/** Sends a row to an end as the tables write it: a pin, or a plain splice, which has none. */
function send(ct: CavityTable, row: string[], end: string): void {
  const m = DEST_RE.exec(end);
  if (m) writeDest(row, ct.cols, { connector: m[1]!, cavity: m[2]! });
  else {
    setCell(row, ct.cols.dest, end);
    if (ct.cols.destPin !== undefined) setCell(row, ct.cols.destPin, "");
  }
}

const link = (doc: HarnessDoc, at: { ct: CavityTable; row: string[] }): void =>
  void autoLinkRow(doc, at.ct.table.id, at.ct.table.rows.indexOf(at.row));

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

/** The table of a CAN splice, with the columns its wires need and no rows. */
function spliceTable(doc: HarnessDoc, t: Translate, node: HNode, typed: boolean): Table {
  const table = cavityTable(t, node.x + 60, node.y - 120, node.name, doc.wireUnit);
  table.node = node.id;
  // it is not a connector somebody makes, so it has no type to be told, nor pins to note things on
  delete table.connector;
  table.rows = [];
  table.head!.pop();
  if (usesLengths(doc)) insertColumn(table, table.head!.length, t("table.head.length"));
  if (typed) insertColumn(table, table.head!.length, t("table.head.type"));
  if (doc.cables) insertColumn(table, table.head!.length, t("table.head.cable"));
  collapseTable(doc, table);
  return table;
}

/** Both lengths of a branch cut part of the way along, in the unit it was written in. */
export function cutLength(len: string, share: number): [string, string] {
  const m = parseLengthMm(len) === null ? null : /^([0-9]+(?:[.,][0-9]+)?)(.*)$/.exec(len.trim());
  if (!m) return ["", ""];
  const whole = Number(m[1]!.replace(",", "."));
  const first = Number((whole * share).toPrecision(2));
  const text = (n: number): string => {
    const digits = String(Number(n.toFixed(4)));
    return (m[1]!.includes(",") ? digits.replace(".", ",") : digits) + m[2]!;
  };
  return [text(first), text(whole - first)];
}

/** What a trunk is called at each of its wires now, or null when a wire is no longer in the tables. */
function readTrunk(tables: readonly CavityTable[], trunk: Pick<CanTrunk, "wires">) {
  const read = (c: CanConductor) => {
    const [a, b] = trunk.wires[c];
    const near = rowBetween(tables, a, b);
    const far = rowBetween(tables, b, a);
    return near || far ? { a, b, near, far } : null;
  };
  const [H, L] = [read("H"), read("L")];
  return H && L ? { H, L } : null;
}

const said = (at: { ct: CavityTable; row: string[] } | null, prop: "net" | "cable" | "type"): string => {
  const value = at ? cell(at.row, at.ct.cols[prop]) : "";
  return isBlankCell(value) ? "" : value;
};

/**
 * Where a splice goes: part of the way along a branch, with what its two halves
 * measure in the order it is drawn, or at a junction of the bundle.
 */
export type SplicePlace =
  { segment: string; share: number; lengths: readonly [string, string] } | { node: string };

/**
 * Cuts a trunk where a branch is cut and joins it again through a CAN splice,
 * with the wires of a node when one is given. A cable is cut with its wires: the
 * piece past the splice, and the one to the node, are cables of their own.
 *
 * The splice is on a branch of no length, like any other, where a branch is cut
 * or at a junction that is there, and is drawn on the bundle: beside it, it
 * looks like one more connector the bus goes to. Mutates the
 * document only when it can all be done.
 */
export function spliceCan(
  doc: HarnessDoc,
  t: Translate,
  at: SplicePlace,
  trunk: Pick<CanTrunk, "wires">,
  node?: CanNode,
): CanOutcome {
  const seg = "segment" in at ? findSegment(doc, at.segment) : undefined;
  const junction = "node" in at ? findNode(doc, at.node) : undefined;
  const cut = readTrunk(cavityTables(doc), trunk);
  if (!(seg ?? junction) || !cut) return { ok: false, reason: "gone" };
  const nets = {
    H: said(cut.H.near, "net") || said(cut.H.far, "net"),
    L: said(cut.L.near, "net") || said(cut.L.far, "net"),
  };
  const no = node ? refusal(doc, node, nets) : null;
  if (no) return no;

  const tail = doc.segments.length;
  const anchor = seg && "segment" in at ? splitSegment(doc, seg, at.share) : junction;
  if (!anchor) return { ok: false, reason: "gone" };
  if (seg && "segment" in at) {
    seg.len = at.lengths[0].trim();
    doc.segments[tail]!.len = at.lengths[1].trim();
  }

  const splice: HNode = {
    id: uid("n"),
    ...onBundle(doc, anchor),
    kind: "connector",
    // a node about to be made may be called what the splice would have been
    name: freeSpliceName(doc, node?.connector),
    style: CAN_SPLICE,
    refs: "",
  };
  doc.nodes.push(splice);
  const show = connectNodes(doc, anchor.id, splice.id);
  if (show) show.len = "0 mm";
  const typed = CONDUCTORS.some((c) => said(cut[c].near, "type") || said(cut[c].far, "type"));
  const table = spliceTable(doc, t, splice, typed);
  doc.tables.push(table);

  const own = cavityTables(doc).find((c) => c.table === table)!;
  const pieces = new Map<string, Cable>();
  for (const c of CONDUCTORS) {
    const { a, b, near, far } = cut[c];
    const here = { connector: splice.name, cavity: c };
    for (const end of [near, far]) {
      if (!end) continue;
      writeDest(end.row, end.ct.cols, here);
      // what was written was the length of the whole wire, which is two now
      if (end.ct.cols.length !== undefined) setCell(end.row, end.ct.cols.length, "");
    }
    const rows = [a, b].map((end) => {
      const row = insertCavityRow(own, c);
      send(own, row, end);
      return row;
    });
    // each half is described by its own end, and by the other where that says nothing
    for (const end of [near, far]) if (end) link(doc, end);
    if (own.cols.net !== undefined) for (const row of rows) setCell(row, own.cols.net, nets[c]);
    describe(own, rows[0]!, rows[1]!);
    describe(own, rows[1]!, rows[0]!);

    const name = said(near, "cable") || said(far, "cable");
    const cable = name ? findCable(doc, name) : undefined;
    if (!cable || own.cols.cable === undefined) continue;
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
    const far = CONDUCTORS.map((c) => endpointConnector(trunk.wires[c][1]));
    const beyond = cable.grounds.filter((g) => far.includes(g.end));
    cable.grounds = cable.grounds.filter((g) => !far.includes(g.end));
    if (beyond.length) piece.grounds = beyond;
    groundPiece(cable, splice.name);
    groundPiece(piece, splice.name);
  }

  const made = node ? attach(doc, t, splice, node) : undefined;
  return { ok: true, splice: splice.id, name: splice.name, ...(made ? { made } : {}) };
}

/** On the bundle itself, or beside it where another splice or connector is in the way. */
function onBundle(doc: HarnessDoc, anchor: HNode): Point {
  const taken = doc.nodes.some((n) => n.kind === "connector" && dist(n, anchor) < SPLICE_ROOM);
  return taken ? clearSpot(doc, anchor) : { x: anchor.x, y: anchor.y };
}

function freeSpliceName(doc: HarnessDoc, besides = ""): string {
  const name = nextSpliceName(doc);
  return name === besides ? nextName(doc, "CS") : name;
}

/** Joins one more node to a CAN splice that is there. */
export function addCanNode(doc: HarnessDoc, t: Translate, spliceId: string, node: CanNode): CanOutcome {
  const splice = findNode(doc, spliceId);
  const own = splice && cavityTables(doc).find((c) => c.owner === splice.name);
  if (!splice || !isCanSplice(splice) || !own) return { ok: false, reason: "gone" };
  const netOf = (c: CanConductor): string =>
    own.table.rows
      .filter((r) => cell(r, own.cols.cavity) === c)
      .map((r) => rowNet(r, own.cols.net))
      .find(Boolean) ?? "";
  const no = refusal(doc, node, { H: netOf("H"), L: netOf("L") });
  if (no) return no;
  const made = attach(doc, t, splice, node);
  return { ok: true, splice: splice.id, name: splice.name, ...(made ? { made } : {}) };
}

/** Wires a node, already found to be possible, to a splice, making its connector and its branch where there are none. */
function attach(
  doc: HarnessDoc,
  t: Translate,
  splice: HNode,
  node: CanNode,
): { node: string; table: string } | undefined {
  const anchor = anchorOf(doc, splice);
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
    CONDUCTORS.forEach((c, i) => setCell(table.rows[i]!, cavity!, node.pins[c]));
    if (usesLengths(doc)) insertColumn(table, table.head!.length - 1, t("table.head.length"));
    if (doc.cables) insertColumn(table, table.head!.length - 1, t("table.head.cable"));
    doc.tables.push(table);
    made = { node: device.id, table: table.id };
  }
  if (!nodeDegree(doc, device.id)) {
    const stub = connectNodes(doc, anchor.id, device.id);
    if (stub) stub.len = node.stub.trim();
  }

  const tables = cavityTables(doc);
  const own = tables.find((c) => c.owner === splice.name)!;
  const theirs = tables.find((c) => c.owner === node.connector)!;
  const pieces = new Map<string, Cable>();
  for (const c of CONDUCTORS) {
    const rows = own.table.rows.filter((r) => cell(r, own.cols.cavity) === c);
    const trunk = rows.find((r) => !isFreeRow(r, own.cols));
    const row = rows.find((r) => isUnwrittenRow(r, own.cols)) ?? insertCavityRow(own, c);
    send(own, row, `${node.connector}.${node.pins[c]}`);
    // what the pin already says about its wire is kept, and the rest is as the trunk
    link(doc, { ct: own, row });
    const pin = rowBetween(tables, `${node.connector}.${node.pins[c]}`, `${splice.name}.${c}`);
    if (pin) link(doc, pin);
    if (trunk) describe(own, row, trunk);
    link(doc, { ct: own, row });
    if (pin?.ct.cols.net !== undefined && own.cols.net !== undefined && !said(pin, "net"))
      setCell(pin.row, pin.ct.cols.net, cell(row, own.cols.net));

    const name = trunk && own.cols.cable !== undefined ? cell(trunk, own.cols.cable) : "";
    const cable = isBlankCell(name) ? undefined : findCable(doc, name);
    if (!cable) continue;
    const key = cableKey(cable.name);
    const piece = pieces.get(key) ?? addPiece(doc, cable);
    pieces.set(key, piece);
    if (cable.grounds?.length) groundPiece(piece, splice.name);
    setCell(row, own.cols.cable!, piece.name);
    if (theirs.cols.cable !== undefined && pin) setCell(pin.row, theirs.cols.cable, piece.name);
  }
  own.table.rows.sort((a, b) => cell(a, own.cols.cavity).localeCompare(cell(b, own.cols.cavity)));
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
function besideBundle(doc: HarnessDoc, anchor: HNode): { x: number; y: number } {
  const along = doc.segments.find((s) => s.b === anchor.id || s.a === anchor.id);
  const path = along ? segmentPath(doc, along) : null;
  const angle = path ? alongPolyline(path, along!.b === anchor.id ? 1 : 0).angle : 0;
  const spots = [1, -1].map((side) => ({
    x: Math.round(anchor.x - Math.sin(angle) * NODE_OFF * side),
    y: Math.round(anchor.y + Math.cos(angle) * NODE_OFF * side),
  }));
  const room = (p: { x: number; y: number }): number => Math.min(...doc.nodes.map((n) => dist(n, p)));
  return room(spots[1]!) > room(spots[0]!) ? spots[1]! : spots[0]!;
}

/**
 * Joins the trunk again where a CAN splice is about to be taken away, so that
 * the bus does not end there. The first two wires of H and of L are the trunk;
 * the others are left to be disconnected. Where the two do not run between the
 * same places, or there are more nodes than one on it, nobody can tell which wires
 * were the trunk, and nothing is joined.
 */
export function rejoinTrunk(doc: HarnessDoc, splice: string): boolean {
  const own = cavityTables(doc).find((c) => c.owner === splice);
  if (!own) return false;
  const legs = CONDUCTORS.map((c) =>
    own.table.rows.filter((r) => cell(r, own.cols.cavity) === c && !isFreeRow(r, own.cols)),
  );
  const endOf = (row: string[]): string => destLabel(row, own.cols);
  const placeOf = (row: string[]): string => {
    const name = endpointConnector(endOf(row));
    return canLine(name)?.bus ?? name;
  };
  const [high, low] = legs as [string[][], string[][]];
  if (legs.some((rows) => rows.length < 2 || rows.length > 3)) return false;
  if ([0, 1].some((i) => placeOf(high[i]!) !== placeOf(low[i]!))) return false;

  const tables = cavityTables(doc);
  // all of it is checked before any of it is written
  const cuts = legs.map((rows, i) => {
    const [a, b] = [endOf(rows[0]!), endOf(rows[1]!)];
    const here = `${splice}.${CONDUCTORS[i]}`;
    return { a, b, near: rowBetween(tables, a, here), far: rowBetween(tables, b, here) };
  });
  if (cuts.some(({ near, far }) => !near && !far)) return false;

  for (const [i, { a, b, near, far }] of cuts.entries()) {
    // one wire again, as long as the two pieces when both are known
    const pieces = [near, far].map((end) => end && parseLengthMm(cell(end.row, end.ct.cols.length)));
    const whole = pieces[0] && pieces[1] ? String(pieces[0] + pieces[1]) : "";
    for (const end of [near, far])
      if (end && end.ct.cols.length !== undefined) setCell(end.row, end.ct.cols.length, whole);
    if (near) send(near.ct, near.row, b);
    if (far) send(far.ct, far.row, a);
    const cable = own.cols.cable === undefined ? "" : cell(legs[i]![0], own.cols.cable);
    const piece = own.cols.cable === undefined ? "" : cell(legs[i]![1], own.cols.cable);
    if (far?.ct.cols.cable !== undefined) setCell(far.row, far.ct.cols.cable, cable);
    if (near) link(doc, near);
    joinPieces(doc, splice, cable, piece);
  }
  // the pieces that were cables only of the splice went with it
  const gone = new Set(own.table.rows.map((r) => cableKey(cell(r, own.cols.cable))).filter((name) => name));
  for (const { table, cols, owner } of tables) {
    if (owner === splice || cols.cable === undefined) continue;
    for (const row of table.rows)
      if (endpointConnector(destLabel(row, cols)) !== splice) gone.delete(cableKey(cell(row, cols.cable)));
  }
  if (gone.size) doc.cables = doc.cables?.filter((c) => !gone.has(cableKey(c.name)));
  return true;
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

/** Whether a table is the one of a CAN splice, which is not there without it. */
export const canSpliceOfTable = (doc: HarnessDoc, tableId: string): HNode | undefined =>
  doc.nodes.find((n) => isCanSplice(n) && tableForNode(doc, n.id)?.id === tableId);
