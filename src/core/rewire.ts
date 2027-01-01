import { applyBirthDefaults, autoLinkRow, insertCavityRow } from "./autolink";
import { wireColorKey } from "./colors";
import { lineSpliceOfTable, rejoinTrunk } from "./cansplice";
import { findNode, findSegment, isLineSplice, isSpliceNode, nodeForTable } from "./doc";
import {
  DEST_RE,
  cavityTables,
  cell,
  destLabel,
  isBlankCell,
  resolveDest,
  rowForWire,
  writeDest,
  type CavityTable,
} from "./cavity";
import { deleteEntity, nextSpliceName } from "./graphedit";
import { uid } from "./ids";
import { changeTables, endRow, farEnd, keepsLength, type PinRow } from "./lengthrule";
import { syncNets } from "./nets";
import { crossesJoint, findPath, namedNodes, pathNodes } from "./routing";
import { drawStub, junctionSite, splitForSplice } from "./spliceplace";
import type { SplicePlacement, SpliceSite } from "./spliceplace";
import { dropLength, sameLength, startsWithName } from "./wirelengths";
import type { HarnessDoc, HNode, WireUnit } from "./types";
import { wireKey } from "./wirekey";
import { columnUnit, sameSize, sizeAcross, sizeForCell, wireUnitOf } from "./wiresize";

/**
 * Connecting and re-connecting wires.
 *
 * A wire is not stored: it is what the cavity tables at its two ends say about
 * each other, so making one, or moving one end of it, is editing those rows.
 * What lives here is the part of that which is bookkeeping, so that dragging an
 * end across the schematic does exactly what retyping it in the tables would
 * have done, including the far end filling itself in, through the same mutual
 * linking, and the colour, size and type going with the wire rather than
 * staying behind on the cavity it left.
 *
 * Every refusal is decided before anything is written, so a move that cannot
 * happen leaves the drawing as it was.
 */

/** One end of a wire: a cavity (`C3.2`), or a connector or splice with none (`S1`). */
export interface End {
  connector: string;
  cavity?: string;
}

const NAME_RE = /^[A-Za-z0-9_+-]+$/;

export function parseEnd(label: string): End | null {
  const text = label.trim();
  const m = DEST_RE.exec(text);
  if (m?.[1] && m[2]) return { connector: m[1], cavity: m[2] };
  return NAME_RE.test(text) ? { connector: text } : null;
}

export const endLabel = (end: End): string => (end.cavity ? `${end.connector}.${end.cavity}` : end.connector);

export type RewireOutcome =
  /** `unmeasured`: the wire had a length, which is not that of the wire it is now */
  | { ok: true; unmeasured?: boolean }
  /** the cavity asked for, or the one at `at`, already has a wire, going to `other` */
  | { ok: false; reason: "occupied"; other: string; at?: string }
  /** a wire from a connector to itself is not a wire */
  | { ok: false; reason: "same-connector" }
  /** the end is dropped where it already was */
  | { ok: false; reason: "unchanged" }
  /** neither end has a cavity table to keep the wire in */
  | { ok: false; reason: "no-table" }
  | { ok: false; reason: "no-end" };

const PROPS = ["color", "section", "type", "cable", "length"] as const;
type Prop = (typeof PROPS)[number];
/** What two cavities can be made to agree about whichever wire it is. */
const DETAILS = PROPS.filter((prop) => prop !== "length");

interface Found extends PinRow {
  index: number;
}

const width = (ct: CavityTable): number =>
  Math.max(ct.table.head?.length ?? 0, ...ct.table.rows.map((r) => r.length), 1);

/** The very row a wire starts from, for a cavity that has more than one. */
export interface RowAt {
  tableId: string;
  row: number;
}

/**
 * The row of a cavity, if its connector has a table and the table has the
 * cavity. A cavity with two wires in it has two rows: `other` says which wire
 * is meant, and without one, or with none matching, a free row is taken before
 * one that has a wire already.
 */
function rowOf(tables: readonly CavityTable[], end: End, other?: End | null): Found | null {
  if (!end.cavity) return null;
  for (const ct of tables) {
    if (ct.owner !== end.connector) continue;
    const row = rowForWire(ct, end.cavity, other ? endLabel(other) : undefined);
    if (row) return { ct, index: ct.table.rows.indexOf(row), row };
  }
  return null;
}

/** The row of the wire between two ends, at the first of them. One with a different wire is not it. */
function rowOfWire(tables: readonly CavityTable[], end: End, other: End): Found | null {
  const at = endRow(tables, end, other);
  return at && { ...at, index: at.ct.table.rows.indexOf(at.row) };
}

/** The row somebody pointed at, as long as it is still a row of that cavity. */
function rowAt(tables: readonly CavityTable[], end: End, at: RowAt): Found | null {
  const ct = tables.find((c) => c.table.id === at.tableId);
  const row = ct?.table.rows[at.row];
  if (!ct || !row || ct.owner !== end.connector || cell(row, ct.cols.cavity) !== end.cavity) return null;
  return { ct, index: at.row, row };
}

