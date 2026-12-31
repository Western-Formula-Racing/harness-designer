/**
 * The length a wire is cut to, as somebody has typed it in the Length column.
 *
 * It is the length of that one wire, end to end. To a splice it is the piece as
 * far as the splice, since that is what is cut. A bare number is millimetres.
 */
import {
  cavityTables,
  cell,
  destLabel,
  insertColumn,
  isBlankCell,
  isCavityTable,
  setCell,
  tableColumns,
  type TableColumns,
} from "./cavity";
import { isSpliceNode } from "./doc";
import { parseLengthMm, SAME_MM } from "./length";
import { endpointConnector } from "./routing";
import type { HarnessDoc, Table } from "./types";
import { wireKey } from "./wirekey";

/** Whether two cells give one length: `1.2 m` is `1200`. Text that is no length is compared as it is. */
export function sameLength(a: string, b: string): boolean {
  const [x, y] = [parseLengthMm(a), parseLengthMm(b)];
  return x !== null && y !== null
    ? Math.abs(x - y) <= SAME_MM
    : a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Forgets the length in a row whose wire is no longer the one that was measured. True when there was one. */
export function dropLength(ct: { cols: TableColumns }, row: string[]): boolean {
  const { length } = ct.cols;
  if (length === undefined || !cell(row, length)) return false;
  setCell(row, length, "");
  return true;
}

/**
 * Adds a Length column to every cavity table that does not have one, before
 * where the wire goes. Returns the ids of the tables that got it.
 */
export function addLengthColumn(doc: HarnessDoc, heading: (table: Table) => string): string[] {
  const added: string[] = [];
  for (const table of doc.tables) {
    if (!isCavityTable(table)) continue;
    const cols = tableColumns(table);
    if (cols.length !== undefined) continue;
    insertColumn(table, cols.section === undefined ? cols.dest! : cols.section + 1, heading(table));
    added.push(table.id);
  }
  return added;
}

const NOTES_HEAD = /^notes?$/i;
const ITALIAN_HEAD = /^(cavità|rete|colore|sezione|verso)$/i;

/** In the language of the table it is for: a file is opened the same way whoever opens it. */
const headingFor = (table: Table): string =>
  table.head?.some((h) => ITALIAN_HEAD.test(h.trim())) ? "Lunghezza (mm)" : "Length (mm)";

export interface MovedLengths {
  /** wires that got their length from Notes */
  moved: number;
  /** wires to a splice, whose note is left alone */
  spliced: number;
  /** wires whose two ends had different numbers in Notes, left alone too */
  differ: number;
}

/**
 * Takes the lengths out of Notes, where they were kept before there was a
 * column for them. Only a table with no Length column is looked at, so it is
 * done once, and a number written in Notes afterwards stays there.
 *
 * The note of a wire to a splice was the length of the whole run, up to the
 * connector past the splice. As the length of the piece it would have it cut too
 * long, so it stays in Notes for somebody to look at. Returns null when there
 * was nothing to move.
 */
export function moveNotesToLength(doc: HarnessDoc): MovedLengths | null {
  const splices = new Set(doc.nodes.filter(isSpliceNode).map((n) => n.name.trim()));
  interface Note {
    row: string[];
    col: number;
    table: Table;
    text: string;
  }
  const wires = new Map<string, Note[]>();
  const out: MovedLengths = { moved: 0, spliced: 0, differ: 0 };
  for (const { table, cols, owner } of cavityTables(doc)) {
    const col = (table.head ?? []).findIndex((h) => NOTES_HEAD.test(h.trim()));
    if (cols.length !== undefined || col < 0) continue;
    for (const row of table.rows) {
      const text = cell(row, col);
      const dest = destLabel(row, cols);
      if (!dest || parseLengthMm(text) === null) continue;
      if (splices.has(endpointConnector(dest)) || splices.has(owner)) {
        out.spliced++;
        continue;
      }
      const key = wireKey(`${owner}.${cell(row, cols.cavity)}`, dest);
      wires.set(key, [...(wires.get(key) ?? []), { row, col, table, text }]);
    }
  }
  const agreed = [...wires.values()].filter((notes) =>
    notes.every((note) => sameLength(note.text, notes[0]!.text)),
  );
  if (!agreed.length) return null;
  out.moved = agreed.length;
  out.differ = wires.size - agreed.length;

  // the notes are emptied before the columns move to make room
  for (const note of agreed.flat()) note.row[note.col] = "";
  addLengthColumn(doc, headingFor);
  const lengthOf = new Map(agreed.flatMap((notes) => notes.map((n) => [n.row, n.text] as const)));
  const byKey = new Map([...wires].filter(([, n]) => agreed.includes(n)).map(([k, n]) => [k, n[0]!.text]));
  for (const { table, cols, owner } of cavityTables(doc)) {
    if (cols.length === undefined) continue;
    for (const row of table.rows) {
      // the other end of the wire is given it as well, as when it is typed
      const text =
        lengthOf.get(row) ?? byKey.get(wireKey(`${owner}.${cell(row, cols.cavity)}`, destLabel(row, cols)));
      if (text && isBlankCell(cell(row, cols.length))) setCell(row, cols.length, text);
    }
  }
  return out;
}
