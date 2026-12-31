/**
 * A drawing as a list of facts somebody building the harness would check: this pin
 * is joined to that one, this wire is red, that branch is 600 mm.
 *
 * Pins are named by the connector they are on, by id, and by what is written on the
 * cavity. So a connector that got another name leaves its wires as they were, and a
 * wire that is on another cavity is a different fact however alike the cells look.
 */
import { catalogFields, isCatalog, isDerivedColumn } from "@/core/catalog";
import { cavityTables, cell, resolveDest, rowDest, tableColumns } from "@/core/cavity";
import type { CavityTable, TableColumns } from "@/core/cavity";
import { isSpliceNode, nodeForTable } from "@/core/doc";
import type { HarnessDoc, Table } from "@/core/types";
import { columnUnit, wireUnitOf } from "@/core/wiresize";
import { MARK, markColumn } from "./marks";

export type Value = string | number;

/** The other ends and the surroundings of one row, for judging whether an edit still means what it did. */
export interface RowView {
  table: string;
  /** the pin of the row, or empty */
  pin: string;
  goes: string;
  /** the connector types at both ends */
  types: string;
  /** colour and size of the net the row is on */
  net: string;
}

export interface Facts {
  /** things that must be exactly as whoever changed them left them */
  said: Map<string, Value>;
  /** where things are drawn: the last one to move them wins */
  layout: Map<string, string>;
  rows: Map<string, RowView>;
  /** by pin: the pins wired to it, from whichever end it is written */
  wires: Map<string, Set<string>>;
  /** the shields that are grounded at a pin */
  grounds: Map<string, Set<string>>;
  /** by net: the rows on it */
  nets: Map<string, Set<string>>;
  /** by table: the pins of its wires */
  tables: Map<string, string>;
  /** splices of both kinds, where one wire more takes nothing from another */
  hubs: Set<string>;
  /** tables with rows that nothing tells from the others: see `rowKeys` */
  doubled: Set<string>;
}

const LAYOUT: Record<string, ReadonlySet<string>> = {
  node: new Set(["x", "y", "facing"]),
  segment: new Set(["points", "flip"]),
  inline: new Set(["t"]),
  table: new Set(["x", "y", "collapsed"]),
  module: new Set(["x", "y", "side"]),
};
/** fields of a table that are read apart, or worked out from the rest of the drawing */
const TABLE_READ = new Set(["id", "head", "rows", "beyond", "connector"]);
const DOC_READ = new Set([
  "version",
  "meta",
  "nodes",
  "segments",
  "inlines",
  "tables",
  "modules",
  "nets",
  "cables",
  "schematic",
  "scale",
]);

const text = (value: unknown): string => stable(value) ?? "";