/** The row of a cavity for the wire to `other`, adding it to the table when the table lacks it. */
function rowOrNew(tables: readonly CavityTable[], end: End, other: End): Found | null {
  const found = rowOf(tables, end, other);
  if (found || !end.cavity) return found;
  const ct = tables.find((c) => c.owner === end.connector);
  if (!ct) return null;
  const row = insertCavityRow(ct, end.cavity);
  return { ct, index: ct.table.rows.indexOf(row), row };
}

/** Whether a cavity has a table to be written in. */
const hasTable = (tables: readonly CavityTable[], end: End): boolean =>
  !!end.cavity && tables.some((c) => c.owner === end.connector);

/** Where a row sends its wire, as written: `C3.2`, a bare `S1`, or nothing. */
const destText = (f: PinRow): string => destLabel(f.row, f.ct.cols);

function writeEnd(f: Found, to: End): void {
  const { cols } = f.ct;
  if (to.cavity) {
    writeDest(f.row, cols, { connector: to.connector, cavity: to.cavity });
    return;
  }
  while (f.row.length < Math.max(cols.dest, cols.destPin ?? 0) + 1) f.row.push("");
  f.row[cols.dest] = to.connector;
  if (cols.destPin !== undefined) f.row[cols.destPin] = "";
}

/**
 * Lets go of the wire a row has. The colour and size go too unless
 * `keepDetails`: they belong to the wire when it is moved, and stay with the
 * cavity when the wire is taken out, so putting a wire back finds them there.
 * True when it had a length.
 */
function clearEnd(f: PinRow, keepDetails = false): boolean {
  const { cols } = f.ct;
  while (f.row.length < width(f.ct)) f.row.push("");
  f.row[cols.dest] = "";
  if (cols.destPin !== undefined) f.row[cols.destPin] = "";
  // a cable is where the wire runs and not what the cavity is like: the next
  // wire put here may go somewhere the cable does not
  if (cols.cable !== undefined) f.row[cols.cable] = "";
  // nor is it as long
  const measured = dropLength(f.ct, f.row);
  for (const prop of keepDetails ? [] : DETAILS) {
    const col = cols[prop];
    if (col !== undefined) f.row[col] = "";
  }
  return measured;
}

/**
 * Lets go of a wire that is gone at one of its ends. An end that does not `say` where the
 * wire goes had it all the same, and maybe its length. True when only that went.
 */
function letGo(at: PinRow, says: boolean): boolean {
  if (!says) return dropLength(at.ct, at.row);
  clearEnd(at, true);
  return false;
}

/**
 * Makes everything that goes to a place let go of it: the rows whose text `names` it, and the other
 * ends of the wires of its `own` rows. True when a row that does not `say` it goes there lost a length.
 */
function letGoOf(
  tables: readonly CavityTable[],
  own: (at: PinRow) => boolean,
  says: (dest: string) => boolean,
  names = says,
): boolean {
  const rows = tables.flatMap((ct) => ct.table.rows.map((row): PinRow => ({ ct, row })));
  // found while the rows still say which end belongs to which wire
  const far = rows.filter(own).flatMap((at) => farEnd(tables, at) ?? []);
  const ends = [...rows.filter((at) => !own(at) && names(destText(at))), ...far];
  return ends.map((at) => letGo(at, says(destText(at)))).some(Boolean);
}

/** The heading of a row's Section column, which says what unit a bare size there is in. */
const sizeHeading = (f: Found | null): string | undefined => {
  const col = f?.ct.cols.section;
  return col === undefined ? undefined : f?.ct.table.head?.[col];
};

/**
 * A wire detail as `f`'s table writes it, read from the row it comes from: a
 * size goes from the way one column writes it to the way the other does.
 */
const carried = (f: Found, prop: Prop, { value, from }: Detail, unit: WireUnit): string =>
  prop === "section" ? sizeAcross(value, sizeHeading(from), sizeHeading(f), unit) : value;

/** Gives the loser the details the winner has, wherever the winner has one. */
function adopt(winner: Found, loser: Found, unit: WireUnit, props: readonly Prop[]): void {
  for (const prop of props) {
    const to = loser.ct.cols[prop];
    const value = cell(winner.row, winner.ct.cols[prop]);
    if (to === undefined || isBlankCell(value)) continue;
    while (loser.row.length <= to) loser.row.push("");
    loser.row[to] = carried(loser, prop, { value, from: winner }, unit);
  }
}

/**
 * Which cavity's colour and size a wire takes when the two it joins disagree:
 * `start` is the cavity the wire comes from, `target` the one it is dropped on.
 */
export type Prefer = "start" | "target";

/** What is being done to a wire: one of its ends is moved, or a new wire starts at a cavity. */
export type WireOp =
  { kind: "move"; ends: readonly [string, string]; moving: 0 | 1 } | { kind: "new"; from: string };

export interface DetailDifference {
  /** the column's heading, as the start's table writes it */
  label: string;
  start: string;
  target: string;
}

/** Two cavities about to share a wire that they describe differently. */
export interface DetailsConflict {
  start: string;
  target: string;
  differences: DetailDifference[];
}

/** The same text once spelled the way the tables vary it: case, spaces, a decimal comma. */
const plain = (v: string): string => v.trim().toLowerCase().replace(/\s+/g, " ").replace(/,/g, ".");

