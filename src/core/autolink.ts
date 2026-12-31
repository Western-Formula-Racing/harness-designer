import { defaultSize } from "./filldefaults";
import { rowNet } from "./netgraph";
import { applyWireDefaults } from "./defaults";
import { columnUnit, sameSize, sizeAcross, wireUnitOf } from "./wiresize";
import {
  cavityTables,
  cell,
  destLabel,
  isAutoLinkEnabled,
  isBlankCell,
  resolveDest,
  rowDest,
  rowTowards,
  tableColumns,
  writeDest,
  type CavityTable,
} from "./cavity";
import { fixedType } from "./fixedpins";
import { fillLength, matchLength } from "./lengthrule";
import type { HarnessDoc, Table, WireUnit } from "./types";

/**
 * Automatic mutual linking between cavity tables.
 *
 * Filling cavity 1 of C1 with destination C3 pin 3 fills cavity 3 of C3 with
 * destination C1 pin 1 and with the same wire properties (colour, section and type).
 * There is only one wire: the two tables describe its two ends, and keeping
 * them in step by hand is the work this function removes.
 *
 * Two principles drive the implementation:
 * 1. data the user already entered is never overwritten with something else: if
 *    the target cavity points elsewhere a conflict is reported and nothing is
 *    touched, because silently losing a link is worse than not creating one;
 * 2. a table with tracking disabled neither writes nor is written to: it stays
 *    an isolated note.
 */

export type AutoLinkStatus =
  /** the target cavity was filled in */
  | "linked"
  /** the link already existed: wire properties were brought in step */
  | "already"
  /** the link already existed and colour, section, type or length were updated at the other end */
  | "updated"
  /** the target cavity points at another connector or a splice: left untouched */
  | "conflict"
  /** the row states no usable destination */
  | "no-destination"
  /** the source table has tracking disabled */
  | "source-disabled"
  /** the target table has tracking disabled */
  | "target-disabled"
  /** the sheet has no cavity table for the target connector */
  | "no-target-table"
  /** the type of the target connector has no such cavity: no row is made up for it */
  | "no-target-pin"
  /** the source table cannot be traced back to a connector */
  | "no-owner";

export interface AutoLinkResult {
  status: AutoLinkStatus;
  /** source connector and source cavity */
  from?: string;
  /** requested destination, in readable form ("C3.3") */
  to?: string;
  /** id of the table that was changed */
  targetTableId?: string;
  /** destination already in place that prevented the link */
  conflictWith?: string;
  /** true if the target cavity had no row and one was added */
  rowCreated?: boolean;
  /** properties brought in step at the other end, to report back to the user */
  updatedFields?: LinkedField[];
}

export type LinkedField = "color" | "section" | "type" | "length";

const label = (connector: string, cavity: string): string => `${connector}.${cavity}`;

/** Minimum width so that every recognized column can be written to. */
function padRow(row: string[], width: number): string[] {
  while (row.length < width) row.push("");
  return row;
}

const tableWidth = (table: Table): number =>
  Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length), 1);

/**
 * Inserts a row for a missing cavity while keeping numeric order, so the table
 * does not fall out of sequence when pins are filled in at random.
 */
export function insertCavityRow(target: CavityTable, cavity: string): string[] {
  const row = padRow([], tableWidth(target.table));
  row[target.cols.cavity] = cavity;
  target.table.rows.splice(newCavityIndex(target, cavity), 0, row);
  return row;
}

/** Where the row of a cavity the table does not have yet belongs. */
export function newCavityIndex(target: CavityTable, cavity: string): number {
  const asNumber = Number.parseInt(cavity, 10);
  const index = target.table.rows.findIndex((r) => {
    const value = Number.parseInt(cell(r, target.cols.cavity), 10);
    return Number.isFinite(value) && value > asNumber;
  });
  return index >= 0 ? index : target.table.rows.length;
}

