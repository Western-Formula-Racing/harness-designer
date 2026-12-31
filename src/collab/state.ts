/**
 * A drawing in pieces that can change separately, and back.
 *
 * This is the one place that knows what the keys look like. A change to them is
 * a new `PROTOCOL`. Everything a drawing holds has a key, also what nobody has
 * listed here, except `Table.beyond`, which every browser works out for itself.
 *
 * - `meta/<field>`, `doc/<field>`, `schematic/<name>`
 * - `order/<list>`: which nodes, tables, nets and so on there are, in order.
 *   Something exists exactly when it is in its list.
 * - `node/<id>/<field>`, and the same for `segment`, `inline`, `table`, `module`,
 *   `net` and `cable`. The last two go by name, since they have no id.
 * - `table/<id>/rows`: the names of its rows, in order
 * - `table/<id>/row/<row>/<column>`: a cell. An empty one has no key.
 * - `table/<id>/row/<row>/length`: only for a row that is not as long as the headings
 *
 * The order of the pieces in a `State` is the order of the fields in the
 * drawing, so that a drawing put together again is written to a file the same.
 */
import { tableColumns } from "@/core/cavity";
import { isCatalog, isDerivedColumn } from "@/core/catalog";
import type { HarnessDoc, Table } from "@/core/types";
import { newRowId, rowId, setRowId } from "./rows";
import type { Change, Json, Key, State } from "./types";

/** The lists of a drawing, and what one entry of each is called in a key. */
const LISTS = {
  nodes: "node",
  segments: "segment",
  inlines: "inline",
  tables: "table",
  modules: "module",
  nets: "net",
  cables: "cable",
} as const;

export type ListName = keyof typeof LISTS;
export type EntryKind = (typeof LISTS)[ListName];

/** The lists every drawing has, empty or not. */
const ALWAYS: readonly ListName[] = ["nodes", "segments", "inlines", "tables"];
/** Kept as one key for each entry instead of as a whole. */
const MAPS = ["meta", "schematic"] as const;

type Loose = Record<string, unknown>;

const isList = (field: string): field is ListName => Object.hasOwn(LISTS, field);
const isMap = (field: string): field is (typeof MAPS)[number] => (MAPS as readonly string[]).includes(field);
const isPlainObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);

/* ============================ keys ============================ */

/** Longer names than this are left out of the key, which has a limit. */
const LONGEST = 120;

/** Two different numbers from one text, for a name too long to be in a key. */
function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

const SPECIAL = /[~/]/;