function sameDetail(prop: Prop, a: string, b: string): boolean {
  if (prop === "color") {
    const ka = wireColorKey(a);
    const kb = wireColorKey(b);
    if (ka && kb) return ka === kb;
  }
  if (prop === "length") return sameLength(a, b);
  return plain(a) === plain(b);
}

/** The end that stays and the end that is let go, for an operation; the latter only when a wire is moved. */
function endsOfOp(op: WireOp): { kept: End | null; old: End | null } {
  if (op.kind === "new") return { kept: parseEnd(op.from), old: null };
  return { kept: parseEnd(op.ends[op.moving === 0 ? 1 : 0]), old: parseEnd(op.ends[op.moving]) };
}

/** One of the wire's details, and the row it was read from. */
interface Detail {
  value: string;
  from: Found | null;
}

const NO_DETAIL: Detail = { value: "", from: null };

/**
 * The colour and size the wire has: those of the end that stays, or of the one it leaves if that has none.
 * The length is the one it brings to `target`: none to another connector, and across a joint only what
 * the end that is moved says of its own wire.
 */
function wireDetails(
  doc: HarnessDoc,
  tables: readonly CavityTable[],
  kept: End,
  old: End | null,
  target: End,
  fk = rowOf(tables, kept, old),
): Record<Prop, Detail> {
  const fo = old ? rowOfWire(tables, old, kept) : null;
  const out = {} as Record<Prop, Detail>;
  for (const prop of PROPS) {
    const own = fk ? cell(fk.row, fk.ct.cols[prop]) : "";
    const left = fo ? cell(fo.row, fo.ct.cols[prop]) : "";
    out[prop] = !isBlankCell(own)
      ? { value: own, from: fk }
      : !isBlankCell(left)
        ? { value: left, from: fo }
        : NO_DETAIL;
  }
  const said = lengthAt(fk, fo);
  out.length = isBlankCell(said.value) ? lengthAt(fo, fk) : said;
  if (!out.length.value) return out;
  if (old && !keepsLength(old.connector, target.connector)) out.length = NO_DETAIL;
  else if (crossesJoint(doc, kept.connector, target.connector))
    out.length = { value: cell(fo?.row, fo?.ct.cols.length), from: fo };
  return out;
}

/** The unit a bare size in a row's Section column is in. */
const sizeUnitOf = (f: Found | null, unit: WireUnit): WireUnit => columnUnit(sizeHeading(f), unit);

/**
 * What the wire and the cavity it is dropped on disagree about, or null when
 * they agree or one of them has nothing to say. A blank is not a disagreement:
 * it takes what the other has, as it always did. `at` is the row of the end that stays.
 */
export function detailsConflict(doc: HarnessDoc, op: WireOp, to: string, at?: RowAt): DetailsConflict | null {
  const { kept, old } = endsOfOp(op);
  const target = parseEnd(to);
  if (!kept || !target?.cavity) return null;
  const tables = cavityTables(doc);
  const ft = rowOf(tables, target, kept);
  if (!ft) return null;
  const own = at ? rowAt(tables, kept, at) : rowOf(tables, kept, old);
  const mine = wireDetails(doc, tables, kept, old, target, own);
  const fk = own ?? (old ? rowOfWire(tables, old, kept) : null);
  const unit = wireUnitOf(doc);
  const differences: DetailDifference[] = [];
  for (const prop of PROPS) {
    const col = ft.ct.cols[prop];
    const theirs = cell(ft.row, col);
    const { value, from } = mine[prop];
    if (isBlankCell(value) || isBlankCell(theirs)) continue;
    const same =
      prop === "section"
        ? sameSize(value, sizeUnitOf(from, unit), theirs, sizeUnitOf(ft, unit))
        : sameDetail(prop, value, theirs);
    if (same) continue;
    const heading = fk?.ct.cols[prop] === undefined ? undefined : fk.ct.table.head?.[fk.ct.cols[prop]];
    // two sizes are shown each with its unit and a point, as the check shows them
    const shown = (text: string, f: Found | null): string =>
      prop === "section" ? sizeForCell(text, sizeUnitOf(f, unit), undefined) : text;
    differences.push({
      label: heading ?? ft.ct.table.head?.[col ?? 0] ?? prop,
      start: shown(value, from),
      target: shown(theirs, ft),
    });
  }
  return differences.length ? { start: endLabel(kept), target: endLabel(target), differences } : null;
}

/** Puts a wire property in a row that has nothing there yet, a dash included. */
function fill(f: Found, prop: Prop, detail: Detail, unit: WireUnit): void {
  const col = f.ct.cols[prop];
  if (col === undefined || !detail.value || !isBlankCell(cell(f.row, col))) return;
  while (f.row.length <= col) f.row.push("");
  f.row[col] = carried(f, prop, detail, unit);
}

/** Puts a wire property in a row, over whatever it said; a value with nothing in it changes nothing. */
function overwrite(f: Found, prop: Prop, detail: Detail, unit: WireUnit): void {
  const col = f.ct.cols[prop];
  if (col === undefined || isBlankCell(detail.value)) return;
  while (f.row.length <= col) f.row.push("");
  f.row[col] = carried(f, prop, detail, unit);
}

