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
  ownerName,
  resolveDest,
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
 * The pins whose wire ends in a row that does not say so, as when a wire is only
 * written at its other end. A length in such a row is that of their wire. A row that
 * names the connector and no pin has one of its own, unless the other end gives it too.
 */
export function arrivals(tables: readonly CavityTable[], { ct, row }: PinRow): Place[] {
  const pin = { connector: ct.owner, cavity: cell(row, ct.cols.cavity) };
  if (!pin.cavity || resolveDest(row, ct.cols)) return [];
  const named = destLabel(row, ct.cols);
  return tables
    .filter(({ owner }) => !named || owner === named)
    .flatMap(({ table, cols, owner }) =>
      table.rows
        .filter((r) => destLabel(r, cols) === labelOf(pin) && !(named && isBlankCell(cell(r, cols.length))))
        .map((r) => ({ connector: owner, cavity: cell(r, cols.cavity) })),
    )
    .filter((from) => endRow(tables, pin, from)?.row === row);
}

/**
 * Whether a row that goes to `to` now may still be the end of a wire from one of these
 * pins: it says nothing, or that pin, or only its connector.
 */
export const isEndOf = (from: readonly Place[], to: string): boolean =>
  !from.length || !to || from.some((pin) => to === labelOf(pin) || to === pin.connector);

/** Whether a row of the pin `from` has a wire to `to`. */
export const hasWireTo = (tables: readonly CavityTable[], from: Destination, to: Destination): boolean =>
  tables.some(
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
  from: Place[];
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
          from: isBlankCell(cell(row, ct.cols.length)) ? [] : arrivals(tables, near),
        };
      }),
    );
}

/**
 * Runs a change to whole tables or to the connectors they belong to, and forgets the
 * lengths that are no longer sure after it. A row keeps its own while it is the same
 * pin with a wire to the same connector. The far end keeps its own while this one
 * goes there, or when the table no longer says where its wires go and the far row
 * does. Two ends that disagreed are not settled by one of them going. True when any
 * length was forgotten.
 */
export function changeTables(doc: HarnessDoc, tables: readonly Table[], change: () => void): boolean {
  const before = whatIsSaid(doc, tables);
  change();
  const now = new Map(cavityTables(doc).map((ct) => [ct.table, ct]));
  let lost = false;
  // the columns are read again: they may have moved, or no longer be those of a pin table
  const forget = ({ ct: { table }, row }: PinRow): void => {
    if (!doc.tables.includes(table) || !table.rows.includes(row)) return;
    if (dropLength({ cols: tableColumns(table) }, row)) lost = true;
  };
  for (const said of before) {
    const { row, cavity, to, measured, far, doubted, from } = said;
    const { table, owner } = said.ct;
    const own = ownerName(doc, table) === owner;
    const ct = own ? now.get(table) : undefined;
    const same =
      !!ct &&
      table.rows.includes(row) &&
      cell(row, ct.cols.cavity) === cavity &&
      keepsLength(measured, measuredTo(row, ct.cols)) &&
      isEndOf(from, destLabel(row, ct.cols));
    if (!same) forget(said);
    if (!far) continue;

    const wire = ct?.table.rows.find(
      (r) => cell(r, ct.cols.cavity) === cavity && destLabel(r, ct.cols) === to,
    );
    const silent = own && !ct && !!destLabel(far.row, tableColumns(far.ct.table));
    // with no Length column a table has nothing to say about one, and the other end stands
    const settled =
      !doubted ||
      (!!ct && !!wire && (ct.cols.length === undefined || !isBlankCell(cell(wire, ct.cols.length))));
    if (!settled) forget(said);
    if (!settled || !(wire ?? (same || silent))) forget(far);
  }
  return lost;
}
