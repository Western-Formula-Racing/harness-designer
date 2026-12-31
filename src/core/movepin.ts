/**
 * Moving what is on a pin to another pin of the same connector.
 *
 * The pins stay where they are and what is on them moves: the wire dragged from
 * 1 to 3 is on 3, and those that were on 2 and 3 are on 1 and 2. If 3 was free
 * nothing else moves. Everything in
 * the row goes with the wire, and whatever names one of the pins, the other end of a
 * wire, a net or a shield, is told its new name.
 */
import { insertCavityRow, newCavityIndex } from "./autolink";
import { cloneDoc, findTable, isLineSplice, mateOf, nodeForTable, tableForNode } from "./doc";
import { cavityTables, cell, destLabel, isBlankCell, tableColumns } from "./cavity";
import type { CavityTable } from "./cavity";
import { checkMateOf } from "./mates";
import { rowNet } from "./netgraph";
import { syncNets } from "./nets";
import { arrivals, renameCavities } from "./rewire";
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
  return !!node && isLineSplice(node);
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

/** Everything on a pin and everything that points to it, to tell later whether it is still the same. */
export function pinContent(doc: HarnessDoc, table: Table, pin: string): string {
  const { cavity } = tableColumns(table);
  const tables = cavityTables(doc);
  const label = `${tables.find((ct) => ct.table === table)?.owner}.${pin}`;
  const { wires, shields } = arrivals(doc, tables);
  const rows = table.rows.filter((row) => cell(row, cavity) === pin);
  return JSON.stringify([rows, wires.get(label), shields.get(label)]);
}