/** JSON with the fields in the order of the alphabet, so that two equal things read the same. */
export function stable(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** The roles of a column whose cells say something about the wire. */
const WIRE_ROLES = ["cavity", "termination", "type", "net", "cable", "length", "color", "section"] as const;

export function facts(doc: HarnessDoc): Facts {
  const out: Facts = {
    said: new Map(),
    layout: new Map(),
    rows: new Map(),
    wires: new Map(),
    grounds: new Map(),
    nets: new Map(),
    tables: new Map(),
    hubs: new Set(doc.nodes.filter(isSpliceNode).map((n) => `<${n.id}>`)),
    doubled: new Set(),
  };
  const { said, layout } = out;
  const add = (key: string, by = 1): void =>
    void said.set(key, ((said.get(key) as number | undefined) ?? 0) + by);

  const fields = (kind: string, id: string, entity: object, skip: ReadonlySet<string>): void => {
    said.set(`${kind}/${id}`, 1);
    for (const [name, value] of Object.entries(entity)) {
      if (skip.has(name) || value === undefined) continue;
      (LAYOUT[kind]!.has(name) ? layout : said).set(`${kind}/${id}/${name}`, text(value));
    }
  };
  const id = new Set(["id"]);
  for (const node of doc.nodes) fields("node", node.id, node, id);
  for (const segment of doc.segments) fields("segment", segment.id, segment, id);
  for (const inline of doc.inlines) fields("inline", inline.id, inline, id);
  for (const module of doc.modules ?? []) {
    fields("module", module.id, module, new Set(["id", "sockets"]));
    for (const { pins, id: socket, ...rest } of module.sockets) {
      const at = `module/${module.id}/${socket}`;
      said.set(at, 1);
      for (const [name, value] of Object.entries(rest)) said.set(`${at}/${name}`, text(value));
      for (const { pin, ...what } of pins) said.set(`${at}/pin ${pin}`, text(what));
    }
  }
  for (const [name, value] of Object.entries(doc.meta)) said.set(`meta/${name}`, text(value));
  for (const [name, value] of Object.entries(doc)) {
    if (!DOC_READ.has(name) && value !== undefined) said.set(`doc/${name}`, text(value));
  }
  if (doc.scale) layout.set("doc/scale", text(doc.scale));
  for (const [name, at] of Object.entries(doc.schematic ?? {})) layout.set(`schematic/${name}`, text(at));
  for (const [kind, list] of [
    ["net", doc.nets],
    ["cable", doc.cables],
  ] as const) {
    if (list) said.set(`doc/${kind}s`, 1);
    const seen = new Map<string, number>();
    for (const { name, ...rest } of list ?? []) {
      // two of one name in an old file are told apart by their order
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      const at = `${kind}/${name}${n > 1 ? ` (${n})` : ""}`;
      said.set(at, 1);
      for (const [field, value] of Object.entries(rest)) {
        if (value !== undefined) said.set(`${at}/${field}`, text(value));
      }
    }
  }

  const owners = cavityTables(doc);
  const place = places(doc, owners);
  for (const { name, grounds } of doc.cables ?? []) {
    for (const { end, to } of grounds ?? []) {
      const [, connector, cavity] = /^(.*?)\.(.*)$/.exec(to) ?? [];
      if (cavity) into(out.grounds, `${place(connector!)}.${cavity}`, `${name} at ${end}`);
    }
  }
  const pinTables = new Map(owners.map((ct) => [ct.table, ct]));
  const unit = wireUnitOf(doc);
  const nets = new Map(
    (doc.nets ?? []).map((n) => [n.name.trim().toLowerCase(), `${n.color}|${n.size ?? ""}`]),
  );
  const typeOf = new Map<string, string>();
  for (const ct of owners) typeOf.set(place(ct.owner) ?? "", ct.table.connector?.type ?? "");

  for (const table of doc.tables) {
    const at = `table/${table.id}`;
    fields("table", table.id, table, TABLE_READ);
    if (table.connector) said.set(`${at}/connector type`, table.connector.type);
    const mark = markColumn(table);
    if (isCatalog(table)) {
      const names = catalogFields(table.kind);
      for (const row of table.rows) {
        const own = `${at}/${(row[0] ?? "").trim()}`;
        add(own);
        names.forEach((name, col) => {
          if (!isDerivedColumn(table.kind, col)) add(`${own}/${name}: ${row[col] ?? ""}`);
        });
      }
      continue;
    }
    for (const heading of table.head ?? []) if (heading !== MARK) add(`${at}/heading ${heading}`);
    const ct = pinTables.get(table);
    const cols = tableColumns(table);
    const named = new Set<number>(ct ? WIRE_ROLES.flatMap((role) => cols[role] ?? []) : []);
    if (ct) for (const col of [cols.dest, cols.destPin]) if (col !== undefined) named.add(col);
    if (mark >= 0) named.add(mark);
    const keyOf = rowKeys(table, cols, mark, !!ct);
    if (ct && table.rows.some((row) => keyOf(row) === null)) out.doubled.add(at);
    const sizes = columnUnit(table.head?.[cols.section ?? -1], unit);

    for (const row of table.rows) {
      const goes = ct ? goesTo(row, ct, place) : "";
      const cavity = cell(row, cols.cavity);
      const pin = ct && cavity ? `${place(ct.owner)}.${cavity}` : "";
      if (pin && goes) {
        add(`wire ${[pin, goes].sort().join(" to ")}`);
        into(out.wires, pin, goes);
        // two wires meet in a pin, and not in a dash or in a connector that is named without one
        if (/^<.*>\../.test(goes)) into(out.wires, goes, pin);
        out.tables.set(table.id, `${out.tables.get(table.id) ?? ""}${pin}>${goes};`);
      }
      const key = keyOf(row);
      if (key === null) {
        // under its headings: a column more or less does not make it another row
        const cells = row.flatMap((value, col) =>
          value.trim() ? [`${table.head?.[col]?.trim() || col} ${value}`] : [],
        );
        add(`${at}/a row saying ${cells.join(" | ")}`);
        continue;
      }
      const own = `${at}/${key}`;
      said.set(own, 1);
      row.forEach((value, col) => {
        if (!named.has(col) && value.trim()) add(`${own}/text ${value}`);
      });
      if (!ct) continue;
      for (const role of WIRE_ROLES) {
        const value = cols[role] === undefined ? "" : (row[cols[role]] ?? "");
        if (value) said.set(`${own}/${role}`, role === "section" ? `${value} (${sizes})` : value);
      }
      if (goes) said.set(`${own}/goes to`, goes);
      const net = cell(row, cols.net).toLowerCase();
      if (net) into(out.nets, net, own);
      out.rows.set(own, {
        table: table.id,
        pin,
        goes,
        types: `${table.connector?.type ?? ""}|${typeOf.get(connectorOf(goes)) ?? ""}`,
        net: nets.get(net) ?? "",
      });
    }
  }
  return out;
}

function into(map: Map<string, Set<string>>, key: string, value: string): void {
  const known = map.get(key);
  if (known) known.add(value);
  else map.set(key, new Set([value]));
}

/** What a row is known by, or null for one that nothing tells from the others. */
function rowKeys(
  table: Table,
  cols: TableColumns,
  mark: number,
  pins: boolean,
): (row: string[]) => string | null {
  if (mark >= 0) return (row) => `row ${row[mark] ?? ""}`;
  if (!pins) return () => null;
  const count = new Map<string, number>();
  for (const row of table.rows)
    count.set(cell(row, cols.cavity), (count.get(cell(row, cols.cavity)) ?? 0) + 1);
  return (row) => {
    const cavity = cell(row, cols.cavity);
    return cavity && count.get(cavity) === 1 ? `cavity ${cavity}` : null;
  };
}

export const connectorOf = (pin: string): string => pin.replace(/\.[^.]*$/, "");

/** Finds what a name in a table stands for: the id of the connector, or of its table when none is drawn. */
export function places(
  doc: HarnessDoc,
  tables: readonly CavityTable[] = cavityTables(doc),
): (name: string) => string | undefined {
  const byName = new Map<string, string>();
  for (const ct of tables) {
    if (!byName.has(ct.owner))
      byName.set(ct.owner, `<${nodeForTable(doc, ct.table)?.id ?? `table ${ct.table.id}`}>`);
  }
  for (const node of doc.nodes) {
    const name = node.name.trim();
    if (name && !byName.has(name)) byName.set(name, `<${node.id}>`);
  }
  return (name) => byName.get(name);
}

/** Where a row sends its wire: a pin or a splice by id, or the text of it when nothing on the drawing is called that. */
export function goesTo(row: string[], ct: CavityTable, place: (name: string) => string | undefined): string {
  const dest = resolveDest(row, ct.cols);
  if (dest) {
    const there = place(dest.connector);
    return there ? `${there}.${dest.cavity}` : `"${dest.connector}.${dest.cavity}"`;
  }
  const loose = rowDest(row, ct.cols);
  if (loose.kind === "name") return place(loose.name) ?? `"${loose.name}"`;
  const written = cell(row, ct.cols.dest);
  return written ? `"${written}"` : "";
}

/* ------------------------------ new ids ------------------------------ */

function idsOf(doc: HarnessDoc): { kind: string; id: string }[] {
  const out: { kind: string; id: string }[] = [];
  const add = (kind: string, id: string): void => void out.push({ kind, id });
  for (const n of doc.nodes) add("node", n.id);
  for (const s of doc.segments) add("segment", s.id);
  for (const i of doc.inlines) add("inline", i.id);
  for (const t of doc.tables) add("table", t.id);
  for (const m of doc.modules ?? []) {
    add("module", m.id);
    for (const s of m.sockets) add("socket", s.id);
  }
  for (const t of doc.tables) {
    const col = markColumn(t);
    if (col >= 0) for (const row of t.rows) add("row", row[col] ?? "");
  }
  return out;
}

/**
 * The drawing after an edit, with the ids that edit made written as "the first new
 * node" and so on. The same edit made twice has other ids each time.
 */
export function withPlainIds(before: HarnessDoc, after: HarnessDoc): HarnessDoc {
  const known = new Set(idsOf(before).map(({ kind, id }) => `${kind} ${id}`));
  const names = new Map<string, string>();
  const count = new Map<string, number>();
  for (const { kind, id } of idsOf(after)) {
    if (!id || known.has(`${kind} ${id}`) || names.has(id)) continue;
    const n = (count.get(kind) ?? 0) + 1;
    count.set(kind, n);
    names.set(id, `new ${kind} ${n}`);
  }
  if (!names.size) return after;
  return JSON.parse(JSON.stringify(after), (_key, value: unknown) =>
    typeof value === "string" ? (names.get(value) ?? value) : value,
  ) as HarnessDoc;
}
