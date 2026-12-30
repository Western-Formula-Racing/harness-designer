/**
 * Wire lengths written by hand, in the Length column of the pin tables.
 *
 * A wire has one length, so writing it at one end writes it at the other, the
 * way its cable is. A drawing that comes with different lengths at the two ends
 * keeps both, for the check to report: nobody but the person who measured it
 * knows which is right. Where nothing is written the branches still say how long
 * a wire is, when they are measured.
 */
import {
  cavityTables,
  cell,
  destLabel,
  insertColumn,
  isAutoLinkEnabled,
  isBlankCell,
  isCavityTable,
  setCell,
  tableColumns,
  type CavityTable,
} from "./cavity";
import { isSpliceNode } from "./doc";
import { parseLengthMm } from "./length";
import { endpointConnector, type RoutedWire } from "./routing";
import type { HarnessDoc, Table } from "./types";
import { wireKey } from "./wirekey";

/** One end of a wire, where its length can be written. */
interface WireEnd {
  ct: CavityTable;
  row: string[];
  /** the pin, and where its wire goes, as the tables write them */
  from: string;
  to: string;
  /** the Length cell, empty when the table has no such column */
  text: string;
}

/** The ends of every wire, by wire. A wire to a splice or a ring has the one. */
function wireEnds(doc: HarnessDoc): Map<string, WireEnd[]> {
  const out = new Map<string, WireEnd[]>();
  for (const ct of cavityTables(doc)) {
    for (const row of ct.table.rows) {
      const [cavity, to] = [cell(row, ct.cols.cavity), destLabel(row, ct.cols)];
      if (!cavity || !to) continue;
      const from = `${ct.owner}.${cavity}`;
      const key = wireKey(from, to);
      const end = { ct, row, from, to, text: cell(row, ct.cols.length) };
      const ends = out.get(key);
      if (ends) ends.push(end);
      else out.set(key, [end]);
    }
  }
  return out;
}

const hasColumn = (table: Table): boolean => isCavityTable(table) && tableColumns(table).length !== undefined;

/** Whether the drawing has anywhere to write a length. */
export const usesLengths = (doc: HarnessDoc): boolean => doc.tables.some(hasColumn);

/** Whether some pin table still lacks the Length column. */
export const lacksLengthColumn = (doc: HarnessDoc): boolean =>
  doc.tables.some((table) => isCavityTable(table) && !hasColumn(table));

/** Adds the Length column to every pin table that lacks one, after where the wire goes. Returns the tables. */
export function addLengthColumn(doc: HarnessDoc, heading: string): string[] {
  const added: string[] = [];
  for (const table of doc.tables) {
    if (!table.head || !isCavityTable(table) || hasColumn(table)) continue;
    const { dest, destPin } = tableColumns(table);
    insertColumn(table, Math.max(dest!, destPin ?? 0) + 1, heading);
    added.push(table.id);
  }
  return added;
}

/** Copies a length to the other end of its wire when that end says nothing. */
export function syncLengths(doc: HarnessDoc): void {
  if (!usesLengths(doc)) return;
  for (const ends of wireEnds(doc).values()) {
    const tracked = ends.filter((end) => isAutoLinkEnabled(end.ct.table));
    const text = tracked.find((end) => !isBlankCell(end.text))?.text;
    if (text === undefined) continue;
    for (const { ct, row, text: own } of tracked)
      if (ct.cols.length !== undefined && isBlankCell(own)) setCell(row, ct.cols.length, text);
  }
}

/**
 * Writes what a wire is cut to at both its ends, or takes it away with an empty
 * text. Returns how many cells were written: none means that neither end has a
 * Length column, or that there is no such wire.
 */
export function setWireLength(doc: HarnessDoc, wire: readonly [string, string], text: string): number {
  return setWireLengths(doc, [wire], text);
}

/** The same for several wires at once. */
export function setWireLengths(
  doc: HarnessDoc,
  wires: readonly (readonly [string, string])[],
  text: string,
): number {
  const all = wireEnds(doc);
  let written = 0;
  for (const wire of wires) {
    for (const { ct, row } of all.get(wireKey(...wire)) ?? []) {
      if (ct.cols.length === undefined) continue;
      setCell(row, ct.cols.length, text.trim());
      written++;
    }
  }
  return written;
}

/** After a length was typed in a row: the other end of the wire says the same, or nothing if it was emptied. */
export function followLength(doc: HarnessDoc, table: Table, row: string[]): void {
  if (!isAutoLinkEnabled(table)) return;
  for (const ends of wireEnds(doc).values()) {
    const own = ends.find((end) => end.row === row);
    if (!own) continue;
    for (const { ct, row: other } of ends)
      if (ct.cols.length !== undefined && isAutoLinkEnabled(ct.table))
        setCell(other, ct.cols.length, own.text);
    return;
  }
}