/** A name as one part of a key. `~` never comes out of it except in front of `0`, `1` or `h`. */
function part(name: string): string {
  if (name.length > LONGEST) return `~h${digest(name)}`;
  return SPECIAL.test(name) ? name.replace(/~/g, "~0").replace(/\//g, "~1") : name;
}

/** What something with this id, or a net with this name, is called in a key. */
export const refOf = part;

/** The name that `refOf` was given, unless it was too long to be in a key. */
export const unpart = (text: string): string =>
  text.includes("~") ? text.replace(/~1/g, "/").replace(/~0/g, "~") : text;

/** What the entries of a list are called in keys. Old files may have a name twice, or none. */
export function refsOf(list: ListName, entries: readonly unknown[]): string[] {
  const by = list === "nets" || list === "cables" ? "name" : "id";
  const taken = new Set<string>();
  return entries.map((entry) => {
    const named = isPlainObject(entry) ? entry[by] : undefined;
    const ref = part(typeof named === "string" ? named : "");
    let free = ref;
    for (let n = 2; taken.has(free); n++) free = `${ref}~n${n}`;
    taken.add(free);
    return free;
  });
}

/** What a key is about. */
export type Place =
  | { on: "meta" | "doc"; field: string }
  | { on: "schematic"; ref: string }
  | { on: "order"; list: ListName }
  | { on: "entry"; kind: EntryKind; ref: string; field: string }
  | { on: "rows"; ref: string }
  /** `col` is null for the length of the row */
  | { on: "cell"; ref: string; row: string; col: number | null }
  | { on: "unknown" };

const KINDS = new Set<string>(Object.values(LISTS));

export function placeOf(key: Key): Place {
  const parts = key.split("/");
  const [on = "", a = "", b = "", c = "", d = ""] = parts;
  if (parts.length === 2) {
    if (on === "meta" || on === "doc") return { on, field: unpart(a) };
    if (on === "schematic") return { on, ref: a };
    if (on === "order" && isList(a)) return { on, list: a };
  } else if (parts.length === 3 && KINDS.has(on)) {
    if (on === "table" && b === "rows") return { on: "rows", ref: a };
    return { on: "entry", kind: on as EntryKind, ref: a, field: unpart(b) };
  } else if (parts.length === 5 && on === "table" && b === "row") {
    return { on: "cell", ref: a, row: c, col: d === "length" ? null : Number(d) };
  }
  return { on: "unknown" };
}

export const orderKey = (list: ListName): Key => `order/${list}`;
export const entryKey = (kind: EntryKind, ref: string, field: string): Key => `${kind}/${ref}/${part(field)}`;
export const rowsKey = (table: string): Key => `table/${table}/rows`;
export const cellKey = (table: string, row: string, col: number): Key => `table/${table}/row/${row}/${col}`;
const lengthKey = (table: string, row: string): Key => `table/${table}/row/${row}/length`;

/* ---------------- what the rules want to know about a key ---------------- */

const LAYOUT: Readonly<Partial<Record<EntryKind | "doc", readonly string[]>>> = {
  doc: ["square", "scale", "schematic"],
  node: ["x", "y", "facing"],
  segment: ["points", "flip"],
  inline: ["t"],
  table: ["x", "y", "collapsed"],
  module: ["x", "y", "side"],
};

/** A list of what there is, which two people can both add to. */
export const isOrder = (key: Key): boolean => key.startsWith("order/") || /^table\/[^/]*\/rows$/.test(key);

/** Where things are and how they are shown. Of two such changes the later one counts, and nobody has to be asked. */
export function isLayout(key: Key): boolean {
  if (key.startsWith("schematic/") || isOrder(key)) return true;
  const place = placeOf(key);
  if (place.on === "doc") return !!LAYOUT.doc?.includes(place.field);
  return place.on === "entry" && !!LAYOUT[place.kind]?.includes(place.field);
}

export type CellRole =
  /** where a wire goes, and what it is: rule 3 of the design */
  | "wiring"
  /** the name of a housing or a termination, which other tables go by */
  | "name"
  /** what a pin does, in words. A CAN splice reads from them which wire is H when no net says it. */
  | "signal"
  /** counted by the program */
  | "counted"
  | "text";

/** What the cells of each column of a table are for. */
export function cellRoles(table: Table): (col: number) => CellRole {
  if (isCatalog(table)) {
    return (col) => (col === 0 ? "name" : isDerivedColumn(table.kind, col) ? "counted" : "text");
  }
  if (table.kind !== "table") return () => "text";
  // one heading can be read as two of them, "Signal PIN" for one: then it is the one that matters
  const { func, ...rest } = tableColumns(table);
  const wiring = new Set(Object.values(rest));
  return (col) => (wiring.has(col) ? "wiring" : col === func ? "signal" : "text");
}

/* ============================ values ============================ */

const isSimple = (v: unknown): v is null | string | boolean | number =>
  v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v);

/** The value the way a file would have it, sharing nothing with the drawing. */
const toJson = (v: unknown): Json => (isSimple(v) ? v : (JSON.parse(JSON.stringify(v)) as Json));

const fromJson = (v: Json): Json => (typeof v === "object" && v !== null ? structuredClone(v) : v);

/** Whether two values are written the same. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || (isSimple(a) && isSimple(b))) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Sets a field, also one called `__proto__`, which an assignment would take for something else. */
function put(target: object, field: string, value: unknown): void {
  if (field === "__proto__") {
    Object.defineProperty(target, field, { value, enumerable: true, configurable: true, writable: true });
  } else (target as Loose)[field] = value;
}

/* ============================ drawing to pieces ============================ */

