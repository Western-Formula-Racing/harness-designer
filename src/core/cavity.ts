/* Cavity tables: their columns, destinations, rows and cells. */

import type { HarnessDoc, Table } from "./types";
import { nodeForTable } from "./doc";

/**
 * A cavity table left behind when its connector was turned into a splice: the
 * wires in its rows, and the cells of other tables that name the connector, go
 * nowhere on the drawing until a connector answers to the table again. A table
 * that was never given a connector is not this, and is only a warning.
 */
export function isOrphanTable(doc: HarnessDoc, table: Table): boolean {
  return !!table.spliced && isCavityTable(table) && !nodeForTable(doc, table);
}

export interface TableColumns {
  cavity?: number;
  dest?: number;
  /** column holding only the target cavity, when the destination is split across “Dest” + “PIN” */
  destPin?: number;
  color?: number;
  section?: number;
  func?: number;
  /** the contact this cavity takes, picked from the termination table */
  termination?: number;
  /** the wire's insulation type, e.g. GXL or TXL; only an explicit Wire type heading counts */
  type?: number;
  /** the net the pin is on; only an explicit Net heading counts */
  net?: number;
  /** the cable the wire is part of; only an explicit Cable heading counts */
  cable?: number;
  /** the length the wire is cut to, in millimetres unless it says otherwise; only an explicit Length heading counts */
  length?: number;
}

/**
 * Recognizes columns from their headers, in Italian and in English.
 *
 * “PIN” is ambiguous: many drawings use it as a synonym for the cavity itself,
 * others for the target pin next to a “Dest” column. The rule: if a Cavity
 * column already exists then “PIN” is the destination; if it does not, “PIN”
 * is the cavity (the historical behaviour).
 */
export function tableColumns(t: Table): TableColumns {
  const idx: TableColumns = {};
  const pins: number[] = [];

  (t.head ?? []).forEach((h, i) => {
    const s = String(h).toLowerCase().trim();
    if (idx.cavity === undefined && /(cavit|cavity|via\b|terminal)/.test(s)) idx.cavity = i;
    if (/\bpin\b|^pin/.test(s) && !/(pn|part)/.test(s)) pins.push(i);
    if (idx.dest === undefined && /(verso|dest|to\b|goes to)/.test(s)) idx.dest = i;
    if (idx.color === undefined && /^(colore|color|colour)$/.test(s)) idx.color = i;
    if (idx.section === undefined && /(sezione|section|gauge|awg|mm²|mm2)/.test(s)) idx.section = i;
    if (idx.func === undefined && /(funzione|function|circuito|circuit|signal)/.test(s)) idx.func = i;
    if (idx.termination === undefined && /^(terminazione|termination)$/.test(s)) idx.termination = i;
    if (idx.type === undefined && /^(wire[ -]?type|tipo( di)? filo)$/.test(s)) idx.type = i;
    if (idx.net === undefined && /^(net|rete)$/.test(s)) idx.net = i;
    if (idx.cable === undefined && /^(cable|cavo)$/.test(s)) idx.cable = i;
    if (idx.length === undefined && /^(length|lunghezza)( ?\(mm\))?$/.test(s)) idx.length = i;
  });

  if (idx.cavity === undefined) {
    // no “Cavity” column: the first “PIN” takes its place, and a second one,
    // if present, stays as the destination pin
    idx.cavity = pins[0];
    if (pins.length > 1) idx.destPin = pins[1];
  } else {
    const pin = pins.find((p) => p !== idx.cavity);
    if (pin !== undefined) idx.destPin = pin;
  }
  return idx;
}

/** A row's destination: target connector and cavity. */
export interface Destination {
  connector: string;
  cavity: string;
}

/**
 * Reads a row's destination, accepting both spellings:
 * “Dest” = `C3.3` (historical format) or “Dest” = `C3` with “PIN” = `3`.
 */
