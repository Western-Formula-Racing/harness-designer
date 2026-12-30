/**
 * Moving what is on a pin to another pin of the same connector.
 *
 * The pins stay where they are and what is on them moves: the wire dragged from
 * 1 to 3 is on 3, and those that were on 2 and 3 are on 1 and 2. If 3 was free
 * nothing else moves. Everything in
 * the row goes with the wire, and whatever names one of the pins, the other end of a
 * wire, a net or a shield, is told its new name.
 */
import { insertCavityRow } from "./autolink";
import { findTable, isCanSplice, mateOf, nodeForTable, tableForNode } from "./doc";
import { cavityTables, cell, isBlankCell, tableColumns } from "./cavity";
import { rowNet } from "./netgraph";
import { pointedLabels, renameCavities } from "./rewire";
import type { HarnessDoc, Table } from "./types";

/** The pins of a table, once each, in the order of its rows. */
function pinOrder(table: Table): string[] {
  const { cavity } = tableColumns(table);
  return [...new Set(table.rows.map((row) => cell(row, cavity)).filter(Boolean))];
}

/** Whether what is on a pin can be dragged to another. H and L of a CAN splice say which line a wire is on. */
export function canPickUpPin(doc: HarnessDoc, table: Table, pin: string): boolean {
  return !fixedPins(doc, table) && pinHasContent(table, pin);
}

const fixedPins = (doc: HarnessDoc, table: Table): boolean => {
  const node = nodeForTable(doc, table);
  return !!node && isCanSplice(node);
};

/** Whether there is anything on a pin. */
export function pinHasContent(table: Table, pin: string): boolean {
  const { cavity } = tableColumns(table);
  return (
    cavity !== undefined &&
    table.rows.some(
      (row) => cell(row, cavity) === pin && row.some((value, c) => c !== cavity && !isBlankCell(value)),
    )
  );
}

/** What to call what is on a pin while it is moved: its net, or where it goes. */
export function pinContentName(table: Table, pin: string): string {
  const cols = tableColumns(table);
  const rows = table.rows.filter((row) => cell(row, cols.cavity) === pin);
  const named = rows.map((row) => rowNet(row, cols.net) || cell(row, cols.func) || cell(row, cols.dest));
  return [...new Set(named.filter((name) => !isBlankCell(name)))].join(" + ");
}

/**
 * The new pin of everything that moves when what is on `from` goes to `to`.
 *
 * Only what has to: on a free pin nothing else moves, and on a taken one the
 * pins up to the first free one make room, or up to the one that was left.
 */
function shifted(
  order: readonly string[],
  from: string,
  to: string,
  isFree: (pin: string) => boolean,
): Map<string, string> {
  const [a, b] = [order.indexOf(from), order.indexOf(to)];
  const back = a < b ? -1 : 1;
  const names = new Map([[from, to]]);
  let i = b;
  for (; i !== a && !isFree(order[i]!); i += back) names.set(order[i]!, order[i + back]!);
  // the free pin that was filled, for the one that is free now
  if (i !== a) names.set(order[i]!, from);
  return names;
}

/** Gives the rows of a table their new pins, and puts them back in the order the pins were in. */
function reseat(doc: HarnessDoc, table: Table, names: ReadonlyMap<string, string>): void {
  const { cavity } = tableColumns(table);
  if (cavity === undefined) return;
  const slots = table.rows.map((row) => cell(row, cavity));
  const own = cavityTables(doc).find((ct) => ct.table === table);
  if (own) renameCavities(doc, own, names);
  // a table no connector answers to has nothing going to it
  else for (const row of table.rows) row[cavity] = names.get(cell(row, cavity)) ?? row[cavity] ?? "";

  const byPin = new Map<string, string[][]>();
  for (const row of table.rows) {
    const pin = cell(row, cavity);
    byPin.set(pin, [...(byPin.get(pin) ?? []), row]);
  }
  const done = new Set<string>();
  const rows: string[][] = [];
  let blank = 0;
  for (const pin of slots) {
    if (!pin) rows.push(byPin.get("")![blank++]!);
    else if (!done.has(pin)) {
      // two wires in one pin travel together
      done.add(pin);
      rows.push(...byPin.get(pin)!);
    }
  }
  table.rows = rows;
}

export interface MovedPin {
  /** the connector plugged into this one, when its wires were moved the same way */
  mate?: string;
}

/**
 * Puts what is on one pin on another, the others making room when it is taken.
 * The other half of a mated pair is moved the same way, since its pin 3 is this
 * one's pin 3. Null when there is nothing to do. Mutates the document, so it
 * has to be called from inside a store edit.
 */
export function movePin(doc: HarnessDoc, tableId: string, from: string, to: string): MovedPin | null {
  const table = findTable(doc, tableId);
  if (!table || from === to || !pinOrder(table).includes(from)) return null;
  if (fixedPins(doc, table)) return null;
  const tables = cavityTables(doc);
  if (!pinOrder(table).includes(to)) {
    // a pin the picture has and the table has no row for
    const own = tables.find((ct) => ct.table === table);
    if (!own) return null;
    insertCavityRow(own, to);
  }
  const node = nodeForTable(doc, table);
  const other = node && mateOf(doc, node.id);
  const across = other && tableForNode(doc, other.id);
  const has = new Set(across ? pinOrder(across) : []);
  // gathered after any row has been inserted and before the pins are renamed
  const pointed = pointedLabels(tables);
  // a pin with nothing written on it is taken all the same when a wire is written to go there
  const holds = (tb: Table, pin: string): boolean => {
    const connector = tables.find((ct) => ct.table === tb)?.owner;
    return pinHasContent(tb, pin) || (!!connector && pointed.has(`${connector}.${pin}`));
  };
  const isFree = (pin: string): boolean => !holds(table, pin) && !(across && holds(across, pin));
  const names = shifted(pinOrder(table), from, to, isFree);
  reseat(doc, table, names);
  if (!other || !across || across === table || ![...names.keys()].every((pin) => has.has(pin))) return {};
  reseat(doc, across, names);
  return { mate: other.name };
}
