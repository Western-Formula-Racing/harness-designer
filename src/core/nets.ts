/**
 * The drawing's nets: names such as "24V" or "CAN_H", each with the colour its
 * wires take and the way its pins are joined. The list belongs to the drawing
 * and starts empty, so no name or colour is built into the program.
 *
 * A pin says which net it is on in the Net column of its cavity table. The rest
 * follows from that: a wire takes the colour of its net, and pins that are
 * joined are on one net. A colour that is not the net's is an override, and is
 * never stored as one: it is simply a cell that says something else.
 */
import {
  cavityTables,
  cell,
  destLabel,
  insertColumn,
  isAutoLinkEnabled,
  isBlankCell,
  setCell,
  tableColumns,
} from "./cavity";
import { wireColorKey } from "./colors";
import { followingDefaults, netLookup } from "./filldefaults";
import { buildNetGraph, netIslands, netKey, pinsOnNet, rowNet } from "./netgraph";
import type { NetGraph, NetPin } from "./netgraph";
import { asNetType, typeFromName } from "./nettypes";
import type { HarnessDoc, ModulePin, Net, NetJoin, NetType } from "./types";

export { netKey, rowNet } from "./netgraph";

export const NET_JOINS: readonly NetJoin[] = ["splice", "separate", "daisy"];

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * The list read from a file: one entry per name, the first one winning. A
 * colour that does not read as one is dropped and the net is kept, and a way of
 * joining that is not known falls back to the splice.
 */
export function normalizeNets(raw: unknown): Net[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Net[] = [];
  for (const value of raw) {
    if (typeof value !== "object" || value === null) continue;
    const src = value as Record<string, unknown>;
    const name = text(src["name"]);
    const key = netKey(name);
    if (isBlankCell(name) || seen.has(key)) continue;
    seen.add(key);
    const color = text(src["color"]);
    const net: Net = {
      name,
      color: wireColorKey(color) ? color : "",
      join: NET_JOINS.find((j) => j === src["join"]) ?? "splice",
    };
    const from = text(src["from"]);
    if (from) net.from = from;
    const order = Array.isArray(src["order"]) ? [...new Set(src["order"].map(text).filter(Boolean))] : [];
    if (order.length) net.order = order;
    const size = text(src["size"]);
    if (size) net.size = size;
    const type = asNetType(src["type"]);
    if (type) net.type = type;
    out.push(net);
  }
  return out.length ? out : undefined;
}

export function findNet(doc: HarnessDoc, name: string): Net | undefined {
  const key = netKey(name);
  return key ? doc.nets?.find((n) => netKey(n.name) === key) : undefined;
}

/** The type of a net: the one it was given, or the one its name says. */
export const netType = (net: Net): NetType | undefined => net.type ?? typeFromName(net.name);

/** The nets whose type neither anybody nor their name has said. */
export const netsWithoutType = (doc: HarnessDoc): Net[] => (doc.nets ?? []).filter((net) => !netType(net));

/** Gives a net a type, or with none leaves it to what its name says. */
export function setNetType(doc: HarnessDoc, name: string, type: NetType | undefined): void {
  const net = findNet(doc, name);
  if (!net) return;
  if (type) net.type = type;
  else delete net.type;
}

/** A colour cell that says something other than the colour of its net. */
export function isOverride(net: Net | undefined, color: string): boolean {
  if (!net?.color || isBlankCell(color.trim())) return false;
  return wireColorKey(color) !== wireColorKey(net.color);
}

/* ---------------- keeping the tables in step ---------------- */

/** Rows of every table that takes part in nets, with the net each is on. */
function* netRows(doc: HarnessDoc): Generator<{ row: string[]; net: number; color: number | undefined }> {
  for (const { table, cols } of cavityTables(doc)) {
    if (cols.net === undefined || !isAutoLinkEnabled(table)) continue;
    for (const row of table.rows) yield { row, net: cols.net, color: cols.color };
  }
}

