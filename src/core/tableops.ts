/**
 * What the row and column commands of a table do to the document. They mutate
 * it, so they have to be called from inside a store edit.
 */
import { adoptCables } from "./cables";
import { findTable, isLineSplice, jointsOf, nodeForTable } from "./doc";
import { cell, insertColumn, isBlankCell, isCavityTable, tableColumns } from "./cavity";
import { fixedType, isOnlyRowOfPin, keepsPinColumns, rowsOfType } from "./fixedpins";
import { changeTables } from "./lengthrule";
import { adoptNets } from "./nets";
import { clearRow } from "./rewire";
import type { HarnessDoc, Table } from "./types";

const blankRow = (width: number): string[] => new Array<string>(Math.max(1, width)).fill("");

const widthOf = (table: Table): number =>
  Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length), 1);

/** Puts an empty row before the one at `at`. A connector with fixed pins has all of its rows already. */
export function insertTableRow(doc: HarnessDoc, tableId: string, at: number): void {
  const table = findTable(doc, tableId);
  if (!table || fixedType(table)) return;
  const row = blankRow(table.head?.length ?? table.rows[0]?.length ?? 1);
  table.rows.splice(Math.max(0, Math.min(at, table.rows.length)), 0, row);
}

/** Adds a row at the end, unless the pins are fixed. */
export function addTableRow(doc: HarnessDoc, tableId: string): void {
  const table = findTable(doc, tableId);
  if (!table || fixedType(table)) return;
  const row = blankRow((table.head ?? table.rows[0] ?? []).length);
  // a pin-out numbered 1, 2, 3 goes on with 4: a row with no cavity is no pin
  const { cavity } = tableColumns(table);
  if (isCavityTable(table) && cavity !== undefined) {
    const owner = nodeForTable(doc, table);
    const joints = isLineSplice(owner) ? jointsOf(owner) : [];
    const numbers = table.rows.map((r) => Number((r[cavity] ?? "").trim() || NaN));
    // another row of a splice with one joint is another wire in it
    if (joints.length === 1) row[cavity] = joints[0]!;
    else if (numbers.every(Number.isInteger)) row[cavity] = String(Math.max(0, ...numbers) + 1);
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

/** A table keeps at least one row, and a connector with fixed pins one for each of them. */
export const canDeleteRow = (table: Table, at: number): boolean =>
  table.rows.length > 1 && !isOnlyRowOfPin(table, at);

/**
 * Deletes a row, and takes its wire out at the other end too, or that would go
 * on naming a pin that is not there. A cavity with two wires in it has two rows:
 * only the wire of this one goes.
 */
export function deleteTableRow(doc: HarnessDoc, tableId: string, at: number): void {
  const table = findTable(doc, tableId);
  if (!table?.rows[at] || !canDeleteRow(table, at)) return;
  clearRow(doc, tableId, at);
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

/** Whether a column can go: not the only one, nor one that says which pins a fixed connector has. */
export function canDeleteColumn(table: Table, at: number): boolean {
  if (widthOf(table) <= 1) return false;
  const { cavity } = tableColumns(table);
  if (cavity === at && fixedType(table)) return false;
  const head = (table.head ?? []).filter((_heading, i) => i !== at);
  return keepsPinColumns(table, head, cavity !== undefined && at < cavity ? cavity - 1 : cavity);
}

/** Takes a column out, if it can go. True when wires lost their length by it, as without the one that says where they go. */
export function deleteTableColumn(doc: HarnessDoc, tableId: string, at: number): boolean {
  const table = findTable(doc, tableId);
  if (!table || !canDeleteColumn(table, at)) return false;
  return changeTables(doc, [table], () => {
    table.head?.splice(at, 1);
    for (const row of table.rows) row.splice(at, 1);
  });
}

/**
 * Makes a cavity table that of another connector, or of none. True when that cleared
 * lengths: they were measured from the connector the table had.
 */
export function linkTable(doc: HarnessDoc, tableId: string, nodeId?: string): boolean {
  const table = findTable(doc, tableId);
  if (!table) return false;
  return changeTables(doc, [table], () => {
    if (nodeId === undefined) delete table.node;
    else table.node = nodeId;
  });
}

/** Why a CSV was not imported into a connector whose type fixes its pins. */
export type ImportRefusal =
  /** it has no cavity or destination column */
  | { reason: "columns" }
  /** it names cavities the type does not have; a row that names none is `?` */
  | { reason: "pins"; pins: string[] };

export interface Imported {
  /** why nothing was imported */
  refused?: ImportRefusal;
  /** wires the CSV sends elsewhere, or leaves out, had a length at their other end, which is gone */
  unmeasured?: boolean;
}

/**
 * Replaces the headers and rows of a table with those of a parsed CSV, whose
 * first row is the headers. The wires in it are not written at their other ends,
 * but those it no longer has lose the length written there.
 * A connector with fixed pins keeps them all, those the CSV leaves out as empty
 * rows; a CSV that does not fit it changes nothing, and the reason is returned.
 */
export function importTableRows(doc: HarnessDoc, tableId: string, rows: readonly string[][]): Imported {
  const table = findTable(doc, tableId);
  const [head, ...body] = rows;
  if (!table || !head) return {};
  const type = fixedType(table);
  if (type) {
    const next = { ...table, head: [...head] };
    const { cavity } = tableColumns(next);
    if (cavity === undefined || !isCavityTable(next)) return { refused: { reason: "columns" } };
    const extra = new Set(body.map((row) => cell(row, cavity)).filter((pin) => !type.labels.includes(pin)));
    if (extra.size) return { refused: { reason: "pins", pins: [...extra].map((pin) => pin || "?") } };
    body.splice(0, body.length, ...rowsOfType(type, body, cavity, head.length));
  }
  const unmeasured = changeTables(doc, [table], () => {
    table.head = [...head];
    table.rows = body.length ? body.map((row) => [...row]) : [blankRow(head.length)];
    for (const row of table.rows) while (row.length < head.length) row.push("");
  });
  // importing a pin-out with nets or cables in it is asking for them
  const { net, cable } = tableColumns(table);
  const names = (col: number | undefined): boolean =>
    col !== undefined && table.rows.some((row) => !isBlankCell(row[col] ?? ""));
  if (names(net)) adoptNets(doc);
  if (names(cable)) adoptCables(doc);
  return unmeasured ? { unmeasured } : {};
}
