/**
 * The connector type owns the physical pins, and the user owns the wiring: a
 * table set to a type has a row for every cavity of it, two for a cavity with
 * two wires, and none is added, renamed or taken away by editing the table.
 *
 * A drawing from before this rule may lack a pin or have one too many. It is
 * left as it is, and an edit that brings it nearer to its type is let through.
 */
import { cell, isCavityTable, isFreeRow, tableColumns } from "./cavity";
import { connectorType } from "./connectortypes";
import type { ConnectorType } from "./connectortypes";
import type { Table } from "./types";

/** The type that fixes the pins of a table. None for a custom connector: one with no type, or a type not known here. */
export const fixedType = (table: Table): ConnectorType | undefined =>
  isCavityTable(table) ? connectorType(table.connector?.type) : undefined;

const pinOf = (table: Table, row: number): string => cell(table.rows[row], tableColumns(table).cavity);

/** Whether the pin of a row has another row too, which is how a second wire in it is written. */
export function sharesPin(table: Table, row: number): boolean {
  const { cavity } = tableColumns(table);
  const pin = pinOf(table, row);
  return !!pin && table.rows.some((cells, i) => i !== row && cell(cells, cavity) === pin);
}

/** The rows of a row's pin that have a wire written in them, in the order of the table. */
export function wiredRowsOfPin(table: Table, row: number): number[] {
  const cols = tableColumns(table);
  const pin = pinOf(table, row);
  return table.rows.flatMap((cells, i) =>
    pin && cell(cells, cols.cavity) === pin && !isFreeRow(cells, cols) ? [i] : [],
  );
}

/** Whether a row is the only one of a pin its connector type has. */
export const isOnlyRowOfPin = (table: Table, row: number): boolean =>
  !!fixedType(table)?.labels.includes(pinOf(table, row)) && !sharesPin(table, row);

/**
 * Whether the cavity of a row may be given this name. With a fixed type, only a
 * row that is no pin's only one may be, and only to be a pin the table lacks.
 */
export function canNameCavity(table: Table, row: number, name: string): boolean {
  const type = fixedType(table);
  const pin = name.trim();
  if (!type || pin === pinOf(table, row)) return true;
  const { cavity } = tableColumns(table);
  return (
    !isOnlyRowOfPin(table, row) &&
    type.labels.includes(pin) &&
    !table.rows.some((cells) => cell(cells, cavity) === pin)
  );
}

/**
 * Whether a fixed connector would still have its pins under these headings:
 * columns are known by them, so one written over can take every pin away.
 * `cavityAt` is where the cavities will be, when columns move.
 */
export function keepsPinColumns(
  table: Table,
  head: string[],
  cavityAt = tableColumns(table).cavity,
): boolean {
  if (!fixedType(table)) return true;
  const next = { ...table, head };
  return isCavityTable(next) && tableColumns(next).cavity === cavityAt;
}

/** The rows a table of this type has: those given for each pin, in the order of the type, and an empty one for a pin with none. */
export function rowsOfType(
  type: ConnectorType,
  rows: readonly string[][],
  cavity: number,
  width: number,
): string[][] {
  return type.labels.flatMap((label) => {
    const mine = rows.filter((row) => cell(row, cavity) === label);
    if (mine.length) return mine;
    const row = new Array<string>(width).fill("");
    row[cavity] = label;
    return [row];
  });
}