/** A row that already has a wire, to somewhere other than `other`. */
function occupant(f: Found | null, other: End): string | null {
  if (!f) return null;
  const dest = destText(f);
  return dest && dest !== endLabel(other) ? dest : null;
}

/**
 * Refuses to move a wire whose kept end has no row for it: one written only at the
 * end it leaves, in a pin whose own row has a different wire, which would be lost.
 */
function keptElsewhere(fk: Found | null, kept: End, old: End): RewireOutcome | null {
  const other = occupant(fk, old);
  return other ? { ok: false, reason: "occupied", at: endLabel(kept), other } : null;
}

/**
 * A cavity that some other cavity already sends its wire to, though none of its
 * own rows says so (a wire written on one side only). Returns that other cavity.
 * One that a row does answer is the other wire of a cavity with two, and leaves
 * the free row free.
 */
export function pointedAt(tables: readonly CavityTable[], end: End, besides: End): string | null {
  if (!end.cavity) return null;
  const answered = new Set(
    tables
      .filter((ct) => ct.owner === end.connector)
      .flatMap((ct) =>
        ct.table.rows
          .filter((row) => cell(row, ct.cols.cavity) === end.cavity)
          .map((row) => destLabel(row, ct.cols)),
      ),
  );
  for (const ct of tables) {
    for (const row of ct.table.rows) {
      const dest = resolveDest(row, ct.cols);
      if (dest?.connector !== end.connector || dest.cavity !== end.cavity) continue;
      const from = `${ct.owner}.${cell(row, ct.cols.cavity)}`;
      if (from !== endLabel(besides) && !answered.has(from)) return from;
    }
  }
  return null;
}

/** What stands in the way of a wire between two cavities: another wire at either end, written on either side. */
function wireInTheWay(tables: readonly CavityTable[], a: End, b: End, at?: RowAt): string | null {
  const own = at ? rowAt(tables, a, at) : rowOf(tables, a, b);
  // another row of the cavity has this very wire: written twice it would still be one wire
  const between = at ? rowOf(tables, a, b) : own;
  if (own && between && between.row !== own.row && destText(between) === endLabel(b)) return endLabel(a);
  return (
    occupant(own, b) ?? occupant(rowOf(tables, b, a), a) ?? pointedAt(tables, a, b) ?? pointedAt(tables, b, a)
  );
}

type Refusal = Extract<RewireOutcome, { ok: false }>;

/** Writes a new wire at both of its ends, for its net and the defaults to be brought in step after. */
function writeWire(
  doc: HarnessDoc,
  from: string,
  to: string,
  at?: RowAt,
): Refusal | { ok: true; written: Found } {
  const a = parseEnd(from);
  const b = parseEnd(to);
  if (!a || !b) return { ok: false, reason: "no-end" };
  if (a.connector === b.connector) return { ok: false, reason: "same-connector" };

  const tables = cavityTables(doc);
  const chosen = at ? rowAt(tables, a, at) : null;
  if (at && !chosen) return { ok: false, reason: "no-end" };
  const busy = wireInTheWay(tables, a, b, at);
  if (busy) return { ok: false, reason: "occupied", other: busy };
  if (!hasTable(tables, a) && !hasTable(tables, b)) return { ok: false, reason: "no-table" };

  // the end that has a table is the one the wire is written on; the far end is
  // filled in by mutual linking, the way it would be had it been typed
  const [near, far] = hasTable(tables, a) ? [a, b] : [b, a];
  const row = chosen ?? rowOrNew(tables, near, far);
  if (!row) return { ok: false, reason: "no-table" };
  writeEnd(row, far);
  autoLinkRow(doc, row.ct.table.id, row.index);
  return { ok: true, written: row };
}

/**
 * Makes a wire between two ends that have none. Mutates the document, so it has
 * to be called from inside a store edit. `at` is the row of `from` to write it in,
 * when its cavity has several and one of them was chosen.
 */
export function connectEnds(
  doc: HarnessDoc,
  from: string,
  to: string,
  prefer?: Prefer,
  at?: RowAt,
): RewireOutcome {
  const made = writeWire(doc, from, to, at);
  if (!made.ok) return made;
  finishWires(doc, [made.written]);
  const start = parseEnd(from);
  const target = parseEnd(to);
  if (prefer && start && target) settle(doc, start, target, prefer);
  return { ok: true };
}

/**
 * Makes several new wires, and returns how many were not refused. In a drawing
 * whose nets are in step, as an edit always leaves them, it gives what
 * `connectEnds` gives for each in turn when their rows are different ones on one
 * net: a wire then only changes its own two rows, so the nets are brought in step
 * once and not once for each wire.
 */
export function connectAll(
  doc: HarnessDoc,
  wires: readonly { from: string; to: string; at: RowAt }[],
): number {
  const written = wires.flatMap(({ from, to, at }) => {
    const made = writeWire(doc, from, to, at);
    return made.ok ? [made.written] : [];
  });
  if (written.length) finishWires(doc, written);
  return written.length;
}

