/**
 * Cables: wires that are bought and cut as one piece, such as a twisted pair
 * with its shield.
 *
 * A wire says which cable it is in from the Cable column at its two ends, the
 * way a pin says its net. What the drawing keeps besides is what the cable is:
 * how many cores, whether they are twisted, and where the shield is grounded.
 *
 * A cable runs between two places and is cut once. On a bus that goes from
 * device to device, every leg is therefore a cable of its own.
 */
import { sameMm } from "./length";
import {
  cavityTables,
  cell,
  destLabel,
  insertColumn,
  isAutoLinkEnabled,
  isBlankCell,
  setCell,
  tableColumns,
  type CavityTable,
} from "./cavity";
import { buildNetGraph } from "./netgraph";
import { farRow } from "./nets";
import { endpointConnector, routeWires } from "./routing";
import type { RoutedWire } from "./routing";
import type { Cable, CableGround, HarnessDoc } from "./types";
import { wireKey } from "./wirekey";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const cableKey = (name: string): string => name.trim().toLowerCase();

/** The ready-made kinds. Anything else is one of these with another number of cores. */
export const CABLE_KINDS = {
  twisted: { twisted: true, shielded: false, cores: 2 },
  twistedShielded: { twisted: true, shielded: true, cores: 2 },
  shielded: { twisted: false, shielded: true, cores: 0 },
  multi: { twisted: false, shielded: false, cores: 0 },
} as const;
export type CableKind = keyof typeof CABLE_KINDS;

export const cableKind = (cable: Pick<Cable, "twisted" | "shielded">): CableKind =>
  cable.twisted ? (cable.shielded ? "twistedShielded" : "twisted") : cable.shielded ? "shielded" : "multi";

/** The list read from a file: one entry per name, with only what makes sense in it. */
export function normalizeCables(raw: unknown): Cable[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Cable[] = [];
  for (const value of raw) {
    if (typeof value !== "object" || value === null) continue;
    const src = value as Record<string, unknown>;
    const name = text(src["name"]);
    if (isBlankCell(name) || seen.has(cableKey(name))) continue;
    seen.add(cableKey(name));
    const cores = src["cores"];
    const cable: Cable = {
      name,
      twisted: src["twisted"] === true,
      shielded: src["shielded"] === true,
      cores: typeof cores === "number" && Number.isInteger(cores) && cores > 0 ? cores : 0,
    };
    const grounds: CableGround[] = [];
    for (const g of Array.isArray(src["grounds"]) ? src["grounds"] : []) {
      if (typeof g !== "object" || g === null) continue;
      const { end, to } = g as Record<string, unknown>;
      if (text(end) && !grounds.some((x) => x.end === text(end)))
        grounds.push({ end: text(end), to: text(to) });
    }
    if (grounds.length) cable.grounds = grounds;
    out.push(cable);
  }
  return out.length ? out : undefined;
}

export function findCable(doc: HarnessDoc, name: string): Cable | undefined {
  const key = cableKey(name);
  return key ? doc.cables?.find((c) => cableKey(c.name) === key) : undefined;
}

export function addCable(doc: HarnessDoc, name: string, kind: CableKind = "twisted"): Cable {
  const known = findCable(doc, name);
  if (known) return known;
  const cable: Cable = { name: name.trim(), ...CABLE_KINDS[kind] };
  doc.cables = [...(doc.cables ?? []), cable];
  return cable;
}

/* ---------------- the Cable column ---------------- */

function* cableRows(doc: HarnessDoc): Generator<{ ct: CavityTable; row: string[]; col: number }> {
  for (const ct of cavityTables(doc)) {
    const col = tableColumns(ct.table).cable;
    if (col === undefined || !isAutoLinkEnabled(ct.table)) continue;
    for (const row of ct.table.rows) yield { ct, row, col };
  }
}

/**
 * Brings the two ends of every wire in step about the cable it is in, filling
 * only what is empty. A name the list does not have is added to it as a cable
 * nothing is known about yet. A drawing with no list at all has not asked for
 * cables, and a column of its own called that is left as it is.
 */