export function resolveDest(row: string[] | undefined, cols: TableColumns): Destination | null {
  const dest = cell(row, cols.dest);
  if (isBlankCell(dest)) return null;

  const pin = cell(row, cols.destPin);
  if (!isBlankCell(pin)) {
    // with the PIN column filled in, “Dest” holds only the connector name
    const name = DEST_RE.exec(dest)?.[1] ?? dest;
    return NAME_RE.test(name) ? { connector: name, cavity: pin } : null;
  }

  const m = DEST_RE.exec(dest);
  return m?.[1] && m[2] ? { connector: m[1], cavity: m[2] } : null;
}

/**
 * What a row's destination says. A splice or a ring has no cavity to number, so a
 * bare name is a wire as much as `C3.2` is; an empty cell and a dash are none.
 */
export type RowDest = { kind: "none" } | ({ kind: "cavity" } & Destination) | { kind: "name"; name: string };

export function rowDest(row: string[] | undefined, cols: TableColumns): RowDest {
  const dest = resolveDest(row, cols);
  if (dest) return { kind: "cavity", ...dest };
  const name = cell(row, cols.dest);
  return isBlankCell(name) ? { kind: "none" } : { kind: "name", name };
}

/**
 * Where a row sends its wire, in one spelling whichever way the table writes it:
 * `C3.2`, the text of a destination with no cavity such as `S1`, or nothing.
 */
export function destLabel(row: string[] | undefined, cols: TableColumns): string {
  const dest = rowDest(row, cols);
  if (dest.kind === "cavity") return `${dest.connector}.${dest.cavity}`;
  return dest.kind === "name" ? dest.name : "";
}

/** Writes the destination in whichever format the table itself uses. */
export function writeDest(row: string[], cols: TableColumns, dest: Destination): void {
  if (cols.dest === undefined) return;
  const width = Math.max(cols.dest, cols.destPin ?? 0) + 1;
  while (row.length < width) row.push("");
  if (cols.destPin !== undefined) {
    row[cols.dest] = dest.connector;
    row[cols.destPin] = dest.cavity;
  } else {
    row[cols.dest] = `${dest.connector}.${dest.cavity}`;
  }
}

/**
 * The row of a cavity that a wire to `other` belongs in, `other` being spelled
 * as `destLabel` does.
 *
 * A cavity has one row for each wire crimped into it, so with more than one the
 * row is the one that already goes to `other`, then one with room for a wire,
 * and only then one that has another wire, for the caller to find it taken.
 */
export function rowForWire(ct: CavityTable, cavity: string, other?: string): string[] | undefined {
  const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === cavity);
  return (
    (other ? rows.find((r) => destLabel(r, ct.cols) === other) : undefined) ??
    roomForWire(rows, ct.cols) ??
    rows.find((r) => !isFreeRow(r, ct.cols))
  );
}

/** The row of a cavity that a wire from the cavity `other` belongs in. */
export const rowTowards = (ct: CavityTable, cavity: string, other: Destination): string[] | undefined =>
  rowForWire(ct, cavity, `${other.connector}.${other.cavity}`);

/** A row whose cavity has no wire written in it. */
export const isFreeRow = (row: string[], cols: TableColumns): boolean => isBlankCell(cell(row, cols.dest));

/** A row with nothing at all where its wire goes: a dash there is somebody saying that there is no wire. */
export const isUnwrittenRow = (row: string[], cols: TableColumns): boolean =>
  !cell(row, cols.dest) && !cell(row, cols.destPin);

/**
 * Of the rows of one cavity, the one the next wire goes in. A dash gives way
 * while the cavity has no wire; next to a wire it says there is no second one,
 * and the cavity is full.
 */
export const roomForWire = (rows: readonly string[][], cols: TableColumns): string[] | undefined =>
  rows.find((r) => isUnwrittenRow(r, cols)) ?? (rows.every((r) => isFreeRow(r, cols)) ? rows[0] : undefined);

/**
 * Mutual linking is on unless explicitly disabled, so documents written before
 * this feature existed keep behaving the way they used to.
 */