function finishWires(doc: HarnessDoc, written: readonly Found[]): void {
  // on a net the wire has the net's colour, which comes before the drawing's own
  syncNets(doc);
  // a wire made here is a new wire: it starts from the defaults, at both ends
  for (const { ct, row } of written) applyBirthDefaults(doc, ct.table.id, ct.table.rows.indexOf(row));
}

/**
 * Makes the two cavities of a wire agree about it, the preferred one's details winning. The length
 * goes over another one only, since that was asked about, in a row that has the wire and when no
 * joint makes it two.
 */
function settle(doc: HarnessDoc, start: End, target: End, prefer: Prefer, props?: readonly Prop[]): void {
  const tables = cavityTables(doc);
  const fs = rowOf(tables, start, target);
  const ft = rowOf(tables, target, start);
  if (!fs || !ft) return;
  const [winner, loser, from] = prefer === "start" ? [fs, ft, start] : [ft, fs, target];
  const asked = destText(loser) === endLabel(from) && !isBlankCell(cell(loser.row, loser.ct.cols.length));
  const shared = props ?? (asked && !crossesJoint(doc, start.connector, target.connector) ? PROPS : DETAILS);
  adopt(winner, loser, wireUnitOf(doc), shared);
}

/**
 * Takes a wire out: both cavities let go of it. Each end is cleared only if it
 * really points at the other, so a table that disagrees about the wire is not
 * made to lose a different one. What the cavity says about the wire (colour,
 * size, type, function, notes) stays, but not its length, so that putting the wire back, or another one
 * in its place, does not start from an empty row.
 *
 * Returns how many rows were cleared, zero when the tables hold no such wire.
 */
export function disconnectWire(doc: HarnessDoc, ends: readonly [string, string]): number {
  const a = parseEnd(ends[0]);
  const b = parseEnd(ends[1]);
  if (!a || !b) return 0;
  const tables = cavityTables(doc);
  const both = [
    { at: rowOfWire(tables, a, b), other: endLabel(b) },
    { at: rowOfWire(tables, b, a), other: endLabel(a) },
  ];
  const cleared = both.filter(({ at, other }) => at && destText(at) === other).length;
  for (const { at, other } of cleared ? both : []) if (at) letGo(at, destText(at) === other);
  return cleared;
}

/** A row that sends its wire to the connector, by cavity or by its bare name. */
const pointsAt = (dest: string, name: string): boolean => dest === name || dest.startsWith(`${name}.`);

/** How many wires touch a connector or splice: its own rows with a destination, and every row that goes to it. */
export function connectionCount(doc: HarnessDoc, name: string): number {
  const wires = new Set<string>();
  for (const ct of cavityTables(doc)) {
    ct.table.rows.forEach((row) => {
      const dest = destLabel(row, ct.cols);
      if (!dest || (ct.owner !== name && !pointsAt(dest, name))) return;
      wires.add(wireKey(`${ct.owner}.${cell(row, ct.cols.cavity)}`, dest));
    });
  }
  return wires.size;
}

/** What goes to each `NAME.cavity` without its own row having to say so, gathered once to ask about many pins. */
export interface Arrivals {
  /** the cavities whose rows send a wire there */
  wires: Map<string, string[]>;
  /** the cables with a shield grounded there */
  shields: Map<string, string[]>;
}

export function arrivals(doc: HarnessDoc, tables: readonly CavityTable[]): Arrivals {
  const found: Arrivals = { wires: new Map(), shields: new Map() };
  const add = (to: Map<string, string[]>, label: string, from: string): void => {
    const known = to.get(label);
    if (known) known.push(from);
    else to.set(label, [from]);
  };
  for (const { table, cols, owner } of tables) {
    for (const row of table.rows)
      add(found.wires, destLabel(row, cols), `${owner}.${cell(row, cols.cavity)}`);
  }
  for (const { name, grounds } of doc.cables ?? []) {
    for (const ground of grounds ?? []) add(found.shields, ground.to, name);
  }
  return found;
}

/**
 * Gives cavities of a connector other names, everywhere they are named: its own
 * rows, the wires that go to them, the net that starts at one and the shield
 * grounded to one. All at once, so that two names may be exchanged.
 */
export function renameCavities(doc: HarnessDoc, own: CavityTable, names: ReadonlyMap<string, string>): void {
  const connector = own.owner;
  const renamed = (label: string): string | undefined => {
    const end = parseEnd(label);
    const to = end?.connector === connector && end.cavity ? names.get(end.cavity) : undefined;
    return to && `${connector}.${to}`;
  };
  for (const ct of cavityTables(doc)) {
    ct.table.rows.forEach((row, index) => {
      const end = parseEnd(renamed(destLabel(row, ct.cols)) ?? "");
      if (end) writeEnd({ ct, index, row }, end);
    });
  }
  for (const row of own.table.rows) {
    row[own.cols.cavity] = names.get(cell(row, own.cols.cavity)) ?? row[own.cols.cavity] ?? "";
  }
  for (const net of doc.nets ?? []) if (net.from) net.from = renamed(net.from) ?? net.from;
  for (const { grounds } of doc.cables ?? []) {
    for (const ground of grounds ?? []) ground.to = renamed(ground.to) ?? ground.to;
  }
}

