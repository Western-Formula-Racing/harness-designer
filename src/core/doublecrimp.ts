/**
 * A second wire crimped into a pin that has one: a second row for the same
 * cavity, on the same net, and with nothing else of the first wire's.
 */
import { rowHasDestination } from "./autolink";
import {
  cavityTables,
  cell,
  destLabel,
  isFreeRow,
  isUnwrittenRow,
  setCell,
  type CavityTable,
} from "./cavity";
import { netKey, rowNet } from "./netgraph";
import { parseEnd, pointedAt, type RowAt } from "./rewire";
import type { HarnessDoc } from "./types";

interface OneWire {
  ct: CavityTable;
  /** the rows of the pin, in the order the table has them */
  rows: string[][];
  /** the one its wire is written in */
  wired: string[];
}

/** The pin of a row, when it has one wire and no more, whichever of its rows was meant. */
function oneWire(doc: HarnessDoc, tableId: string, row: number): OneWire | null {
  const tables = cavityTables(doc);
  const ct = tables.find((c) => c.table.id === tableId);
  if (!ct) return null;
  const cavity = cell(ct.table.rows[row], ct.cols.cavity);
  const pin = parseEnd(`${ct.owner}.${cavity}`);
  if (!pin?.cavity) return null;
  const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === cavity);
  // text that names no pin, such as "S2 → W1", still says that a wire is there
  const [wired, another] = rows.filter((r) => !isFreeRow(r, ct.cols));
  if (!wired || another || !rowHasDestination(doc, ct.table, ct.table.rows.indexOf(wired))) return null;
  // one that only its other end has written is in the pin as well
  const first = parseEnd(destLabel(wired, ct.cols));
  if (!first || pointedAt(tables, pin, first)) return null;
  return { ct, rows, wired };
}

/** The row of the one wire a pin has, or null when it has none, or two. */
export function onlyWireRow(doc: HarnessDoc, tableId: string, row: number): number | null {
  const pin = oneWire(doc, tableId, row);
  return pin && pin.ct.table.rows.indexOf(pin.wired);
}

/**
 * The row for the second wire of a pin that has one: a row of the pin with
 * nothing written where its wire goes, or else a new one under the first wire's.
 * Null when the pin has not one wire. Mutates the document, so it has to be
 * called from inside a store edit.
 */
export function secondWireRow(doc: HarnessDoc, tableId: string, row: number): RowAt | null {
  const pin = oneWire(doc, tableId, row);
  if (!pin) return null;
  const { table, cols } = pin.ct;
  const net = rowNet(pin.wired, cols.net);
  let second = pin.rows.find((r) => {
    const own = rowNet(r, cols.net);
    return isUnwrittenRow(r, cols) && (!own || netKey(own) === netKey(net));
  });
  if (!second) {
    second = pin.wired.map(() => "");
    setCell(second, cols.cavity, cell(pin.wired, cols.cavity));
    table.rows.splice(table.rows.indexOf(pin.wired) + 1, 0, second);
  }
  if (net && cols.net !== undefined && !cell(second, cols.net)) setCell(second, cols.net, net);
  return { tableId, row: table.rows.indexOf(second) };
}