/**
 * Brings one wire property in step at the other end.
 *
 * With `overwrite` false only empty cells are filled; with `overwrite` true the
 * source value wins. The distinction matters: until both ends confirm the link,
 * data the user already wrote is left alone; once both ends do declare
 * themselves linked they describe the same physical wire, which has a single
 * colour and a single section, and the latest edit is the right one.
 *
 * Returns true if anything changed.
 */
function alignField(
  from: string[],
  to: string[],
  sourceCol: number | undefined,
  targetCol: number | undefined,
  overwrite: boolean,
  size?: { from: string | undefined; to: string | undefined; unit: WireUnit },
): boolean {
  if (sourceCol === undefined || targetCol === undefined) return false;
  const value = cell(from, sourceCol);
  if (!value) return false;
  const current = cell(to, targetCol);
  // a size is the same one however each column writes it: "1.5" under
  // "Section (mm²)" is "1.5 mm²" under "Section"
  const same = size
    ? sameSize(value, columnUnit(size.from, size.unit), current, columnUnit(size.to, size.unit))
    : current === value;
  if (same) return false;
  if (!overwrite && !isBlankCell(current)) return false;
  padRow(to, targetCol + 1);
  to[targetCol] = size ? sizeAcross(value, size.from, size.to, size.unit) : value;
  return true;
}

/**
 * What linking does about the lengths of the two ends. Unlike a colour, one is
 * never settled by an edit of something else: ends that disagree are left for the check.
 */
export type LengthLink =
  /** an end that has none takes the other's */
  | "fill"
  /** the length was just typed in this row: the other end gets it, or loses its own when it was emptied */
  | "typed"
  /** a wire that was there was sent here, so a length waiting on the pin was not typed for it */
  | "give"
  /** the same, and it lost its own by that: one waiting on the pin goes too, or it would be taken for its own */
  | "none"
  /** neither end is touched */
  | "leave";

const headingOf = (ct: CavityTable, col: number | undefined): string | undefined =>
  col === undefined ? undefined : ct.table.head?.[col];

/**
 * Applies mutual linking for one row. Mutates the document, so it must be
 * called from inside a store edit.
 */
export function autoLinkRow(
  doc: HarnessDoc,
  tableId: string,
  rowIndex: number,
  lengths: LengthLink = "fill",
): AutoLinkResult {
  const tables = cavityTables(doc);
  const source = tables.find((c) => c.table.id === tableId);
  if (!source) return { status: "no-owner" };
  if (!isAutoLinkEnabled(source.table)) return { status: "source-disabled" };

  const row = source.table.rows[rowIndex];
  if (!row) return { status: "no-destination" };

  const cavity = cell(row, source.cols.cavity);
  const dest = resolveDest(row, source.cols);
  if (!cavity || !dest) return { status: "no-destination" };

  const from = label(source.owner, cavity);
  const to = label(dest.connector, dest.cavity);

  const target = tables.find((c) => c.owner === dest.connector);
  if (!target) return { status: "no-target-table", from, to };
  if (target.table.id === source.table.id) return { status: "no-destination", from, to };
  if (!isAutoLinkEnabled(target.table)) return { status: "target-disabled", from, to };

  let created = false;
  let targetRow = rowTowards(target, dest.cavity, { connector: source.owner, cavity });
  if (!targetRow) {
    const type = fixedType(target.table);
    if (type && !type.labels.includes(dest.cavity)) return { status: "no-target-pin", from, to };
    targetRow = insertCavityRow(target, dest.cavity);
    created = true;
  }

  const existing = rowDest(targetRow, target.cols);
  // the source's own name with no cavity is this link half written, and is completed
  const elsewhere =
    existing.kind === "cavity"
      ? existing.connector !== source.owner || existing.cavity !== cavity
      : existing.kind === "name" && existing.name !== source.owner;
  if (elsewhere) {
    return {
      status: "conflict",
      from,
      to,
      targetTableId: target.table.id,
      conflictWith: destLabel(targetRow, target.cols),
    };
  }

  // link confirmed by both ends: from here on they describe the same wire
  const already = existing.kind === "cavity";
  if (!already) writeDest(targetRow, target.cols, { connector: source.owner, cavity });

  const updatedFields: LinkedField[] = [];
  if (alignField(row, targetRow, source.cols.color, target.cols.color, already)) updatedFields.push("color");
  const sizes = {
    from: headingOf(source, source.cols.section),
    to: headingOf(target, target.cols.section),
    unit: wireUnitOf(doc),
  };
  if (alignField(row, targetRow, source.cols.section, target.cols.section, already, sizes)) {
    updatedFields.push("section");
  }
  if (alignField(row, targetRow, source.cols.type, target.cols.type, already)) updatedFields.push("type");
  const [near, far] = [
    { ct: source, row },
    { ct: target, row: targetRow },
  ];
  const over = lengths === "typed" || (lengths === "none" && existing.kind === "none");
  const given = over ? matchLength : fillLength;
  if (lengths !== "leave" && given(doc, near, far)) updatedFields.push("length");
  // measured before the wire was joined up, it may have been written at the far end
  if (!already && lengths === "fill") fillLength(doc, far, near);
  // function is a description, not a physical property: never overwritten
  alignField(row, targetRow, source.cols.func, target.cols.func, false);

  const changed = already && updatedFields.length > 0;
  return {
    status: changed ? "updated" : already ? "already" : "linked",
    from,
    to,
    targetTableId: target.table.id,
    ...(created ? { rowCreated: true } : {}),
    ...(updatedFields.length ? { updatedFields } : {}),
  };
}