/**
 * Makes everything that goes to a cavity let go of it: the wires, whose cells
 * keep what they say about them but not the length, and a shield grounded
 * there, which is left grounded to nothing for the check to report.
 */
export function releaseCavity(doc: HarnessDoc, end: End): void {
  const label = endLabel(end);
  letGoOf(
    cavityTables(doc),
    ({ ct, row }) => ct.owner === end.connector && cell(row, ct.cols.cavity) === end.cavity,
    (dest) => dest === label,
  );
  for (const { grounds } of doc.cables ?? []) {
    for (const ground of grounds ?? []) if (ground.to === label) ground.to = "";
  }
}

export interface Removed {
  /** how many wires were disconnected */
  wires: number;
  /** the line a splice was put into was joined again, and a length typed for a piece of it is gone */
  unmeasured?: boolean;
  /** that line could not be joined again, so it ends on both sides of where the splice was */
  severed?: boolean;
  /** rows that stay as they were lost their length, measured from or to something that is gone */
  lengthsCleared?: boolean;
}

/**
 * Takes a connector, or a splice, out of the drawing: every other cavity that
 * went to it lets go of its wire, its own cavity table goes, and the node goes
 * from the sheet with the branches attached to it, which is what deleting it on the
 * sheet does. What those cavities say about their wires stays, as it does when
 * a wire is deleted. So does a text that says more than the name, such as `S1 → W1`,
 * but not the length that was measured to there.
 */
export function deleteConnector(doc: HarnessDoc, name: string, nodeId?: string): Removed {
  const wires = connectionCount(doc, name);
  const lineSplice = doc.nodes.some((n) => isLineSplice(n) && n.name.trim() === name);
  const joined = lineSplice ? rejoinTrunk(doc, name) : undefined;
  const tables = cavityTables(doc);
  const lengthsCleared = letGoOf(
    tables,
    ({ ct }) => ct.owner === name,
    (dest) => pointsAt(dest, name),
    (dest) => startsWithName(dest, name),
  );
  const own = new Set(tables.filter((ct) => ct.owner === name).map((ct) => ct.table.id));
  doc.tables = doc.tables.filter((t) => !own.has(t.id));
  if (doc.schematic) delete doc.schematic[name];
  if (nodeId) deleteEntity(doc, "node", nodeId);
  return {
    wires,
    ...(joined?.ok && joined.unmeasured ? { unmeasured: true } : {}),
    ...(joined && !joined.ok && wires ? { severed: true } : {}),
    ...(lengthsCleared ? { lengthsCleared } : {}),
  };
}

/**
 * Moves one end of a wire to another cavity, or another connector.
 *
 * `ends` are the wire's two endpoints as the tables write them and `moving` is
 * which of them is picked up. The end that stays is re-pointed at the new place
 * and the new place at it; the cavity that was left lets go, taking nothing but
 * its own description with it: the colour, size and type belong to the wire and
 * go where it goes.
 */
export function moveWireEnd(
  doc: HarnessDoc,
  ends: readonly [string, string],
  moving: 0 | 1,
  to: string,
  prefer?: Prefer,
): RewireOutcome {
  const kept = parseEnd(ends[moving === 0 ? 1 : 0]);
  const old = parseEnd(ends[moving]);
  const target = parseEnd(to);
  if (!kept || !old || !target) return { ok: false, reason: "no-end" };
  if (endLabel(target) === endLabel(old)) return { ok: false, reason: "unchanged" };
  if (target.connector === kept.connector) return { ok: false, reason: "same-connector" };

  const tables = cavityTables(doc);
  const busy = occupant(rowOf(tables, target, kept), kept) ?? pointedAt(tables, target, kept);
  if (busy) return { ok: false, reason: "occupied", other: busy };

  const fk = rowOf(tables, kept, old);
  const refused = keptElsewhere(fk, kept, old);
  if (refused) return refused;
  // the two ends already have a wire between them: moved there this one would lie on top
  // of it and be lost. What the end that stays says counts, and a splice has no row to say it.
  const between = rowOf(tables, target, kept);
  const back = rowOf(tables, kept, target);
  const says = back && destText(back);
  if (says ? says === endLabel(target) : between && destText(between) === endLabel(kept)) {
    return { ok: false, reason: "occupied", other: endLabel(kept) };
  }
  // with no row on the end that stays, the wire has to be kept on the new end
  if (!fk && !hasTable(tables, target)) return { ok: false, reason: "no-table" };

  const fo = rowOfWire(tables, old, kept);
  const props = wireDetails(doc, tables, kept, old, target);
  const unit = wireUnitOf(doc);

  const keeps = keepsLength(old.connector, target.connector);
  const [own, left] = [lengthAt(fk, fo), lengthAt(fo, fk)];
  const dropped = [!keeps && fk && dropLength(fk.ct, fk.row), fo && clearEnd(fo) && !keeps];
  // a wire that lost its length does not take the one waiting on the pin it goes to
  const lost = dropped.some(Boolean);

  if (fk) {
    writeEnd(fk, target);
    for (const prop of DETAILS) fill(fk, prop, props[prop], unit);
    autoLinkRow(doc, fk.ct.table.id, fk.index, keeps ? "leave" : lost ? "none" : "fill");
    // the far end fills in by linking, which leaves a dash where one was typed
    const far = rowOf(cavityTables(doc), target, kept);
    if (far) for (const prop of DETAILS) fill(far, prop, props[prop], unit);
    if (keeps) dropped.push(bringLength(doc, fk, far, { own, left, asked: props.length }, prefer));
    // nor the one of a pin that said it had this wire while the end that stays did not
    else if (lost && far && destText(far) === endLabel(kept)) {
      if (!crossesJoint(doc, kept.connector, target.connector)) dropLength(far.ct, far.row);
    }
  } else {
    const row = rowOrNew(tables, target, kept);
    if (!row) return { ok: false, reason: "no-table" };
    writeEnd(row, kept);
    if (lost) dropLength(row.ct, row.row);
    // the end that stays is a splice, which has no row: its side of the question is
    // the wire's own details, those of the cavity being left, which the window showed
    for (const prop of PROPS) {
      if (prefer === "start") overwrite(row, prop, props[prop], unit);
      else fill(row, prop, props[prop], unit);
    }
  }
  if (prefer) settle(doc, kept, target, prefer, DETAILS);
  return dropped.some(Boolean) ? { ok: true, unmeasured: true } : { ok: true };
}

