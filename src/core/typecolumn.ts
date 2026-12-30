import { catalogOf } from "./catalog";
import { isBlankCell, isCavityTable, tableColumns } from "./cavity";
import type { HarnessDoc, Table } from "./types";

/** Takes a column out of a table, heading and all. */
function dropColumn(table: Table, col: number): void {
  table.head?.splice(col, 1);
  for (const row of table.rows) row.splice(col, 1);
}

/**
 * Takes the Wire type column out of every table where nobody has written in it.
 *
 * Cavity tables used to be made with one. One with something in it is somebody's
 * data and stays, edited like any other text and still kept in step at the two
 * ends of a wire. Returns the ids of the tables it was taken from.
 */
export function dropEmptyTypeColumns(doc: HarnessDoc): string[] {
  const dropped: string[] = [];
  for (const table of doc.tables) {
    if (table.kind !== "table") continue;
    const { type } = tableColumns(table);
    if (type === undefined || table.rows.some((row) => !isBlankCell(row[type] ?? ""))) continue;
    dropColumn(table, type);
    dropped.push(table.id);
  }
  return dropped;
}

/**
 * Takes the Termination column out of the cavity tables, which used to be made
 * with one, and with it the termination table every drawing started with.
 *
 * `filled` is the default contact an older file may have: a cell holding it was
 * filled in by the program, so it is not somebody's data. A column with another
 * contact picked in it stays, and so does a termination table that a cavity
 * still names an entry of or that has more written in it than names.
 */
export function dropTerminations(doc: HarnessDoc, filled = ""): void {
  const nothing = (value: string): boolean =>
    isBlankCell(value) || (!!filled && value.trim().toLowerCase() === filled.trim().toLowerCase());
  let used = false;
  for (const table of doc.tables) {
    if (!isCavityTable(table)) continue;
    const { termination } = tableColumns(table);
    if (termination === undefined) continue;
    if (table.rows.every((row) => nothing(row[termination] ?? ""))) dropColumn(table, termination);
    else used = true;
  }
  const catalog = catalogOf(doc, "terminations");
  // the last two columns are counts, worked out and not written
  const namesOnly = catalog?.rows.every((row) => row.slice(1, -2).every(isBlankCell));
  if (catalog && !used && namesOnly) doc.tables = doc.tables.filter((table) => table !== catalog);
}
