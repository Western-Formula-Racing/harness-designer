/**
 * A cavity table and the connector type it is set to: giving it the pins of the
 * type, and what each pin of the type's face has to show.
 *
 * The table stays the source, as it is for everything else about wires: the type
 * says which rows there are to be, and the face is read off the rows.
 */
import { colorOf, colorsOf } from "./colors";
import { connectorType } from "./connectortypes";
import type { ConnectorType } from "./connectortypes";
import { findTable } from "./doc";
import {
  cavityTables,
  cell,
  isBlankCell,
  isCavityTable,
  isFreeRow,
  tableColumns,
  type CavityTable,
} from "./cavity";
import { pointedLabels, releaseCavity, renameCavities } from "./rewire";
import type { End } from "./rewire";
import type { HarnessDoc, Table } from "./types";

/** Only a table of cavities has a Type line, whatever is stored: one that lost its Cavity column has no pins to set. */
export const hasTypeLine = (table: Table): boolean => !!table.connector && isCavityTable(table);

/** The type of a table whose picture is showing, if it is. */
export const shownType = (table: Table): ConnectorType | undefined =>
  (table.connector?.open || table.connector?.only) && hasTypeLine(table)
    ? connectorType(table.connector.type)
    : undefined;

/** Whether the table is shown as its connector alone. One whose type is not known here has no picture, and keeps its rows. */
export const isPictureOnly = (table: Table): boolean => !!table.connector?.only && !!shownType(table);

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
 * Where the wires to a pin of this table lead, or null when they are not this
 * table's to touch: it belongs to no connector, or a second table of the same
 * connector has the pin as well and goes on having it.
 */
function endOf(tables: readonly CavityTable[], table: Table, label: string): End | null {
  const own = tables.find((ct) => ct.table.id === table.id);
  if (!own || !label) return null;
  const shared = tables.some(
    (ct) =>
      ct !== own &&
      ct.owner === own.owner &&
      ct.table.rows.some((row) => cell(row, ct.cols.cavity) === label),
  );
  return shared ? null : { connector: own.owner, cavity: label };
}

const groundsAt = (doc: HarnessDoc, end: End): boolean =>
  (doc.cables ?? []).some((c) => c.grounds?.some((g) => g.to === `${end.connector}.${end.cavity}`));

/**
 * The pins that would go if the table were given this type, and that somebody
 * has written something in, wired from another connector or grounded a shield
 * to. Pins with nothing in them go without a word. A row with content but no
 * pin number is `?`.
 */
export function pinsLost(doc: HarnessDoc, table: Table, type: ConnectorType): string[] {
  const { cavity } = tableColumns(table);
  if (cavity === undefined) return [];
  const keeps = new Set(type.labels);
  const lost = new Set<string>();
  const tables = cavityTables(doc);
  const pointed = pointedLabels(tables);
  for (const row of table.rows) {
    const label = cell(row, cavity);
    if (keeps.has(label) || lost.has(label)) continue;
    const end = endOf(tables, table, label);
    if (
      hasContent(row, cavity) ||
      (end && (pointed.has(`${end.connector}.${end.cavity}`) || groundsAt(doc, end)))
    )
      lost.add(label || "?");
  }
  return [...lost];
}

/**
 * New names for the pins of a table whose type calls none of them what the table
 * does: a pin-out numbered 1, 2 becoming a connector of cavities RED and BLK.
 * They are matched by the colour of the wire where the type has cavities for a
 * colour, and otherwise in order, the first to the first. Null when any name is
 * already one of the type's, or there are more pins than it has: then the names
 * mean something, and are not to be changed.
 */
export function renamedPins(table: Table, type: ConnectorType): Map<string, string> | null {
  const { cavity } = tableColumns(table);
  const labels = [...new Set(table.rows.map((row) => cell(row, cavity)))];
  if (labels.includes("") || labels.length > type.labels.length) return null;
  if (labels.some((label) => type.labels.includes(label))) return null;

  const names = new Map<string, string>();
  const states = pinStates(table);
  // a pin whose wire is the colour of a cavity goes there, ahead of any order
  for (const [name, color] of Object.entries(type.wires ?? {})) {
    const wanted = colorOf(color);
    const pin = labels.find((label) => {
      const { wires = [], planned } = states.get(label) ?? {};
      return !names.has(label) && (wires[0]?.[0] ?? planned?.[0]) === wanted;
    });
    if (pin) names.set(pin, name);
  }
  const given = new Set(names.values());
  const free = type.labels.filter((name) => !given.has(name));
  for (const label of labels) if (!names.has(label)) names.set(label, free.shift()!);
  return names;
}

/**
 * Sets the type of a cavity table and gives it exactly the pins of that type, in
 * their order. A pin both have keeps its rows as they are, two of them when it
 * has two wires. A pin that goes takes its wire with it: the cavity at the other
 * end lets go too, or it would go on naming a pin that is not there.
 *
 * With `rename` the pins take the names of the type first, wires and all.
 *
 * An empty id takes the type away and leaves the rows alone.
 */
export function setConnectorType(doc: HarnessDoc, tableId: string, typeId: string, rename = false): boolean {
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

  const names = rename ? renamedPins(table, type) : null;
  // renaming and releasing only rewrite cells, so the list holds for the whole change
  const tables = cavityTables(doc);
  const own = tables.find((ct) => ct.table.id === tableId);
  if (names && own) renameCavities(doc, own, names);

  const keeps = new Set(type.labels);
  for (const label of new Set(table.rows.map((row) => cell(row, cavity)))) {
    const end = keeps.has(label) ? null : endOf(tables, table, label);
    if (end) releaseCavity(doc, end);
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