/**
 * The length one end of a wire says it has. On a pin with nothing written it was not said of
 * this wire, and only counts when the other end says none.
 */
function lengthAt(f: Found | null, other: Found | null): Detail {
  const read = (at: Found | null): string => cell(at?.row, at?.ct.cols.length);
  return f && (destText(f) || isBlankCell(read(other))) ? { value: read(f), from: f } : NO_DETAIL;
}

/**
 * Takes the lengths of a wire along when an end goes to another pin of the same connector: `own` is that
 * of the end that stays and `left` that of the one that is moved. Each stays with its own end, so two that
 * disagreed still do, and an end that had none takes the other's. The pin's own counts for the wire only
 * when it was chosen over `asked`, the one the window showed: where the two are the same it did not ask.
 * True when they disagreed and nothing can be written at the new pin to say so, as when its table is not
 * tracked: then neither is to be trusted. True as well when the length of the end that is moved cannot be
 * written there, and is only its own.
 */
function bringLength(
  doc: HarnessDoc,
  fk: Found,
  ft: Found | null,
  { own, left, asked }: { own: Detail; left: Detail; asked: Detail },
  prefer?: Prefer,
): boolean {
  const unit = wireUnitOf(doc);
  const two = !!ft && crossesJoint(doc, fk.ct.owner, ft.ct.owner);
  const theirs: Detail = { value: cell(ft?.row, ft?.ct.cols.length), from: ft };
  const known = [asked, theirs].every(({ value }) => !isBlankCell(value));
  if (prefer === "target" && known && !sameLength(asked.value, theirs.value)) {
    if (!two) overwrite(fk, "length", theirs, unit);
    return false;
  }

  const [stays, moves] = [!isBlankCell(own.value), !isBlankCell(left.value)];
  const differ = !two && stays && moves && !sameLength(own.value, left.value);
  if (!two && !stays) overwrite(fk, "length", left, unit);
  const back = ft && destText(ft) === `${fk.ct.owner}.${cell(fk.row, fk.ct.cols.cavity)}`;
  if (!back || ft.ct.cols.length === undefined) return two ? moves : differ && dropLength(fk.ct, fk.row);

  const brought = two || moves ? left : own;
  if (prefer === "start" || differ) overwrite(ft, "length", brought, unit);
  else fill(ft, "length", brought, unit);
  // measured by nobody but the pin it goes to
  if (!two) fill(fk, "length", theirs, unit);
  return false;
}

/**
 * Joins a wire to a cavity through a new splice instead of making one wire of
 * the two: the cavity that stays and the one the wire is dropped on each keep
 * their own colour and size and each send a wire to the splice. A wire that was
 * there goes to the splice now, so the length it had is gone. The splice is
 * put on the sheet where it is on the way, at the nearest junction between
 * the two connectors, so that both wires can be followed to it. A branch split
 * for that junction gives half its length to each piece, to be corrected.
 */