export const isAutoLinkEnabled = (t: Table): boolean => t.autoLink !== false;

/** Name of the connector that owns a cavity table. */
export function ownerName(doc: HarnessDoc, t: Table): string {
  const n = nodeForTable(doc, t);
  if (n?.name) return n.name;
  const m = /^([A-Za-z0-9_+-]+)/.exec(t.title ?? "");
  return m?.[1] ?? "";
}

export interface CavityTable {
  table: Table;
  cols: TableColumns & { cavity: number; dest: number };
  owner: string;
}

/**
 * The colour a connector declares for one of its own cavities, given the
 * endpoint as the wire list writes it: `C5.2`.
 *
 * The wire list keeps one row per wire and so one colour, taken from whichever
 * table it read first. That is right for a wire, and wrong the moment a joint
 * lies on the way, because then the two tables are describing two wires. This
 * asks each end what it says about its own, which no merge can get wrong.
 */
export function declaredColor(doc: HarnessDoc, endpoint: string, other = ""): string {
  const m = DEST_RE.exec(endpoint.trim());
  if (!m) return "";
  const owner = m[1];
  const cavity = m[2];
  for (const ct of cavityTables(doc)) {
    if (ct.owner !== owner) continue;
    const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === cavity);
    // with two wires in the cavity, the other end says which of them is meant
    const row = rows.find((r) => destLabel(r, ct.cols) === other) ?? rows[0];
    if (row) return cell(row, ct.cols.color);
  }
  return "";
}

/**
 * A cavity table in the sense of the pin-outs: one with a Cavity column and a
 * destination. The notes, the revisions and the wire list are ordinary tables
 * too, and are not what a connector is made of or can be tied to.
 */
export function isCavityTable(t: Table): boolean {
  if (t.kind !== "table") return false;
  const cols = tableColumns(t);
  return cols.cavity !== undefined && cols.dest !== undefined;
}

/** Tables usable by the check and the wire list: they have Cavity, Dest and an owner. */
export function cavityTables(doc: HarnessDoc): CavityTable[] {
  const out: CavityTable[] = [];
  for (const table of doc.tables) {
    if (table.kind !== "table") continue;
    const cols = tableColumns(table);
    const owner = ownerName(doc, table);
    if (cols.cavity === undefined || cols.dest === undefined || !owner) continue;
    // a drawing with no cables may have a column called that for something of its own
    if (!doc.cables) delete cols.cable;
    out.push({ table, cols: { ...cols, cavity: cols.cavity, dest: cols.dest }, owner });
  }
  return out;
}

/** Cross-reference "C13.4" → connector + cavity. */
export const DEST_RE = /^([A-Za-z0-9_+-]+)\.([A-Za-z0-9]+)$/;

/** Connector name accepted in the “Dest” column when the cavity lives in “PIN”. */
const NAME_RE = /^[A-Za-z0-9_+-]+$/;

/** Disconnected markers used in wiring tables. */
export const NOT_CONNECTED_RE = /^(n\.?c\.?|nc|—|-|–|n\/a|\/)$/i;

export const isBlankCell = (value: string): boolean => {
  const text = value.trim();
  return !text || NOT_CONNECTED_RE.test(text);
};

/** Writes a cell, padding a row that is shorter than its table. */
export function setCell(row: string[], col: number, value: string): void {
  while (row.length <= col) row.push("");
  row[col] = value;
}

/** Adds an empty column to a table, before the one at `at`. */
export function insertColumn(table: Table, at: number, heading: string): void {
  const head = table.head ?? (table.head = []);
  while (head.length < at) head.push("");
  head.splice(at, 0, heading);
  for (const row of table.rows) {
    while (row.length < at) row.push("");
    row.splice(at, 0, "");
  }
}

export const cell = (row: string[] | undefined, i: number | undefined): string =>
  i === undefined || !row ? "" : String(row[i] ?? "").trim();
