/**
 * What becomes of the length of a wire when the wire changes, decided here for
 * every way of changing it.
 *
 * A length belongs to one physical wire between two connectors. It goes along
 * when an end moves to another pin of the same connector, and is forgotten when
 * the wire goes to another connector, is taken out or is cut. In doubt it is
 * forgotten: a wire with no length is measured, and one with a wrong length is
 * cut wrong. Across a mated pair the two ends are two wires, and neither length
 * says anything of the other.
 */
import {
  cavityTables,
  cell,
  destLabel,
  isBlankCell,
  isCavityTable,
  ownerName,
  roomForWire,
  rowDest,
  setCell,
  tableColumns,
  type CavityTable,
  type Destination,
  type TableColumns,
} from "./cavity";
import { crossesJoint } from "./routing";
import type { HarnessDoc, Table } from "./types";
import { dropLength } from "./wirelengths";

/** A row of a cavity table, and the table it is in. */
export interface PinRow {
  ct: CavityTable;
  row: string[];
}

/** One end of a wire: a pin, or a splice or a connector by its name alone. */
interface Place {
  connector: string;
  cavity?: string;
}

/**
 * What the wire of a row is measured to: the connector of a pin, or all of a
 * text that names none, since `GND frame` and `GND engine` are two places.
 */
export function measuredTo(row: string[], cols: TableColumns): string {
  const dest = rowDest(row, cols);
  if (dest.kind === "cavity") return dest.connector;
  return dest.kind === "name" ? dest.name : "";
}

/**
 * Whether a length measured to one place is still true of a wire to another. One
 * written before there was a wire was measured for whichever wire comes.
 */
export const keepsLength = (from: string, to: string): boolean => !from || from === to;

/**
 * The row of a pin that has its wire to `other`: the one that goes there, or that
 * names the connector and not yet the pin, or one with nothing written, as when the
 * wire is only written at its other end. Never the row of a different wire.
 */
export function endRow(tables: readonly CavityTable[], pin: Place, other: Place): PinRow | null {
  for (const ct of pin.cavity ? tables : []) {
    if (ct.owner !== pin.connector) continue;
    const rows = ct.table.rows.filter((r) => cell(r, ct.cols.cavity) === pin.cavity);
    const goingTo = (to: string): string[] | undefined => rows.find((r) => destLabel(r, ct.cols) === to);
    const row = goingTo(labelOf(other)) ?? goingTo(other.connector) ?? roomForWire(rows, ct.cols);
    if (row) return { ct, row };
  }
  return null;
}

const labelOf = ({ connector, cavity }: Place): string => (cavity ? `${connector}.${cavity}` : connector);

/** Whether a row of the pin `from` has a wire to `to`. */
export const hasWireTo = (doc: HarnessDoc, from: Destination, to: Destination): boolean =>
  cavityTables(doc).some(
    ({ owner, cols, table }) =>
      owner === from.connector &&
      table.rows.some((r) => cell(r, cols.cavity) === from.cavity && destLabel(r, cols) === labelOf(to)),
  );

/**
 * Forgets the length at the end a wire has just been taken from by editing the
 * row at the other end, `from`. True when there was one.
 */
export function forgetFarEnd(doc: HarnessDoc, from: Destination, left: Destination): boolean {
  const far = endRow(cavityTables(doc), left, from);
  if (!far || !cell(far.row, far.ct.cols.length)) return false;
  return !crossesJoint(doc, from.connector, left.connector) && dropLength(far.ct, far.row);
}

/** Writes the length of one end of a wire at the other, even when it is none. True when that changed it. */
export function matchLength(doc: HarnessDoc, from: PinRow, to: PinRow): boolean {
  const [source, target] = [from.ct.cols.length, to.ct.cols.length];
  if (source === undefined || target === undefined) return false;
  const text = cell(from.row, source);
  if (cell(to.row, target) === text || crossesJoint(doc, from.ct.owner, to.ct.owner)) return false;
  setCell(to.row, target, text);
  return true;
}

/** The same for an end that has none, a dash included. Two that disagree are left for the check. */
export const fillLength = (doc: HarnessDoc, from: PinRow, to: PinRow): boolean =>
  !!cell(from.row, from.ct.cols.length) &&
  isBlankCell(cell(to.row, to.ct.cols.length)) &&
  matchLength(doc, from, to);

/**
 * Runs a change that may give cavity tables to other connectors, and forgets the
 * lengths of those that got another: they were measured from the one it had.
 * True when there were any.
 */
export function relinkTables(doc: HarnessDoc, tables: readonly Table[], change: () => void): boolean {
  const owned = tables.filter(isCavityTable).map((table) => ({ table, owner: ownerName(doc, table) }));
  change();
  let lost = false;
  for (const { table, owner } of owned) {
    if (keepsLength(owner, ownerName(doc, table))) continue;
    const cols = tableColumns(table);
    for (const row of table.rows) if (dropLength({ cols }, row)) lost = true;
  }
  return lost;
}