/**
 * Brings the Net and Colour cells in step with the wires. Runs after every
 * edit, whatever made it: a cell typed, a wire dragged, a table imported.
 *
 * It only ever fills in what is empty. Pins that are joined and name one net
 * between them are all on it; joined pins that name two are a fault, left as
 * they are for the check to report. A name the list does not have is added to
 * it, which is what makes an imported table bring its nets along.
 */
export function syncNets(doc: HarnessDoc): void {
  // a drawing with no nets may still have a column somebody called Net, for
  // reasons of their own: it is theirs until they ask for nets
  if (!doc.nets) return;
  const rows = [...netRows(doc)];
  if (!rows.length) return;

  const { nets } = doc;
  const byKey = new Map(nets.map((n) => [netKey(n.name), n]));
  let named = false;
  for (const { row, net } of rows) {
    const written = rowNet(row, net);
    if (!written) continue;
    named = true;
    const key = netKey(written);
    let entry = byKey.get(key);
    if (!entry) {
      entry = { name: written, color: "", join: "splice" };
      byKey.set(key, entry);
      nets.push(entry);
    }
    row[net] = entry.name;
  }
  if (!named) return;

  const graph = buildNetGraph(doc);
  followingDefaults(doc, () => {
    for (const pins of groupPins(graph).values()) {
      const names = netsOf(pins);
      const only = names.length === 1 ? names[0]! : undefined;
      if (!only) continue;
      for (const pin of pins) fillNet(pin, only);
    }
  });
  fillColors(doc, graph);
}

/** Names written in the Net columns of a drawing that has no nets yet. */
export function unusedNetNames(doc: HarnessDoc): string[] {
  if (doc.nets) return [];
  const names = new Map<string, string>();
  for (const { row, net } of netRows(doc)) {
    const name = rowNet(row, net);
    if (name && !names.has(netKey(name))) names.set(netKey(name), name);
  }
  return [...names.values()];
}

/** Takes the names written in the Net columns as the nets of the drawing. */
export function adoptNets(doc: HarnessDoc): void {
  if (!unusedNetNames(doc).length) return;
  doc.nets = [];
  syncNets(doc);
}

/** Every pin by the group it is joined in. */
export function groupPins(graph: NetGraph): Map<string, NetPin[]> {
  const groups = new Map<string, NetPin[]>();
  for (const pin of graph.pins.values()) {
    const root = graph.rootOf(pin.id);
    const group = groups.get(root);
    if (group) group.push(pin);
    else groups.set(root, [pin]);
  }
  return groups;
}

/** The nets some pins name between them, once each, as first written. */
export function netsOf(pins: readonly NetPin[]): string[] {
  const names = new Map<string, string>();
  for (const pin of pins) {
    for (const row of pin.rows) {
      const name = rowNet(row, pin.ct.cols.net);
      if (name && !names.has(netKey(name))) names.set(netKey(name), name);
    }
  }
  return [...names.values()];
}

function fillNet(pin: NetPin, name: string): void {
  const col = pin.ct.cols.net;
  if (col === undefined) return;
  for (const row of pin.rows) if (!rowNet(row, col)) setCell(row, col, name);
}

/** An empty colour takes what the other end of the wire says, and the net's own when that says nothing. */
function fillColors(doc: HarnessDoc, graph: NetGraph): void {
  const netNamed = netLookup(doc);
  for (const pin of graph.pins.values()) {
    const { net: netCol, color: colorCol } = pin.ct.cols;
    if (netCol === undefined || colorCol === undefined) continue;
    for (const row of pin.rows) {
      if (!isBlankCell(cell(row, colorCol))) continue;
      const net = netNamed(rowNet(row, netCol));
      if (!net) continue;
      const far = farRow(graph, pin, row);
      const other = far ? cell(far.row, far.pin.ct.cols.color) : "";
      const color = isBlankCell(other) ? net.color : other;
      if (color) setCell(row, colorCol, color);
    }
  }
}

