import { applyBirthDefaults, autoLinkRow, rowHasDestination } from "./autolink";
import type { AutoLinkResult, LengthLink } from "./autolink";
import { isCatalog, nameIsFree, renameEntry } from "./catalog";
import { findTable } from "./doc";
import { canNameCavity, keepsPinColumns } from "./fixedpins";
import {
  cavityTables,
  cell,
  destLabel,
  isAutoLinkEnabled,
  isBlankCell,
  isCavityTable,
  ownerName,
  resolveDest,
  rowDest,
  setCell,
  tableColumns,
} from "./cavity";
import {
  arrivalAt,
  changeTables,
  farEnd,
  forgetFarEnd,
  hasWireTo,
  inDoubt,
  keepsLength,
  measuredTo,
} from "./lengthrule";
import { syncDerived } from "./settle";
import { dropLength } from "./wirelengths";
import type { HarnessDoc, Table } from "./types";

export interface CellWrite {
  /**
   * why nothing was written: the name of a housing or a termination is missing or
   * taken, or the connector type fixes the pins, or the columns that hold them
   */
  refused?: "required" | "taken" | "pins" | "columns";
  /** what mutual linking made of the row, when it holds a wire */
  link?: AutoLinkResult;
  /** the length of a wire is gone: it goes to another connector now, was taken out, or was in doubt when it moved */
  unmeasured?: boolean;
}

/** Writes the heading of a column, which is what says what the column holds. */
export function writeHeading(doc: HarnessDoc, tableId: string, col: number, value: string): CellWrite {
  const table = findTable(doc, tableId);
  if (!table || value === (table.head?.[col] ?? "")) return {};
  const head = [...(table.head ?? [])];
  setCell(head, col, value);
  if (!keepsPinColumns(table, head)) return { refused: "columns" };
  const unmeasured = changeTables(doc, [table], () => (table.head = head));
  return unmeasured ? { unmeasured } : {};
}

/** Whether a column says which pin a wire goes from, or where it goes. */
const saysWhere = (table: Table, col: number): boolean => {
  const { cavity, dest, destPin } = tableColumns(table);
  return isCavityTable(table) && (col === cavity || col === dest || col === destPin);
};

/**
 * Writes one cell of a table row, with what that makes of the length of its wire
 * and nothing else. A wire sent to another connector loses it, as does one whose two
 * ends disagree. The end that was left loses it either way, or the list would have
 * that wire as well. `renamed` has the connectors that only got another name. True
 * when the wire lost its length.
 */
export function writeText(
  doc: HarnessDoc,
  table: Table,
  row: number,
  col: number,
  value: string,
  renamed?: ReadonlyMap<string, string>,
): boolean {
  const cells = table.rows[row]!;
  if (!saysWhere(table, col)) {
    setCell(cells, col, value);
    return false;
  }
  const cols = tableColumns(table);
  const pin = { connector: ownerName(doc, table), cavity: cell(cells, cols.cavity) };
  const left = resolveDest(cells, cols);
  const tables = cavityTables(doc);
  const ct = tables.find((c) => c.table === table);
  const far = ct && farEnd(tables, { ct, row: cells });
  const doubted = !!far && inDoubt(doc, { ct, row: cells }, far);
  const was = destLabel(cells, cols);
  // a pin with nothing written may have a wire all the same, and its length is of that one
  const went = measuredTo(cells, cols) || arrivalAt(tables, pin);
  setCell(cells, col, value);
  const goes = measuredTo(cells, cols);
  const moved = destLabel(cells, cols) !== was || cell(cells, cols.cavity) !== pin.cavity;
  if (!moved || renamed?.get(went) === goes) return false;
  // one wire written in two rows of the pin stays with the other row, and this one has a new wire
  const twice = !!left && hasWireTo(doc, pin, left);
  const lost = (twice || doubted || !keepsLength(went, goes)) && dropLength({ cols }, cells);
  const forgotten = !!left && !twice && forgetFarEnd(doc, pin, left);
  return lost || (forgotten && isBlankCell(cell(cells, cols.length)));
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
  const said = writeText(doc, table, row, col, value) ? { unmeasured: true } : {};
  if (table.kind !== "table" || !isAutoLinkEnabled(table) || !rowHasDestination(doc, table, row)) return said;

  // empty cells take what the far end and the net say before the two ends are
  // compared, or this end would be given a default the wire already contradicts
  syncDerived(doc);
  if ((table.rows[row]?.[col] ?? "") === before) return said;

  const sent = hadWire && saysWhere(table, col);
  const moved: LengthLink = said.unmeasured ? "none" : "give";
  const link = autoLinkRow(doc, tableId, row, col === cols.length ? "typed" : sent ? moved : "fill");
  const made =
    link.status === "linked" ||
    link.status === "no-target-table" ||
    rowDest(table.rows[row], cols).kind === "name";
  // only a wire made by this edit starts from the defaults
  if (!hadWire && made) applyBirthDefaults(doc, tableId, row);
  return { link, ...said };
}
