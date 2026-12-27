import { isBlankCell, tableColumns } from "./doc";
import type { HarnessDoc } from "./types";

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
    table.head?.splice(type, 1);
    for (const row of table.rows) row.splice(type, 1);
    dropped.push(table.id);
  }
  return dropped;
}