/** The row at the other end of a row's wire, when that end is a cavity that points back. */
export function farRow(
  graph: NetGraph,
  pin: NetPin,
  row: string[],
): { pin: NetPin; row: string[] } | undefined {
  const far = graph.pins.get(destLabel(row, pin.ct.cols));
  const back = far?.rows.find((r) => destLabel(r, far.ct.cols) === pin.id);
  return far && back ? { pin: far, row: back } : undefined;
}

/* ---------------- editing nets ---------------- */

export interface AssignResult {
  /** pins that are now on the net */
  pins: number;
  /** other nets the pin is wired to, which are left as they were */
  joinedTo: string[];
}

/**
 * Puts a pin on a net, with everything it is joined to, or takes it off when
 * the name is empty.
 *
 * Joined pins on the net this one was on come along: they are one point, and
 * moving one of them without the rest would only make a fault of it. Pins on
 * some other net are left alone and reported. The wires take the colour of the
 * new net, whatever colour they had before they were on any; only a wire already
 * on a net, in a colour that was not the net's, was given it on purpose and keeps it.
 * Mutates the document, so it must be called from inside a store edit.
 */
export function assignNet(doc: HarnessDoc, tableId: string, rowIndex: number, name: string): AssignResult {
  let result: AssignResult = { pins: 0, joinedTo: [] };
  // the size goes the way of the colour: one that came from the old net gives way to the new one's
  followingDefaults(doc, () => {
    result = putOnNet(doc, tableId, rowIndex, name);
  });
  return result;
}

function putOnNet(doc: HarnessDoc, tableId: string, rowIndex: number, name: string): AssignResult {
  const wanted = isBlankCell(name.trim()) ? "" : name.trim();
  const ct = cavityTables(doc).find((c) => c.table.id === tableId);
  const own = ct?.table.rows[rowIndex];
  if (!ct || !own || ct.cols.net === undefined) return { pins: 0, joinedTo: [] };

  let net = findNet(doc, wanted);
  if (wanted && !net) net = addNet(doc, wanted);
  const old = rowNet(own, ct.cols.net);
  const oldNet = findNet(doc, old);

  const change = (row: string[], cols: { net?: number; color?: number }): void => {
    if (cols.net === undefined) return;
    setCell(row, cols.net, net?.name ?? "");
    if (!net?.color || cols.color === undefined) return;
    if (!isOverride(oldNet, cell(row, cols.color))) setCell(row, cols.color, net.color);
  };

  const graph = buildNetGraph(doc);
  const pin = graph.pins.get(`${ct.owner}.${cell(own, ct.cols.cavity)}`);
  // a row with no cavity, or in an isolated table, is on its own
  if (!pin?.rows.includes(own)) {
    change(own, ct.cols);
    return { pins: 1, joinedTo: [] };
  }

  const root = graph.rootOf(pin.id);
  const joinedTo = new Map<string, string>();
  let pins = 0;
  for (const other of graph.pins.values()) {
    if (graph.rootOf(other.id) !== root) continue;
    let changed = false;
    for (const row of other.rows) {
      const has = rowNet(row, other.ct.cols.net);
      const follows = other === pin || netKey(has) === netKey(old) || (!has && wanted !== "");
      if (follows) {
        change(row, other.ct.cols);
        changed = true;
      } else if (has && netKey(has) !== netKey(wanted)) joinedTo.set(netKey(has), has);
    }
    if (changed) pins++;
  }
  return { pins, joinedTo: [...joinedTo.values()] };
}

/** Adds a net to the list, or gives back the one that already has the name. */
export function addNet(doc: HarnessDoc, name: string, color = ""): Net {
  const known = findNet(doc, name);
  if (known) return known;
  const net: Net = { name: name.trim(), color, join: "splice" };
  doc.nets = [...(doc.nets ?? []), net];
  return net;
}