/**
 * Gives every row a name of its own. One array used for two rows is one too few:
 * the row that had it first keeps it, since an editor may be holding on to it,
 * and the other one gets a copy.
 */
function nameRows(doc: HarnessDoc, session?: string, state?: State): void {
  const lists = new Set<string[][]>();
  const homes = new Map<string[], { table: Table; at: number }>();
  const isHome = (table: Table, row: string[]): boolean => {
    const ref = refsOf("tables", doc.tables)[doc.tables.indexOf(table)]!;
    return !!state && refsIn(state, rowsKey(ref)).includes(rowId(row) ?? "");
  };
  for (const table of doc.tables) {
    if (lists.has(table.rows)) table.rows = [...table.rows];
    lists.add(table.rows);
    table.rows.forEach((row, at) => {
      const other = homes.get(row);
      if (!other) homes.set(row, { table, at });
      else if (other.table !== table && isHome(table, row) && !isHome(other.table, row)) {
        other.table.rows[other.at] = [...row];
        homes.set(row, { table, at });
      } else table.rows[at] = [...row];
    });
  }
  for (const table of doc.tables) {
    const taken = new Set<string>();
    for (const row of table.rows) {
      const known = rowId(row);
      if (known === undefined || taken.has(known)) setRowId(row, newRowId(session));
      taken.add(rowId(row)!);
    }
  }
}

/** Goes through everything a drawing holds, in its own order. Its rows must have names. */
function walk(doc: HarnessDoc, visit: (key: Key, value: unknown) => void): void {
  for (const [field, value] of Object.entries(doc) as [string, unknown][]) {
    if (value === undefined) continue;
    if (isList(field) && Array.isArray(value)) walkList(field, value, visit);
    else if (isMap(field) && isPlainObject(value) && Object.keys(value).length) {
      for (const [name, entry] of Object.entries(value)) {
        if (entry === undefined) continue;
        const ref = part(name);
        // a name that is not in its key goes with the value
        visit(`${field}/${ref}`, ref.startsWith("~h") ? [name, entry] : entry);
      }
    } else visit(`doc/${part(field)}`, value);
  }
}

function walkList(
  list: ListName,
  entries: readonly unknown[],
  visit: (key: Key, value: unknown) => void,
): void {
  const refs = refsOf(list, entries);
  visit(orderKey(list), refs);
  const kind = LISTS[list];
  entries.forEach((entry, i) => {
    const prefix = `${kind}/${refs[i]}/`;
    for (const [field, value] of Object.entries(entry as Loose)) {
      if (value === undefined) continue;
      if (kind !== "table") visit(prefix + part(field), value);
      else if (field === "rows" && Array.isArray(value)) walkRows(prefix, entry as Table, visit);
      else if (field !== "beyond") visit(prefix + part(field), value);
    }
  });
}

function walkRows(prefix: string, table: Table, visit: (key: Key, value: unknown) => void): void {
  visit(
    `${prefix}rows`,
    table.rows.map((row) => rowId(row)!),
  );
  const width = table.head?.length ?? 0;
  for (const row of table.rows) {
    const at = `${prefix}row/${rowId(row)}/`;
    if (row.length !== width) visit(`${at}length`, row.length);
    for (let col = 0; col < row.length; col++) if (row[col] !== "") visit(at + col, row[col] ?? null);
  }
}

/** The drawing in pieces. Its rows get names if they have none. */
export function toState(doc: HarnessDoc, session?: string): State {
  const state: State = new Map();
  nameRows(doc, session);
  walk(doc, (key, value) => state.set(key, toJson(value)));
  return state;
}

/** What it takes to turn the state into the drawing. A row that has not been seen before is a new one. */
export function diff(state: State, doc: HarnessDoc, session?: string): Change[] {
  nameRows(doc, session, state);
  const changes: Change[] = [];
  let known = 0;
  walk(doc, (key, value) => {
    const before = state.get(key);
    if (before !== undefined) known++;
    if (!same(before, value)) changes.push({ key, value: toJson(value) });
  });
  if (known === state.size) return changes;
  const present = new Set<Key>();
  walk(doc, (key) => present.add(key));
  for (const key of state.keys()) if (!present.has(key)) changes.push({ key });
  return changes;
}

