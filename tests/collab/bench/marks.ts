/**
 * Telling rows apart without asking the program under test.
 *
 * A bench drawing may have one column more in every table, holding a mark that no
 * other row has. The program sees ordinary text. The bench keeps it with the row
 * array it was written in, whatever an operation does to the cells, so a row can be
 * followed from one drawing to the next however far it moved.
 */
import { normalizeConnectors, normalizeMates } from "@/core/normalize";
import { syncDerived } from "@/core/settle";
import type { HarnessDoc, Table } from "@/core/types";
import type { Mutate } from "./driver";

export const MARK = "Mark";

export const markColumn = (table: Table): number =>
  table.kind === "table" ? (table.head ?? []).indexOf(MARK) : -1;

export const isMarked = (doc: HarnessDoc): boolean => doc.tables.some((table) => markColumn(table) >= 0);

/** Gives every row a mark: the one it has, or a new one. */
export function markRows(doc: HarnessDoc, mint: () => string, was?: ReadonlyMap<string[], string>): void {
  const held = new Set(was?.values() ?? []);
  for (const table of doc.tables) {
    if (table.kind !== "table") continue;
    let col = markColumn(table);
    if (col < 0) {
      if (!table.head) continue;
      col = Math.max(table.head.length, ...table.rows.map((row) => row.length));
      while (table.head.length < col) table.head.push("");
      table.head.push(MARK);
    }
    for (const row of table.rows) {
      while (row.length <= col) row.push("");
    }
  }
  const taken = new Set<string>();
  // the rows that were there first: a copy of one does not get to keep its mark
  const rows = doc.tables.flatMap((table) => {
    const col = markColumn(table);
    return col < 0 ? [] : table.rows.map((row) => ({ row, col, mine: was?.get(row) }));
  });
  for (const { row, col, mine } of rows) {
    if (!mine) continue;
    row[col] = mine;
    taken.add(mine);
  }
  for (const { row, col, mine } of rows) {
    if (mine) continue;
    const said = row[col] ?? "";
    // an imported table has new arrays and the marks its text had
    if (!said || taken.has(said) || (was && !held.has(said))) row[col] = mint();
    taken.add(row[col]!);
  }
}

/** The change, with the marks put back after it. */
export function keepingMarks(mutate: Mutate, mint: () => string): Mutate {
  return (doc) => {
    if (!isMarked(doc)) {
      mutate(doc);
      return;
    }
    const was = new Map<string[], string>();
    for (const table of doc.tables) {
      const col = markColumn(table);
      if (col >= 0) for (const row of table.rows) was.set(row, row[col] ?? "");
    }
    mutate(doc);
    markRows(doc, mint, was);
  };
}

/** What `store.edit` does to a document of a project: all that follows is worked out, until nothing more does. */
export function asStore(doc: HarnessDoc, mutate: Mutate = () => undefined): HarnessDoc {
  mutate(doc);
  let before = "";
  for (let pass = 0; pass < 3 && before !== (before = JSON.stringify(doc)); pass++) {
    normalizeConnectors(doc);
    normalizeMates(doc);
    syncDerived(doc);
  }
  return doc;
}