/** What to call what is on a pin while it is moved: its net, or where it goes. */
export function pinContentName(table: Table, pin: string): string {
  const cols = tableColumns(table);
  const rows = table.rows.filter((row) => cell(row, cols.cavity) === pin);
  const named = rows.map((row) => rowNet(row, cols.net) || cell(row, cols.func) || destLabel(row, cols));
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

/** What is on one pin, and the pin it goes to. */
export interface PinShift {
  /** its net, or where it goes or comes from; empty when nothing says */
  name: string;
  from: string;
  to: string;
  /** where its wires go, when there are several and the name does not say */
  wires: string[];
  /** the cables whose shield is grounded there */
  shields: string[];
}

/** What becomes of the nets when the mate stays where it is. */
export interface MateStays {
  /** pins of either half that get a net again from the other one */
  filled: { connector: string; pin: string; net: string }[];
  /** the pins involved that end up on one net here and another there */
  clashes: string[];
}

export interface PinMovePlan {
  table: Table;
  /** the cavity table that has no row for the target pin yet */
  needsRow?: CavityTable;
  /** the new name of every pin involved, the free one that is filled included */
  names: ReadonlyMap<string, string>;
  /** what moves, starting with what was picked up */
  shifts: PinShift[];
  /** the connector plugged into this one, which only moves when it has every pin involved */
  mate?: { name: string; table: Table | undefined; shifts: PinShift[]; missing: string[]; stays?: MateStays };
}

export interface MovedPin {
  /** the connector plugged into this one, when its wires were moved the same way */
  mate?: string;
}

/** Everything `movePin` would do, without doing it. Null when there is nothing to do. */
export function planPinMove(doc: HarnessDoc, tableId: string, from: string, to: string): PinMovePlan | null {
  const table = findTable(doc, tableId);
  if (!table || from === to || fixedPins(doc, table)) return null;
  let order = pinOrder(table);
  if (!order.includes(from)) return null;
  const tables = cavityTables(doc);
  const ownerOf = (tb: Table): CavityTable | undefined => tables.find((ct) => ct.table === tb);
  let needsRow: CavityTable | undefined;
  if (!order.includes(to)) {
    // a pin the picture has and the table has no row for
    needsRow = ownerOf(table);
    if (!needsRow) return null;
    const pins = table.rows.map((row) => cell(row, needsRow!.cols.cavity));
    pins.splice(newCavityIndex(needsRow, to), 0, to);
    order = [...new Set(pins.filter(Boolean))];
  }
  const node = nodeForTable(doc, table);
  const other = node && mateOf(doc, node.id);
  const across = other && tableForNode(doc, other.id);
  const { wires, shields } = arrivals(doc, tables);
  const labelOf = (tb: Table, pin: string): string => `${ownerOf(tb)?.owner}.${pin}`;
  // a pin with nothing written on it is taken all the same when a wire or a shield is written to go there
  const holds = (tb: Table, pin: string): boolean => {
    const label = labelOf(tb, pin);
    return wires.has(label) || shields.has(label) || pinHasContent(tb, pin);
  };
  const isFree = (pin: string): boolean => !holds(table, pin) && !(across && holds(across, pin));
  const names = shifted(order, from, to, isFree);
  const shiftsOf = (tb: Table): PinShift[] => {
    const cols = tableColumns(tb);
    const written = new Map<string, string[]>();
    for (const row of tb.rows) {
      const [pin, end] = [cell(row, cols.cavity), destLabel(row, cols)];
      if (names.has(pin) && end) written.set(pin, [...(written.get(pin) ?? []), end]);
    }
    return [...names]
      .filter(([pin]) => holds(tb, pin))
      .map(([pin, next]) => {
        const label = labelOf(tb, pin);
        const ends = [...new Set([...(written.get(pin) ?? []), ...(wires.get(label) ?? [])])];
        const joined = ends.join(" + ");
        const name = pinContentName(tb, pin) || joined;
        return {
          name,
          from: pin,
          to: next,
          wires: ends.length > 1 && name !== joined ? ends : [],
          shields: shields.get(label) ?? [],
        };
      });
  };
  const plan: PinMovePlan = { table, names, shifts: shiftsOf(table), ...(needsRow ? { needsRow } : {}) };
  if (other && across !== table) {
    const has = new Set(across ? pinOrder(across) : []);
    const missing = [...names.keys()].filter((pin) => !has.has(pin));
    const shifts = across && !missing.length ? shiftsOf(across) : [];
    plan.mate = { name: other.name, table: across, shifts, missing };
  }
  return plan;
}

/**
 * The plan, with what a mate that stays does to the nets. Pins that face each
 * other are one point and an edit brings their nets in step, so that is found by
 * making the move on a copy, which a drop has no need of.
 */
export function previewPinMove(
  doc: HarnessDoc,
  tableId: string,
  from: string,
  to: string,
): PinMovePlan | null {
  const plan = planPinMove(doc, tableId, from, to);
  if (plan?.mate?.missing.length) plan.mate.stays = whenMateStays(doc, plan, from, to);
  return plan;
}

function whenMateStays(doc: HarnessDoc, { table, names }: PinMovePlan, from: string, to: string): MateStays {
  const copy = cloneDoc(doc);
  movePin(copy, table.id, from, to);
  const node = nodeForTable(copy, findTable(copy, table.id)!)!;
  const halves = [node, mateOf(copy, node.id)!].flatMap(({ id, name }) => {
    const half = tableForNode(copy, id);
    if (!half) return [];
    const cols = tableColumns(half);
    return half.rows.map((row) => ({ row, cols, connector: name, before: rowNet(row, cols.net) }));
  });
  syncNets(copy);
  const filled = new Map<string, MateStays["filled"][number]>();
  for (const { row, cols, connector, before } of halves) {
    const [pin, net] = [cell(row, cols.cavity), rowNet(row, cols.net)];
    if (!before && net) filled.set(`${connector}.${pin}`, { connector, pin, net });
  }
  const clashes = (checkMateOf(copy, node.id)?.wrong ?? [])
    .filter(({ pin, sides }) => names.has(pin) && sides.every((side) => side.nets.length))
    .map(({ pin }) => pin);
  return { filled: [...filled.values()], clashes };
}

/**
 * Puts what is on one pin on another, the others making room when it is taken.
 * The other half of a mated pair is moved the same way, since its pin 3 is this
 * one's pin 3. Null when there is nothing to do. Mutates the document, so it
 * has to be called from inside a store edit.
 */
export function movePin(doc: HarnessDoc, tableId: string, from: string, to: string): MovedPin | null {
  const plan = planPinMove(doc, tableId, from, to);
  if (!plan) return null;
  if (plan.needsRow) insertCavityRow(plan.needsRow, to);
  reseat(doc, plan.table, plan.names);
  const { mate } = plan;
  if (!mate?.table || mate.missing.length) return {};
  reseat(doc, mate.table, plan.names);
  return mate.shifts.length ? { mate: mate.name } : {};
}