/** Applies changes to the pieces of a drawing. */
export function applyTo(state: State, changes: readonly Change[]): void {
  for (const { key, value } of changes) {
    if (value === undefined) state.delete(key);
    else state.set(key, value);
  }
}

/** What it takes to get from one state to another, among the given keys or anywhere. */
export function between(from: State, to: State, keys?: Iterable<Key>): Change[] {
  const out: Change[] = [];
  const look = (key: Key): void => {
    const value = to.get(key);
    if (!same(from.get(key), value)) out.push(value === undefined ? { key } : { key, value });
  };
  if (keys) for (const key of new Set(keys)) look(key);
  else {
    for (const key of from.keys()) if (!to.has(key)) look(key);
    for (const key of to.keys()) look(key);
  }
  return out;
}

/* ============================ pieces to drawing ============================ */

/** Enough of a state to look something up in. */
export type Pieces = Pick<State, "get">;

/** What is in a list of a state, by what it is called there. */
export const refsIn = (state: Pieces, key: Key): string[] => {
  const value = state.get(key);
  return Array.isArray(value) ? (value as string[]) : [];
};

/** Others can send any number for any number of rows, and each cell takes memory. */
const LONGEST_ROW = 2_000;

/** Whether a table has got more columns than others would read. */
export const tooWide = (changes: readonly Change[]): boolean =>
  changes.some(({ key, value }) => {
    const place = placeOf(key);
    if (place.on === "cell") {
      return place.col === null ? Number(value ?? 0) > LONGEST_ROW : place.col >= LONGEST_ROW;
    }
    return (
      place.on === "entry" && place.field === "head" && Array.isArray(value) && value.length > LONGEST_ROW
    );
  });

/** How long a row is said to be, which is only to be believed up to `LONGEST_ROW`. */
function saidLength(state: Pieces, table: string, row: string): number {
  const length = state.get(lengthKey(table, row));
  return Number.isInteger(length) && (length as number) >= 0
    ? (length as number)
    : refsIn(state, `table/${table}/head`).length;
}

const rowLength = (state: Pieces, table: string, row: string): number =>
  Math.min(saidLength(state, table, row), LONGEST_ROW);

function readRow(state: Pieces, table: string, row: string): string[] {
  const cells: string[] = [];
  const length = rowLength(state, table, row);
  for (let col = 0; col < length; col++) cells.push((state.get(cellKey(table, row, col)) ?? "") as string);
  setRowId(cells, row);
  return cells;
}

/** The fields of every entry that is asked for, in their order. Goes through the whole state once. */
function readEntries(state: State, wanted: (kind: string, ref: string) => boolean): Map<string, Loose> {
  const found = new Map<string, Loose>();
  for (const [key, value] of state) {
    const a = key.indexOf("/");
    const b = key.indexOf("/", a + 1);
    // anything with a third slash is a cell, and those are most of a drawing
    if (b < 0 || key.indexOf("/", b + 1) >= 0) continue;
    const kind = key.slice(0, a);
    const ref = key.slice(a + 1, b);
    if (!KINDS.has(kind) || !wanted(kind, ref)) continue;
    const id = key.slice(0, b);
    let entry = found.get(id);
    if (!entry) found.set(id, (entry = {}));
    const field = unpart(key.slice(b + 1));
    put(
      entry,
      field,
      kind === "table" && field === "rows"
        ? refsIn(state, key).map((row) => readRow(state, ref, row))
        : fromJson(value),
    );
  }
  return found;
}

/** The name a box of the schematic goes by, and where it is. */
export const schematicEntry = (ref: string, value: Json): [string, Json] =>
  ref.startsWith("~h") && Array.isArray(value)
    ? [value[0] as string, fromJson(value[1]!)]
    : [unpart(ref), fromJson(value)];

