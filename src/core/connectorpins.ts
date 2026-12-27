/**
 * A cavity table and the connector type it is set to: giving it the pins of the
 * type, and what each pin of the type's face has to show.
 *
 * The table stays the source, as it is for everything else about wires: the type
 * says which rows there are to be, and the face is read off the rows.
 */
import { colorsOf } from "./colors";
import { connectorType } from "./connectortypes";
import type { ConnectorType } from "./connectortypes";
import { cell, findTable, isBlankCell, isFreeRow, ownerName, tableColumns } from "./doc";
import { cavitiesPointingAt, releaseCavity } from "./rewire";
import type { HarnessDoc, Table } from "./types";

/** The type of a table whose picture is showing, if it is. */
export const shownType = (table: Table): ConnectorType | undefined =>
  table.connector?.open ? connectorType(table.connector.type) : undefined;

/** The pins a table has that the type has not, and the other way round. */
export function pinsAgainst(table: Table, type: ConnectorType): { extra: string[]; missing: string[] } {
  const { cavity } = tableColumns(table);
  const has = new Set(table.rows.map((row) => cell(row, cavity)).filter(Boolean));
  const wants = new Set(type.labels);
  return {
    extra: [...has].filter((label) => !wants.has(label)),
    missing: type.labels.filter((label) => !has.has(label)),
  };
}

/** Anything written in a row besides which cavity it is. */
const hasContent = (row: readonly string[], cavity: number): boolean =>
  row.some((value, col) => col !== cavity && !isBlankCell(value));

/**
 * The pins that would go if the table were given this type, and that somebody
 * has written something in or wired from another connector. Pins with nothing in
 * them go without a word. A row with content but no pin number is `?`.
 */
export function pinsLost(doc: HarnessDoc, table: Table, type: ConnectorType): string[] {
  const { cavity } = tableColumns(table);
  if (cavity === undefined) return [];
  const keeps = new Set(type.labels);
  const connector = ownerName(doc, table);
  const lost = new Set<string>();
  for (const row of table.rows) {
    const label = cell(row, cavity);
    if (keeps.has(label)) continue;
    const wired = !!label && !!connector && cavitiesPointingAt(doc, { connector, cavity: label }).length > 0;
    if (wired || hasContent(row, cavity)) lost.add(label || "?");
  }
  return [...lost];
}

/**
 * Sets the type of a cavity table and gives it exactly the pins of that type, in
 * their order. A pin both have keeps its rows as they are, two of them when it
 * has two wires. A pin that goes takes its wire with it: the cavity at the other
 * end lets go too, or it would go on naming a pin that is not there.
 *
 * An empty id takes the type away and leaves the rows alone.
 */
export function setConnectorType(doc: HarnessDoc, tableId: string, typeId: string): boolean {
  const table = findTable(doc, tableId);
  if (!table) return false;
  const { cavity } = tableColumns(table);
  if (cavity === undefined) return false;
  if (!typeId) {
    table.connector = { type: "" };
    return true;
  }
  const type = connectorType(typeId);
  if (!type) return false;

  const connector = ownerName(doc, table);
  const keeps = new Set(type.labels);
  for (const row of table.rows) {
    const label = cell(row, cavity);
    if (label && connector && !keeps.has(label)) releaseCavity(doc, { connector, cavity: label });
  }

  const width = Math.max(table.head?.length ?? 0, cavity + 1, ...table.rows.map((r) => r.length));
  const old = table.rows;
  table.rows = type.labels.flatMap((label) => {
    const mine = old.filter((row) => cell(row, cavity) === label);
    if (mine.length) return mine;
    const row = new Array<string>(width).fill("");
    row[cavity] = label;
    return [row];
  });
  table.connector = { ...table.connector, type: type.id };
  return true;
}

/** What a pin of the face shows. */
export interface PinState {
  /** rows of the table that are this pin: none, one, or one for each wire in it */
  rows: number[];
  /** the colours of each wire in it, as bands; an empty list for a wire with no colour yet */
  wires: string[][];
  /** the colour written for a pin that has no wire */
  planned: string[] | null;
}

/** What every pin of the table shows, by its label. */
export function pinStates(table: Table): Map<string, PinState> {
  const cols = tableColumns(table);
  const out = new Map<string, PinState>();
  table.rows.forEach((row, index) => {
    const label = cell(row, cols.cavity);
    if (!label) return;
    const state = out.get(label) ?? { rows: [], wires: [], planned: null };
    state.rows.push(index);
    const colors = colorsOf(cell(row, cols.color));
    if (cols.dest !== undefined && !isFreeRow(row, cols)) state.wires.push(colors ?? []);
    else state.planned ??= colors;
    out.set(label, state);
  });
  return out;
}
