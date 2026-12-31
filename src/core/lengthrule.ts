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
  resolveDest,
  roomForWire,
  rowDest,
  setCell,
  type CavityTable,
  type Destination,
  type TableColumns,
} from "./cavity";
import { crossesJoint } from "./routing";
import type { HarnessDoc, Table } from "./types";
import { dropLength, sameLength } from "./wirelengths";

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

/**
 * The connector of a pin that sends its wire to `pin`, or nothing. For one whose
 * own row does not say so, as when the wire is only written at its other end.
 */
export function arrivalAt(tables: readonly CavityTable[], pin: Destination): string {
  const sends = ({ cols, table }: CavityTable): boolean =>
    table.rows.some((r) => destLabel(r, cols) === labelOf(pin));
  return (pin.cavity && tables.find(sends)?.owner) || "";
}

/** Whether a row of the pin `from` has a wire to `to`. */
export const hasWireTo = (doc: HarnessDoc, from: Destination, to: Destination): boolean =>
  cavityTables(doc).some(
    ({ owner, cols, table }) =>
      owner === from.connector &&
      table.rows.some((r) => cell(r, cols.cavity) === from.cavity && destLabel(r, cols) === labelOf(to)),
  );

/** The other end of the wire of a row, when that is a pin with a table. */
export function farEnd(tables: readonly CavityTable[], { ct, row }: PinRow): PinRow | null {
  const dest = resolveDest(row, ct.cols);
  return dest && endRow(tables, dest, { connector: ct.owner, cavity: cell(row, ct.cols.cavity) });
}

/**
 * Whether the two ends of a wire give different lengths. It has none then, and only
 * typing one settles which: a change of something else must not leave one of the two.
 */
export function inDoubt(doc: HarnessDoc, a: PinRow, b: PinRow): boolean {
  const [x, y] = [cell(a.row, a.ct.cols.length), cell(b.row, b.ct.cols.length)];
  return (
    !isBlankCell(x) && !isBlankCell(y) && !sameLength(x, y) && !crossesJoint(doc, a.ct.owner, b.ct.owner)
  );
}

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

/** What a row said of its wire before a change. */
interface Said extends PinRow {
  cavity: string;
  to: string;
  measured: string;
  /** its other end, unless a joint makes that a wire of its own */
  far: PinRow | null;
  doubted: boolean;
}

function whatIsSaid(doc: HarnessDoc, of: readonly Table[]): Said[] {
  const tables = cavityTables(doc);
  return tables
    .filter((ct) => of.includes(ct.table))
    .flatMap((ct) =>
      ct.table.rows.map((row) => {
        const near = { ct, row };
        const far = farEnd(tables, near);
        return {
          ...near,
          cavity: cell(row, ct.cols.cavity),
          to: destLabel(row, ct.cols),
          measured: measuredTo(row, ct.cols),
          far: far && !crossesJoint(doc, ct.owner, far.ct.owner) ? far : null,
          doubted: !!far && inDoubt(doc, near, far),
        };
      }),
    );
}

/**
 * Runs a change to whole tables or to the connectors they belong to, and forgets
 * the lengths that are no longer true after it: those of a row that has another
 * connector at either end now, and those at the far end of a wire that is gone from
 * the table. Two ends that disagreed are not settled by one of them going. True
 * when there were any.
 */
export function changeTables(doc: HarnessDoc, tables: readonly Table[], change: () => void): boolean {
  const before = whatIsSaid(doc, tables);
  change();
  const now = new Map(cavityTables(doc).map((ct) => [ct.table, ct]));
  let lost = false;
  const forget = ({ ct, row }: PinRow): void => {
    // a pin table left with no connector is in no list, and would take its lengths to the next one
    const at = now.get(ct.table) ?? (doc.tables.includes(ct.table) && isCavityTable(ct.table) ? ct : null);
    if (at?.table.rows.includes(row) && dropLength(at, row)) lost = true;
  };
  for (const said of before) {
    const { ct: was, row, cavity, to, measured, far, doubted } = said;
    const ct = now.get(was.table);
    const own = !!ct && keepsLength(was.owner, ct.owner);
    const along = own && ct.table.rows.includes(row) && keepsLength(measured, measuredTo(row, ct.cols));
    if (!along) forget(said);
    if (!far) continue;

    const kept = own
      ? ct.table.rows.find((r) => cell(r, ct.cols.cavity) === cavity && destLabel(r, ct.cols) === to)
      : undefined;
    // with its table gone, a wire is still there when its other end says so
    const other = now.get(far.ct.table);
    const stays = kept || along || (!ct && other && destLabel(far.row, other.cols));
    // a table with no Length column has nothing to say about it
    const says = kept && (ct?.cols.length === undefined || !isBlankCell(cell(kept, ct.cols.length)));
    if (doubted && !says) forget(said);
    if (!stays || (doubted && !says)) forget(far);
  }
  return lost;
}