export interface LengthProblem {
  from: string;
  to: string;
  /** what each end says; `b` is absent when it is one text that is not a length */
  a: string;
  b?: string;
}

/** Wires whose two ends write different lengths, and lengths that cannot be read as one. */
export function lengthProblems(doc: HarnessDoc): LengthProblem[] {
  if (!usesLengths(doc)) return [];
  const out: LengthProblem[] = [];
  for (const ends of wireEnds(doc).values()) {
    const written = ends.filter((end) => !isBlankCell(end.text));
    const unread = written.find((end) => parseLengthMm(end.text) === null);
    if (unread) {
      out.push({ from: unread.from, to: unread.to, a: unread.text });
      continue;
    }
    const [first, ...others] = written;
    const other = others.find((end) => parseLengthMm(end.text) !== parseLengthMm(first!.text));
    if (first && other) out.push({ from: first.from, to: first.to, a: first.text, b: other.text });
  }
  return out;
}

/* ---------------- wires that run together ---------------- */

/** The wires between the same two places, which as a rule are cut to one length. */
export interface LengthRun {
  ends: readonly [string, string];
  wires: RoutedWire[];
  /** the length of them all, or null when some have none or they are not the same */
  lengthMm: number | null;
  /** some of them have different lengths */
  mixed: boolean;
  /** how many have no length */
  missing: number;
}

/** Every run of the drawing, in the order the tables come in. */
export function lengthRuns(routes: readonly RoutedWire[]): LengthRun[] {
  const runs = new Map<string, LengthRun>();
  for (const route of routes) {
    const ends = [endpointConnector(route.wire.from), endpointConnector(route.wire.to)] as const;
    const key = wireKey(...ends);
    const run = runs.get(key) ?? { ends, wires: [], lengthMm: null, mixed: false, missing: 0 };
    runs.set(key, run);
    run.wires.push(route);
  }
  for (const run of runs.values()) {
    const known = new Set(run.wires.map((w) => w.lengthMm).filter((mm) => mm !== null));
    run.missing = run.wires.filter((w) => w.lengthMm === null).length;
    run.mixed = known.size > 1 || run.wires.some((w) => w.wire.lengthClash);
    if (known.size === 1 && !run.missing) run.lengthMm = [...known][0]!;
  }
  return [...runs.values()];
}

/* ---------------- lengths kept in the notes ---------------- */

const NOTES_HEAD = /^notes?$/i;

export const notesColumn = (table: Table): number =>
  (table.head ?? []).findIndex((heading) => NOTES_HEAD.test(heading.trim()));

/** A note that is a length, with or without a remark after it: `450`, `450 mm`, `1200 (ORG 1400)`, `782, pin TBC`. */
const NOTE_RE = /^(\d+(?:[.,]\d+)?)(?: ?mm)?(?:\s*[,;]\s*(.*)|\s*(\(.*))?$/i;

interface NoteLength {
  table: Table;
  row: string[];
  notes: number;
  length: string;
  rest: string;
}

/**
 * The notes that are the length of a wire. One on a wire to a splice is left
 * out: there the note is as a rule that of the whole run to the connector
 * beyond, and the piece up to the splice is shorter.
 */
function noteLengths(doc: HarnessDoc): NoteLength[] {
  const splices = new Set(doc.nodes.filter(isSpliceNode).map((n) => n.name.trim()));
  const out: NoteLength[] = [];
  for (const { table, cols } of cavityTables(doc)) {
    const notes = notesColumn(table);
    if (notes < 0) continue;
    for (const row of table.rows) {
      const m = NOTE_RE.exec(cell(row, notes));
      const to = destLabel(row, cols);
      if (!m || !to || splices.has(endpointConnector(to)) || !isBlankCell(cell(row, cols.length))) continue;
      out.push({ table, row, notes, length: m[1]!, rest: m[2] ?? m[3] ?? "" });
    }
  }
  return out;
}

export const countNoteLengths = (doc: HarnessDoc): number => noteLengths(doc).length;

/** Moves the lengths written in the notes to the Length column. Returns how many were moved. */
export function takeNoteLengths(doc: HarnessDoc): number {
  let moved = 0;
  for (const { table, row, notes, length, rest } of noteLengths(doc)) {
    const col = tableColumns(table).length;
    if (col === undefined) continue;
    setCell(row, col, length);
    setCell(row, notes, rest);
    moved++;
  }
  return moved;
}