/** Every pin of every module: they name nets too. */
const modulePins = (doc: HarnessDoc): ModulePin[] =>
  (doc.modules ?? []).flatMap((m) => m.sockets.flatMap((s) => s.pins));

export type RenameProblem = "empty" | "taken";

/** Renames a net and every pin on it. Refused when the name is empty or another net has it. */
export function renameNet(doc: HarnessDoc, name: string, next: string): RenameProblem | null {
  const net = findNet(doc, name);
  const wanted = next.trim();
  if (!net) return null;
  if (isBlankCell(wanted)) return "empty";
  const other = findNet(doc, wanted);
  if (other && other !== net) return "taken";
  const key = netKey(net.name);
  net.name = wanted;
  for (const { row, net: col } of netRows(doc)) if (netKey(rowNet(row, col)) === key) row[col] = wanted;
  for (const pin of modulePins(doc)) if (netKey(pin.net) === key) pin.net = wanted;
  return null;
}

/** Changes the colour of a net and of its wires, leaving those with a colour of their own. */
export function setNetColor(doc: HarnessDoc, name: string, color: string): void {
  const net = findNet(doc, name);
  if (!net) return;
  const wanted = wireColorKey(color) ? color.trim() : "";
  const before = net.color;
  if (wanted) {
    for (const { row, net: col, color: colorCol } of netRows(doc)) {
      if (colorCol === undefined || netKey(rowNet(row, col)) !== netKey(name)) continue;
      const now = cell(row, colorCol);
      if (isBlankCell(now) || (before && !isOverride(net, now))) setCell(row, colorCol, wanted);
    }
  }
  net.color = wanted;
}

/** Takes a net off the list and off its pins. The wires and their colours stay. */
export function deleteNet(doc: HarnessDoc, name: string): void {
  const key = netKey(name);
  for (const { row, net } of netRows(doc)) if (netKey(rowNet(row, net)) === key) row[net] = "";
  for (const pin of modulePins(doc)) if (netKey(pin.net) === key) pin.net = "";
  const left = (doc.nets ?? []).filter((n) => netKey(n.name) !== key);
  if (left.length) doc.nets = left;
  else delete doc.nets;
}

/** Gives every wire of a net the net's colour again. Returns how many cells changed. */
export function resetOverrides(doc: HarnessDoc, name: string): number {
  const net = findNet(doc, name);
  if (!net?.color) return 0;
  let reset = 0;
  for (const { row, net: col, color } of netRows(doc)) {
    if (color === undefined || netKey(rowNet(row, col)) !== netKey(name)) continue;
    if (!isOverride(net, cell(row, color))) continue;
    row[color] = net.color;
    reset++;
  }
  return reset;
}

/**
 * Adds a Net column to every cavity table that does not have one, or only to
 * the given table. It goes right after the cavity: which net a pin is on is the
 * first thing asked about it. Returns the ids of the tables that got it.
 */
export function addNetColumn(doc: HarnessDoc, heading: string, tableId?: string): string[] {
  const added: string[] = [];
  for (const table of doc.tables) {
    if (table.kind !== "table" || !table.head || (tableId && table.id !== tableId)) continue;
    const cols = tableColumns(table);
    if (cols.cavity === undefined || cols.dest === undefined || cols.net !== undefined) continue;
    insertColumn(table, cols.cavity + 1, heading);
    added.push(table.id);
  }
  return added;
}

/* ---------------- what a net looks like now ---------------- */

export interface NetState {
  net: Net;
  pins: NetPin[];
  /** the pins in the groups they are joined in: one when the net is fully wired */
  islands: NetPin[][];
  /** colour cells that differ from the net's */
  overrides: number;
}