/**
 * Realigns the whole document. Useful after a CSV import, or when tracking is
 * switched back on for a table that fell behind.
 */
export function autoLinkAll(doc: HarnessDoc): AutoLinkResult[] {
  const results: AutoLinkResult[] = [];
  for (const { table } of cavityTables(doc)) {
    if (!isAutoLinkEnabled(table)) continue;
    // length is read on every pass: a row can be born during the loop
    for (let i = 0; i < table.rows.length; i++) {
      const result = autoLinkRow(doc, table.id, i);
      if (result.status === "linked" || result.status === "updated" || result.status === "conflict") {
        results.push(result);
      }
    }
  }
  return results;
}

/**
 * True if the given row holds a wire: to a cavity, or to a splice or a ring by
 * its name alone. The bare name of a connector that has a cavity table is a
 * destination still waiting for its pin.
 */
export function rowHasDestination(doc: HarnessDoc, table: Table, rowIndex: number): boolean {
  const cols = tableColumns(table);
  const row = table.rows[rowIndex];
  if (!cell(row, cols.cavity)) return false;
  const dest = rowDest(row, cols);
  if (dest.kind !== "name") return dest.kind === "cavity";
  return !cavityTables(doc).some((ct) => ct.owner === dest.name);
}

/**
 * Gives the wire a row has just been given its starting colour, size and type,
 * from the drawing's defaults. Called where a wire is born, once the link is
 * made: a destination typed into an empty cell.
 * Mutates the document, so it must be called from inside a store edit.
 */
export function applyBirthDefaults(doc: HarnessDoc, tableId: string, rowIndex: number): void {
  const tables = cavityTables(doc);
  const source = tables.find((c) => c.table.id === tableId);
  const row = source?.table.rows[rowIndex];
  if (!source || !row) return;
  const size = defaultSize(doc, rowNet(row, source.cols.net));
  if (!doc.defaults && !size) return;
  const dest = resolveDest(row, source.cols);
  const target = dest ? tables.find((c) => c.owner === dest.connector) : undefined;
  const cavity = cell(row, source.cols.cavity);
  const farRow =
    dest && target ? rowTowards(target, dest.cavity, { connector: source.owner, cavity }) : undefined;
  applyWireDefaults(
    { row, cols: source.cols, head: source.table.head },
    target && farRow ? { row: farRow, cols: target.cols, head: target.table.head } : null,
    { color: "", ...doc.defaults, size },
    wireUnitOf(doc),
  );
}