export function connectViaSplice(
  doc: HarnessDoc,
  op: WireOp,
  to: string,
): RewireOutcome & { splice?: SplicePlacement } {
  const { kept, old } = endsOfOp(op);
  const target = parseEnd(to);
  if (!kept?.cavity || !target?.cavity || (op.kind === "move" && !old))
    return { ok: false, reason: "no-end" };
  if (old && endLabel(target) === endLabel(old)) return { ok: false, reason: "unchanged" };
  if (target.connector === kept.connector) return { ok: false, reason: "same-connector" };

  const tables = cavityTables(doc);
  const fk = rowOf(tables, kept, old);
  const ft = rowOf(tables, target);
  if (!fk || !ft) return { ok: false, reason: "no-table" };
  // the cavity that stays has its wire only when that wire is the one being moved
  const taken =
    destText(ft) || (op.kind === "new" ? destText(fk) : "") || (pointedAt(tables, target, kept) ?? "");
  if (taken) return { ok: false, reason: "occupied", other: taken };
  const refused = old && keptElsewhere(fk, kept, old);
  if (refused) return refused;

  const fo = old ? rowOfWire(tables, old, kept) : null;
  const splice = addSpliceBetween(doc, kept.connector, target.connector);
  const dropped = [fo && clearEnd(fo), op.kind === "move" && dropLength(fk.ct, fk.row)];
  writeEnd(fk, { connector: splice.name });
  writeEnd(ft, { connector: splice.name });
  syncNets(doc);
  // the wire to the cavity dropped on is new, and so is the other one unless it
  // is a wire being moved, which keeps the cells it has as any moved wire does
  applyBirthDefaults(doc, ft.ct.table.id, ft.index);
  if (op.kind === "new") applyBirthDefaults(doc, fk.ct.table.id, fk.index);
  return { ok: true, splice, ...(dropped.some(Boolean) ? { unmeasured: true } : {}) };
}

/**
 * A new splice on the sheet, on the way from one connector to the other: a
 * leaf off the first junction the bundle passes through, or off a junction put
 * in the middle of the first branch when it passes through none. When the two
 * connectors are not joined at all it is put by the first one and left for
 * the check to say that no branch reaches it.
 */
function addSpliceBetween(doc: HarnessDoc, from: string, to: string): SplicePlacement {
  const names = namedNodes(doc);
  const a = names.get(from);
  const b = names.get(to);
  let anchor: HNode | undefined;
  let site: SpliceSite = { at: "nowhere", ends: a ? [from] : [] };
  const path = a && b ? findPath(doc, a.id, b.id) : null;
  if (a && path?.length) {
    const along = pathNodes(doc, a.id, path).slice(1, -1);
    anchor = along.map((id) => findNode(doc, id)).find((n) => n?.kind === "junction");
    const first = findSegment(doc, path[0] ?? "");
    if (anchor) site = junctionSite(doc, anchor);
    else {
      const split = first && splitForSplice(doc, first);
      if (split) ({ anchor, site } = split);
    }
  }
  const at = anchor ?? a;
  const name = nextSpliceName(doc);
  const node: HNode = {
    id: uid("n"),
    x: (at?.x ?? 0) + (anchor ? 0 : 80),
    y: (at?.y ?? 0) + 70,
    kind: "connector",
    name,
    style: "splice",
    refs: "",
  };
  doc.nodes.push(node);
  return { name, ...site, ...(anchor ? { stub: drawStub(doc, anchor, node) } : {}) };
}

/**
 * Deletes something of the sheet. A splice takes its wires along: left in the
 * tables its name would go on being a place to go to, and making another splice
 * would give it to that one. A table that stays without its connector goes by its title,
 * and one that goes leaves the other ends of its wires, so both are asked about lengths.
 */
export function deleteFromSheet(doc: HarnessDoc, type: string, id: string): Removed {
  // the table of a splice is what its wires are kept in, so the two go together
  const node =
    type === "node" ? findNode(doc, id) : type === "table" ? lineSpliceOfTable(doc, id) : undefined;
  const name = node?.name.trim() ?? "";
  const shared = doc.nodes.some((n) => n.id !== node?.id && n.name.trim() === name);
  if (node && isSpliceNode(node) && name && !shared) return deleteConnector(doc, name, node.id);
  // a branch can take the nodes it leaves with nothing attached along
  const branch = type === "segment" ? findSegment(doc, id) : undefined;
  const gone = new Set([id, branch?.a, branch?.b]);
  const tables = doc.tables.filter((table) => {
    const owner = nodeForTable(doc, table);
    return table.id === id || (!!owner && gone.has(owner.id));
  });
  const lengthsCleared = changeTables(doc, tables, () => deleteEntity(doc, type, id));
  return { wires: 0, ...(lengthsCleared ? { lengthsCleared } : {}) };
}

/**
 * Empties a row of a cavity table down to its cavity, to start it again. Its wire
 * is taken out at the other end too, which keeps its own net, colour and size.
 * Only the wire of this row goes: a second one in the cavity stays.
 */
export function clearRow(doc: HarnessDoc, tableId: string, rowIndex: number): void {
  const ct = cavityTables(doc).find((c) => c.table.id === tableId);
  const row = ct?.table.rows[rowIndex];
  if (!ct || !row) return;
  const cavity = cell(row, ct.cols.cavity);
  const own = { connector: ct.owner, cavity };
  const dest = destLabel(row, ct.cols);
  const others = ct.table.rows.filter((r) => r !== row && cell(r, ct.cols.cavity) === cavity);
  // a wire written in two rows is one wire, which the other row still has
  if (cavity && !others.some((r) => destLabel(r, ct.cols) === dest)) {
    disconnectWire(doc, [endLabel(own), dest]);
    // with a second wire in the same cavity, what points here may be about that one
    if (!others.length) releaseCavity(doc, own);
  }
  row.forEach((_value, col) => {
    if (col !== ct.cols.cavity) row[col] = "";
  });
}