export function syncCables(doc: HarnessDoc): void {
  if (!doc.cables) return;
  const rows = [...cableRows(doc)];
  let named = false;
  for (const { row, col } of rows) {
    const written = cell(row, col);
    if (isBlankCell(written)) continue;
    named = true;
    let cable = findCable(doc, written);
    if (!cable) {
      cable = { name: written, twisted: false, shielded: false, cores: 0 };
      doc.cables = [...(doc.cables ?? []), cable];
    }
    row[col] = cable.name;
  }
  if (!named) return;
  const graph = buildNetGraph(doc);
  for (const pin of graph.pins.values()) {
    if (pin.ct.cols.cable === undefined) continue;
    for (const row of pin.rows) {
      const name = cell(row, pin.ct.cols.cable);
      if (isBlankCell(name)) continue;
      const far = farRow(graph, pin, row);
      const col = far?.pin.ct.cols.cable;
      if (far && col !== undefined && isBlankCell(cell(far.row, col))) setCell(far.row, col, name);
    }
  }
}

/** Names written in the Cable columns of a drawing that has no cables yet. */
export function unusedCableNames(doc: HarnessDoc): string[] {
  if (doc.cables) return [];
  const names = new Map<string, string>();
  for (const { row, col } of cableRows(doc)) {
    const name = cell(row, col);
    if (!isBlankCell(name) && !names.has(cableKey(name))) names.set(cableKey(name), name);
  }
  return [...names.values()];
}

/** Takes the names written in the Cable columns as the cables of the drawing. */
export function adoptCables(doc: HarnessDoc): void {
  if (!unusedCableNames(doc).length) return;
  doc.cables = [];
  syncCables(doc);
}

/** Adds the Cable column to every cavity table that lacks one, right after the destination. */
export function addCableColumn(doc: HarnessDoc, heading: string): string[] {
  const added: string[] = [];
  for (const table of doc.tables) {
    if (table.kind !== "table" || !table.head) continue;
    const cols = tableColumns(table);
    if (cols.cavity === undefined || cols.dest === undefined || cols.cable !== undefined) continue;
    insertColumn(table, Math.max(cols.dest, cols.destPin ?? 0) + 1, heading);
    added.push(table.id);
  }
  return added;
}

/**
 * Puts a wire in a cable, or takes it out when the name is empty. The wire is
 * given by its two endpoints as the tables write them. Returns how many cells
 * were written: none means neither end has a Cable column to write in.
 */
export function setWireCable(
  doc: HarnessDoc,
  ends: readonly [string, string],
  name: string,
  kind: CableKind = "multi",
): number {
  // an empty list is enough for the Cable columns to count as such
  doc.cables ??= [];
  const graph = buildNetGraph(doc);
  const cells: { row: string[]; col: number }[] = [];
  for (const [mine, other] of [ends, [ends[1], ends[0]]] as const) {
    const pin = graph.pins.get(mine);
    const col = pin?.ct.cols.cable;
    const row = pin?.rows.find((r) => destLabel(r, pin.ct.cols) === other);
    if (row && col !== undefined) cells.push({ row, col });
  }
  // a cable is only put on the list once there is a wire to put in it
  const cable = isBlankCell(name.trim()) || !cells.length ? undefined : addCable(doc, name, kind);
  for (const { row, col } of cells) setCell(row, col, cable?.name ?? "");
  if (!doc.cables.length) delete doc.cables;
  return cells.length;
}

export type CableNameProblem = "empty" | "taken";

export function renameCable(doc: HarnessDoc, name: string, next: string): CableNameProblem | null {
  const cable = findCable(doc, name);
  if (!cable) return null;
  if (isBlankCell(next.trim())) return "empty";
  const other = findCable(doc, next);
  if (other && other !== cable) return "taken";
  const key = cableKey(cable.name);
  cable.name = next.trim();
  for (const { row, col } of cableRows(doc)) if (cableKey(cell(row, col)) === key) row[col] = cable.name;
  return null;
}

/** Takes a cable off the list. Its wires stay, as loose wires. */
export function deleteCable(doc: HarnessDoc, name: string): void {
  const key = cableKey(name);
  for (const { row, col } of cableRows(doc)) if (cableKey(cell(row, col)) === key) row[col] = "";
  const left = (doc.cables ?? []).filter((c) => cableKey(c.name) !== key);
  if (left.length) doc.cables = left;
  else delete doc.cables;
}