/** A new drawing made of these pieces. Its rows have the names they have in the state. */
export function fromState(state: State): HarnessDoc {
  const doc: Loose = {};
  const entries = readEntries(state, () => true);
  for (const [key, value] of state) {
    if (key.indexOf("/", key.indexOf("/") + 1) >= 0) continue;
    const place = placeOf(key);
    if (place.on === "doc") put(doc, place.field, fromJson(value));
    else if (place.on === "meta") put((doc["meta"] ??= {}), place.field, fromJson(value));
    else if (place.on === "schematic") {
      const [name, point] = schematicEntry(place.ref, value);
      put((doc["schematic"] ??= {}), name, point);
    } else if (place.on === "order") {
      doc[place.list] = refsIn(state, key).flatMap((ref) => entries.get(`${LISTS[place.list]}/${ref}`) ?? []);
    }
  }
  for (const list of ALWAYS) doc[list] ??= [];
  return doc as unknown as HarnessDoc;
}

/* ============================ changing a drawing in place ============================ */

/**
 * Three versions of a list made into one: what I added goes after the same
 * neighbour, what I took out is out, what I moved is where I moved it, and the
 * rest is theirs.
 */
export function mergeOrder<T>(base: readonly T[], mine: readonly T[], theirs: readonly T[]): T[] {
  const equal = (a: readonly T[], b: readonly T[]): boolean =>
    a.length === b.length && a.every((x, i) => x === b[i]);
  if (equal(base, mine)) return [...theirs];
  if (equal(base, theirs)) return [...mine];
  const was = new Map(base.map((x, i) => [x, i]));
  const stayed = inOrder(
    mine.filter((x) => was.has(x)),
    (x) => was.get(x)!,
  );
  const there = new Set(theirs);
  const out = theirs.filter((x) => !was.has(x) || stayed.has(x));
  const present = new Set(out);
  mine.forEach((x, i) => {
    if (present.has(x) || (was.has(x) && !there.has(x))) return;
    let before = i - 1;
    while (before >= 0 && !present.has(mine[before]!)) before--;
    out.splice(before < 0 ? 0 : out.indexOf(mine[before]!) + 1, 0, x);
    present.add(x);
  });
  return out;
}

/** The most entries that are still in their old order. The others are the ones that were moved. */
function inOrder<T>(list: readonly T[], place: (x: T) => number): Set<T> {
  const tails: number[] = [];
  const previous: number[] = [];
  list.forEach((x, i) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (place(list[tails[mid]!]!) < place(x)) low = mid + 1;
      else high = mid;
    }
    previous[i] = low ? tails[low - 1]! : -1;
    tails[low] = i;
  });
  const out = new Set<T>();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) out.add(list[i]!);
  return out;
}

interface TableWork {
  cells: { row: string; col: number; value: string }[];
  /** rows whose length may be another one now */
  rows: Set<string>;
  headed: boolean;
}

/**
 * Brings the live drawing from one state to the other without replacing it, nor
 * anything in it that goes on existing. What the drawing has on top of `before`,
 * such as half a drag, stays unless one of the changes is about it.
 *
 * Returns the ids of what is no longer there.
 */
