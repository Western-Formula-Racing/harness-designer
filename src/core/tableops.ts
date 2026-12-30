/**
 * What the row and column commands of a table do to the document. They mutate
 * it, so they have to be called from inside a store edit.
 */
import { adoptCables } from "./cables";
import { findTable } from "./doc";
import { cell, destLabel, insertColumn, isBlankCell, isCavityTable, tableColumns } from "./cavity";
import { adoptNets } from "./nets";
import { clearRow } from "./rewire";
import type { HarnessDoc, Table } from "./types";

const blankRow = (width: number): string[] => new Array<string>(Math.max(1, width)).fill("");

const widthOf = (table: Table): number =>
  Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length), 1);

/** Puts an empty row before the one at `at`. */
export function insertTableRow(doc: HarnessDoc, tableId: string, at: number): void {
  const table = findTable(doc, tableId);
  if (!table) return;
  const row = blankRow(table.head?.length ?? table.rows[0]?.length ?? 1);
  table.rows.splice(Math.max(0, Math.min(at, table.rows.length)), 0, row);
}

/** Adds a row at the end. */
export function addTableRow(doc: HarnessDoc, tableId: string): void {
  const table = findTable(doc, tableId);
  if (!table) return;
  const row = blankRow((table.head ?? table.rows[0] ?? []).length);
  // a pin-out numbered 1, 2, 3 goes on with 4: a row with no cavity is no pin
  const { cavity } = tableColumns(table);
  if (isCavityTable(table) && cavity !== undefined) {
    const numbers = table.rows.map((r) => Number((r[cavity] ?? "").trim() || NaN));
    if (numbers.every(Number.isInteger)) row[cavity] = String(Math.max(0, ...numbers) + 1);
  }
  table.rows.push(row);
}

/** Moves a row by `delta` places, unless that takes it out of the table. */
export function moveTableRow(doc: HarnessDoc, tableId: string, from: number, delta: number): void {
  const table = findTable(doc, tableId);
  const to = from + delta;
  if (!table || to < 0 || to >= table.rows.length) return;
  const [row] = table.rows.splice(from, 1);
  if (row) table.rows.splice(to, 0, row);
}

/** A table keeps at least one row. */
export const canDeleteRow = (table: Table): boolean => table.rows.length > 1;

/**
 * Deletes a row, and takes its wire out at the other end too, or that would go
 * on naming a pin that is not there. A cavity with two wires in it has two rows:
 * only the wire of this one goes.
 */
export function deleteTableRow(doc: HarnessDoc, tableId: string, at: number): void {
  const table = findTable(doc, tableId);
  const row = table?.rows[at];
  if (!table || !row || !canDeleteRow(table)) return;
  const cols = tableColumns(table);
  const wireOf = (r: string[]): string => `${cell(r, cols.cavity)}>${destLabel(r, cols)}`;
  // a row written twice is one wire, which the row that stays still has
  const repeated = table.rows.some((r, i) => i !== at && wireOf(r) === wireOf(row));
  if (!repeated) clearRow(doc, tableId, at);
  table.rows.splice(at, 1);
}

/** Puts an empty column before the one at `at`, with every row brought to the width of the table. */
export function insertTableColumn(doc: HarnessDoc, tableId: string, at: number, heading: string): void {
  const table = findTable(doc, tableId);
  if (!table) return;
  const width = widthOf(table);
  const head = table.head ?? (table.head = []);
  for (const cells of [head, ...table.rows]) while (cells.length < width) cells.push("");
  insertColumn(table, at, heading);
}

/** Takes a column out, unless it is the only one. */
export function deleteTableColumn(doc: HarnessDoc, tableId: string, at: number): void {
  const table = findTable(doc, tableId);
  if (!table || widthOf(table) <= 1) return;
  table.head?.splice(at, 1);
  for (const row of table.rows) row.splice(at, 1);
}

/**
 * Replaces the headers and rows of a table with those of a parsed CSV, whose
 * first row is the headers. The wires in it are not written at their other ends.
 */
export function importTableRows(doc: HarnessDoc, tableId: string, rows: readonly string[][]): void {
  const table = findTable(doc, tableId);
  const [head, ...body] = rows;
  if (!table || !head) return;
  table.head = [...head];
  table.rows = body.length ? body.map((row) => [...row]) : [blankRow(head.length)];
  for (const row of table.rows) while (row.length < head.length) row.push("");
  // importing a pin-out with nets or cables in it is asking for them
  const { net, cable } = tableColumns(table);
  const names = (col: number | undefined): boolean =>
    col !== undefined && table.rows.some((row) => !isBlankCell(row[col] ?? ""));
  if (names(net)) adoptNets(doc);
  if (names(cable)) adoptCables(doc);
}