/** Grounds the shield at one end, to a pin, a splice or whatever is written; `null` leaves that end open. */
export function setGround(doc: HarnessDoc, name: string, end: string, to: string | null): void {
  const cable = findCable(doc, name);
  if (!cable) return;
  const others = (cable.grounds ?? []).filter((g) => g.end !== end);
  if (to !== null) others.push({ end, to: to.trim() });
  if (others.length) cable.grounds = others;
  else delete cable.grounds;
}

/* ---------------- what a cable is made of now ---------------- */

export interface CableState {
  cable: Cable;
  wires: RoutedWire[];
  /**
   * The two places the cable runs between, or null when its wires do not all
   * run between the same two, which is no cable that can be made.
   */
  ends: readonly [string, string] | null;
  /** cut length, when its wires agree on a known one */
  lengthMm: number | null;
}

/** Every cable of the drawing with the wires in it, the ones with none included. */
export function cableStates(doc: HarnessDoc, routes?: readonly RoutedWire[]): CableState[] {
  if (!doc.cables?.length) return [];
  const byCable = new Map<string, RoutedWire[]>();
  for (const route of routes ?? routeWires(doc)) {
    if (!route.wire.cable) continue;
    const key = cableKey(route.wire.cable);
    const together = byCable.get(key);
    if (together) together.push(route);
    else byCable.set(key, [route]);
  }
  return doc.cables.map((cable) => {
    const wires = byCable.get(cableKey(cable.name)) ?? [];
    const first = wires[0];
    const pairOf = (r: RoutedWire): [string, string] => [
      endpointConnector(r.wire.from),
      endpointConnector(r.wire.to),
    ];
    const ends = first ? pairOf(first) : null;
    const key = ends && wireKey(...ends);
    const same = key !== null && wires.every((r) => wireKey(...pairOf(r)) === key);
    // it is cut as one piece, so a length typed for one of its wires is that of them all
    const typed = wires.filter((r) => r.wire.typedMm !== undefined);
    const measured = typed.length ? typed : wires;
    const lengths = measured.flatMap((r) => r.lengthMm ?? []);
    const agree = lengths.length === measured.length && sameMm(...lengths);
    return {
      cable,
      wires,
      ends: same ? ends : null,
      lengthMm: same && agree ? (lengths[0] ?? null) : null,
    };
  });
}

export interface CutLength {
  /** null if unknown */
  mm: number | null;
  /** somebody typed it, for the wire or for another one of its cable */
  typed: boolean;
}

/**
 * What every wire is cut to, by its `index`. The wires of a cable that can be
 * made are cut with it, whichever of them its length was typed for. In one that
 * cannot, as in no cable at all, each wire has a length of its own.
 */
export function cutLengths(
  doc: HarnessDoc,
  routes: readonly RoutedWire[],
  cables: readonly CableState[] = cableStates(doc, routes),
): Map<number, CutLength> {
  const typed = ({ wire }: RoutedWire): boolean => typeof wire.typedMm === "number";
  const out = new Map(routes.map((r) => [r.wire.index, { mm: r.lengthMm, typed: typed(r) }]));
  for (const { wires, ends, lengthMm } of cables) {
    if (!ends) continue;
    const cut = { mm: lengthMm, typed: wires.some(typed) };
    for (const { wire } of wires) out.set(wire.index, cut);
  }
  return out;
}

/** Wires whose two ends name different cables. */
export function cableMismatches(doc: HarnessDoc): { from: string; to: string; a: string; b: string }[] {
  if (!doc.cables?.length) return [];
  const graph = buildNetGraph(doc);
  const out: { from: string; to: string; a: string; b: string }[] = [];
  for (const pin of graph.pins.values()) {
    for (const row of pin.rows) {
      const far = farRow(graph, pin, row);
      if (!far || far.pin.id < pin.id) continue;
      const a = cell(row, pin.ct.cols.cable);
      const b = cell(far.row, far.pin.ct.cols.cable);
      if (isBlankCell(a) || isBlankCell(b) || cableKey(a) === cableKey(b)) continue;
      out.push({ from: pin.id, to: far.pin.id, a, b });
    }
  }
  return out;
}