/** The connector the separate wires of a net start from: the one chosen, or the one with most pins on it. */
export function sourceConnector(net: Net, pins: readonly NetPin[]): string {
  const chosen = pins.find((p) => p.id === net.from);
  if (chosen) return chosen.connector;
  const count = new Map<string, number>();
  for (const pin of pins) count.set(pin.connector, (count.get(pin.connector) ?? 0) + 1);
  return [...count].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["", 0] as [
    string,
    number,
  ])[0];
}

/** Whether a connector's pins on a net are one point behind it, going by how the net is wired. */
export function joinedInside(net: Net, pins: readonly NetPin[]): (connector: string) => boolean {
  if (net.join === "daisy") return () => true;
  if (net.join === "splice") return () => false;
  const source = sourceConnector(net, pins);
  return (connector) => connector === source;
}

export function netState(doc: HarnessDoc, name: string, graph = buildNetGraph(doc)): NetState | undefined {
  const net = findNet(doc, name);
  if (!net) return undefined;
  const pins = pinsOnNet(graph, name);
  let overrides = 0;
  for (const pin of pins) {
    for (const row of pin.rows) if (isOverride(net, cell(row, pin.ct.cols.color))) overrides++;
  }
  return { net, pins, islands: netIslands(graph, pins, joinedInside(net, pins)), overrides };
}

/** The nets named by a pin and everything it is joined to: more than one is a short. */
export function netsAt(doc: HarnessDoc, pinId: string): string[] {
  if (!doc.nets?.length) return [];
  const graph = buildNetGraph(doc);
  const root = graph.rootOf(pinId);
  return netsOf([...graph.pins.values()].filter((p) => graph.rootOf(p.id) === root));
}

/** Rows of each table whose colour is not the one of their net. */
export function overrideRows(doc: HarnessDoc): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  if (!doc.nets) return out;
  for (const { table, cols } of cavityTables(doc)) {
    if (cols.net === undefined || !isAutoLinkEnabled(table)) continue;
    table.rows.forEach((row, index) => {
      if (!isOverride(findNet(doc, rowNet(row, cols.net)), cell(row, cols.color))) return;
      const rows = out.get(table.id) ?? new Set<number>();
      rows.add(index);
      out.set(table.id, rows);
    });
  }
  return out;
}

/**
 * Whether a net is wired some other way than it is set to be, which is what is
 * left when the setting is changed after the wires were made: they do not move
 * until the net is wired again.
 */
export function wiredOtherwise(graph: NetGraph, { net, pins, islands }: NetState): boolean {
  if (pins.length < 3 || islands.length > 1) return false;
  // a line with splices put into it is wired the way it was cut, whatever the net is set to
  if (pins.some((p) => graph.lineSplices.has(p.connector))) return false;
  const on = new Set(pins.map((p) => p.id));
  const wires = graph.wires.filter((w) => on.has(w.a));
  if (!wires.length) return false;
  const direct = wires.filter((w) => on.has(w.b)).length;
  // rings are ends of a net however it is joined, so only wires between pins tell
  return net.join === "splice" ? direct === wires.length && direct > 1 : direct === 0;
}

/** Rows that name a net and no cavity: nothing can be wired to them, and no list of pins has them. */
export function rowsWithoutCavity(doc: HarnessDoc): { tableId: string; owner: string; net: string }[] {
  if (!doc.nets) return [];
  const out: { tableId: string; owner: string; net: string }[] = [];
  for (const { table, cols, owner } of cavityTables(doc)) {
    if (!isAutoLinkEnabled(table)) continue;
    for (const row of table.rows) {
      const net = rowNet(row, cols.net);
      if (net && !cell(row, cols.cavity)) out.push({ tableId: table.id, owner, net });
    }
  }
  return out;
}

const alphabet = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The nets as they are listed: by name, with `APPS 2` ahead of `APPS 10`. The file keeps them as they were added. */
export const netsByName = (doc: HarnessDoc): Net[] =>
  [...(doc.nets ?? [])].sort((a, b) => alphabet.compare(a.name, b.name));
