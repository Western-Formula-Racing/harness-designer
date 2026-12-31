import { applyBirthDefaults, autoLinkRow, rowHasDestination } from "./autolink";
import type { AutoLinkResult } from "./autolink";
import { isCatalog, nameIsFree, renameEntry } from "./catalog";
import { findTable } from "./doc";
import { canNameCavity, keepsPinColumns } from "./fixedpins";
import {
  cavityTables,
  cell,
  destLabel,
  isAutoLinkEnabled,
  isCavityTable,
  ownerName,
  resolveDest,
  rowDest,
  setCell,
  tableColumns,
} from "./cavity";
import { endpointConnector } from "./routing";
import { dropLength } from "./wirelengths";
import { syncDerived } from "./settle";
import type { HarnessDoc, Table } from "./types";

export interface CellWrite {
  /**
   * why nothing was written: the name of a housing or a termination is missing or
   * taken, or the connector type fixes the pins, or the columns that hold them
   */
  refused?: "required" | "taken" | "pins" | "columns";
  /** what mutual linking made of the row, when it holds a wire */
  link?: AutoLinkResult;
  /** the wire goes to another connector now, so the length it had is gone */
  unmeasured?: boolean;
}

/** Writes the heading of a column, which is what says what the column holds. */
export function writeHeading(doc: HarnessDoc, tableId: string, col: number, value: string): CellWrite {
  const table = findTable(doc, tableId);
  if (!table || value === (table.head?.[col] ?? "")) return {};
  const head = [...(table.head ?? [])];
  setCell(head, col, value);
  if (!keepsPinColumns(table, head)) return { refused: "columns" };
  table.head = head;
  return {};
}

/**
 * Writes one cell of a table row, with everything that follows from it: the
 * cavity tables go along with a renamed housing or termination, and the other
 * end of a wire with the row it is written in. Mutates the document, so it must
 * be called from inside a store edit, which makes all of it one undo step.
 */
export function writeCell(
  doc: HarnessDoc,
  tableId: string,
  row: number,
  col: number,
  value: string,
): CellWrite {
  const table = findTable(doc, tableId);
  const cells = table?.rows[row];
  if (!table || !cells) return {};
  const before = cells[col] ?? "";
  if (value === before) return {};

  if (isCatalog(table)) {
    // the name is what the cavity tables point at, so a row has to be told apart by it
    if (col === 0 && !nameIsFree(table, value, row)) return { refused: value.trim() ? "taken" : "required" };
    setCell(cells, col, value);
    if (col === 0) renameEntry(doc, table, before, value);
    return {};
  }

  if (col === tableColumns(table).cavity && !canNameCavity(table, row, value)) return { refused: "pins" };

  // a destination written into a row that had none makes a new wire
  const hadWire = rowHasDestination(doc, table, row);
  const cols = tableColumns(table);
  const goesTo = (): string => endpointConnector(destLabel(cells, cols));
  const went = goesTo();
  if (col === cols.length && !value.trim()) clearFarLength(doc, table, cells);
  setCell(cells, col, value);
  const unmeasured = isCavityTable(table) && !!went && goesTo() !== went && dropLength({ cols }, cells);
  const said = unmeasured ? { unmeasured } : {};
  if (table.kind !== "table" || !isAutoLinkEnabled(table) || !rowHasDestination(doc, table, row)) return said;

  // empty cells take what the far end and the net say before the two ends are
  // compared, or this end would be given a default the wire already contradicts
  syncDerived(doc);
  if ((table.rows[row]?.[col] ?? "") === before) return said;

  const link = autoLinkRow(doc, tableId, row);
  const made =
    link.status === "linked" ||
    link.status === "no-target-table" ||
    rowDest(table.rows[row], cols).kind === "name";
  // only a wire made by this edit starts from the defaults
  if (!hadWire && made) applyBirthDefaults(doc, tableId, row);
  return { link, ...said };
}

/** A length taken out at one end is taken out at the other, or the wire would still have it. */
function clearFarLength(doc: HarnessDoc, table: Table, row: string[]): void {
  if (!isAutoLinkEnabled(table)) return;
  const cols = tableColumns(table);
  const dest = resolveDest(row, cols);
  const far = dest && cavityTables(doc).find((ct) => ct.owner === dest.connector);
  if (!far || !isAutoLinkEnabled(far.table)) return;
  const own = `${ownerName(doc, table)}.${cell(row, cols.cavity)}`;
  for (const other of far.table.rows)
    if (cell(other, far.cols.cavity) === dest.cavity && destLabel(other, far.cols) === own)
      dropLength(far, other);
}