export function patch(doc: HarnessDoc, changes: readonly Change[], before: Pieces, after: State): string[] {
  const loose = doc as unknown as Loose;
  const gone: string[] = [];
  const lists = new Set<ListName>();
  const fields: { kind: EntryKind; ref: string; field: string; value: Json | undefined }[] = [];
  const tables = new Map<string, TableWork>();
  const reordered: string[] = [];
  const work = (table: string): TableWork => {
    let found = tables.get(table);
    if (!found) tables.set(table, (found = { cells: [], rows: new Set(), headed: false }));
    return found;
  };

  for (const { key, value } of changes) {
    const place = placeOf(key);
    if (place.on === "order") lists.add(place.list);
    else if (place.on === "rows") reordered.push(place.ref);
    else if (place.on === "cell") {
      const { cells, rows } = work(place.ref);
      rows.add(place.row);
      if (place.col !== null) cells.push({ row: place.row, col: place.col, value: (value ?? "") as string });
    } else if (place.on === "entry") {
      if (place.kind === "table" && place.field === "head") work(place.ref).headed = true;
      fields.push({ ...place, value });
    } else if (place.on === "doc") {
      if (isMap(place.field)) continue;
      if (value === undefined) delete loose[place.field];
      else put(loose, place.field, fromJson(value));
    } else if (place.on === "meta") setIn(loose, "meta", place.field, value);
    else if (place.on === "schematic") {
      const known = value ?? before.get(key);
      if (known === undefined) continue;
      const [name, point] = schematicEntry(place.ref, known);
      setIn(loose, "schematic", name, value === undefined ? undefined : point);
    }
  }
  // empty, a map is a field of its own, and without that field an empty one is not there
  for (const field of MAPS) {
    const map = loose[field];
    if (after.has(`doc/${field}`)) loose[field] ??= {};
    else if (isPlainObject(map) && !Object.keys(map).length) delete loose[field];
  }

  const fresh = new Set<string>();
  for (const list of lists) {
    const had = new Set(refsOf(list, doc[list] ?? []));
    for (const ref of refsIn(after, orderKey(list))) if (!had.has(ref)) fresh.add(`${LISTS[list]}/${ref}`);
  }
  const entries = fresh.size ? readEntries(after, (kind, ref) => fresh.has(`${kind}/${ref}`)) : undefined;

  const byRef = new Map<string, Loose>();
  const touched = new Set<EntryKind>([
    ...fields.map((f) => f.kind),
    ...(tables.size || reordered.length ? (["table"] as const) : []),
  ]);
  for (const list of Object.keys(LISTS) as ListName[]) {
    const kind = LISTS[list];
    if (!lists.has(list) && !touched.has(kind)) continue;
    const have = (doc[list] ?? []) as unknown as Loose[];
    refsOf(list, have).forEach((ref, i) => byRef.set(`${kind}/${ref}`, have[i]!));
    if (lists.has(list)) gone.push(...patchList(loose, list, before, after, byRef, entries));
  }

  for (const { kind, ref, field, value } of fields) {
    const id = `${kind}/${ref}`;
    const entry = byRef.get(id);
    if (!entry || fresh.has(id)) continue;
    if (value === undefined) delete entry[field];
    else put(entry, field, fromJson(value));
  }
  for (const ref of reordered) {
    const table = fresh.has(`table/${ref}`) ? undefined : (byRef.get(`table/${ref}`) as Table | undefined);
    if (table) patchRows(table, ref, before, after);
  }
  for (const [ref, { cells, rows, headed }] of tables) {
    const table = fresh.has(`table/${ref}`) ? undefined : (byRef.get(`table/${ref}`) as Table | undefined);
    if (table) patchCells(table, ref, { cells, rows, headed }, before, after);
  }
  return gone;
}

function setIn(doc: Loose, field: string, name: string, value: unknown): void {
  const map = doc[field];
  if (value === undefined) {
    if (isPlainObject(map)) delete map[name];
  } else put(isPlainObject(map) ? map : (doc[field] = {}), name, value);
}

/** Puts a list in the order it has now, with the entries it had and those that are new. */
function patchList(
  doc: Loose,
  list: ListName,
  before: Pieces,
  after: State,
  byRef: Map<string, Loose>,
  fresh: ReadonlyMap<string, Loose> | undefined,
): string[] {
  const kind = LISTS[list];
  const key = orderKey(list);
  const have = (doc[list] ?? []) as Loose[];
  const refs = refsOf(list, have);
  const next = mergeOrder(refsIn(before, key), refs, refsIn(after, key));
  const entries = next.flatMap((ref): Loose[] => {
    const id = `${kind}/${ref}`;
    const entry = byRef.get(id) ?? fresh?.get(id);
    if (!entry) return [];
    byRef.set(id, entry);
    return [entry];
  });
  const stays = new Set(entries);
  const gone = have.filter((entry) => !stays.has(entry)).map((entry) => entry["id"]);
  // what is gone stays as it was: a dialog that is open on it may still ask for its name
  have.forEach((entry, i) => {
    if (!stays.has(entry)) byRef.delete(`${kind}/${refs[i]}`);
  });
  if (!entries.length && !after.has(key) && !ALWAYS.includes(list)) delete doc[list];
  else if (Array.isArray(doc[list])) have.splice(0, have.length, ...entries);
  else doc[list] = entries;
  return gone.filter((id) => typeof id === "string");
}

function patchRows(table: Table, ref: string, before: Pieces, after: State): void {
  const have = new Map<string, string[]>();
  // a row that nobody has been told about yet has no name, and stands for itself
  const mine = table.rows.map((row) => {
    const id = rowId(row);
    if (id === undefined) return row;
    have.set(id, row);
    return id;
  });
  const key = rowsKey(ref);
  const next = mergeOrder<string | string[]>(refsIn(before, key), mine, refsIn(after, key));
  const rows = next.map((row) =>
    typeof row === "string" ? (have.get(row) ?? readRow(after, ref, row)) : row,
  );
  table.rows.splice(0, table.rows.length, ...rows);
}

function patchCells(table: Table, ref: string, work: TableWork, before: Pieces, after: State): void {
  const rows = new Map<string, string[]>();
  const lengths = new Map<string, number>();
  for (const row of table.rows) {
    const id = rowId(row);
    if (id === undefined || !(work.headed || work.rows.has(id))) continue;
    rows.set(id, row);
    lengths.set(id, row.length);
  }
  for (const { row, col, value } of work.cells) {
    const cells = rows.get(row);
    if (!cells || !(col < LONGEST_ROW)) continue;
    if (value === "" && col >= cells.length) continue;
    while (cells.length <= col) cells.push("");
    cells[col] = value;
  }
  for (const [id, cells] of rows) {
    const length = rowLength(after, ref, id);
    while (cells.length < length) cells.push("");
    // longer than it was is something somebody is just writing
    if (lengths.get(id)! <= Math.max(saidLength(before, ref, id), length)) cells.length = length;
  }
}

/** The fields the way an object lists them: numbers first. */
function listed(fields: readonly string[]): string[] {
  const isIndex = (field: string): boolean => /^(0|[1-9]\d{0,9})$/.test(field);
  return [
    ...fields.filter(isIndex).sort((a, b) => Number(a) - Number(b)),
    ...fields.filter((field) => !isIndex(field)),
  ];
}

/**
 * Puts the fields of everything in the drawing in the order the state has them.
 * Nothing the app does depends on it, but it makes two copies the same file.
 */
export function alignFields(doc: HarnessDoc, state: State): void {
  const loose = doc as unknown as Loose;
  const orders = new Map<string, string[]>();
  const add = (owner: string, field: string): void => {
    const order = orders.get(owner);
    if (!order) orders.set(owner, [field]);
    else if (order.at(-1) !== field) order.push(field);
  };
  for (const [key, value] of state) {
    const a = key.indexOf("/");
    const b = key.indexOf("/", a + 1);
    if (b < 0) {
      const on = key.slice(0, a);
      const name = key.slice(a + 1);
      if (on === "doc" || on === "order") add("", unpart(name));
      else {
        add("", on);
        add(on, on === "schematic" ? schematicEntry(name, value)[0] : unpart(name));
      }
    } else if (key.indexOf("/", b + 1) < 0) add(key.slice(0, b), unpart(key.slice(b + 1)));
  }
  const align = (owner: string, target: unknown): void => {
    const order = orders.get(owner);
    if (!order || !isPlainObject(target)) return;
    const have = Object.keys(target);
    const known = new Set(order);
    const wanted = [...order.filter((f) => Object.hasOwn(target, f)), ...have.filter((f) => !known.has(f))];
    if (same(have, listed([...new Set(wanted)]))) return;
    for (const field of new Set(wanted)) {
      const value = target[field];
      delete target[field];
      put(target, field, value);
    }
  };
  align("", loose);
  for (const map of MAPS) align(map, loose[map]);
  for (const list of Object.keys(LISTS) as ListName[]) {
    const entries: unknown = loose[list];
    if (!Array.isArray(entries)) continue;
    const refs = refsOf(list, entries);
    entries.forEach((entry, i) => align(`${LISTS[list]}/${refs[i]}`, entry));
  }
}
