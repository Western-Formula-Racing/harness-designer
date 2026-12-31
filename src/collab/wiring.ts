/**
 * What the tables say about every wire, in names that stay the same when a row
 * moves or a connector gets another name: `C3.5` is the row of cavity 5 in the
 * table of a certain connector. Two edits put together are right when this has
 * stayed what each of the two people saw.
 */
import {
  cavityTables,
  cell,
  isAutoLinkEnabled,
  isFreeRow,
  rowDest,
  rowTowards,
  tableColumns,
  type CavityTable,
} from "@/core/cavity";
import { canLine } from "@/core/cansplice";
import { nodeForTable } from "@/core/doc";
import { endpointConnector } from "@/core/routing";
import { columnUnit, wireUnitOf } from "@/core/wiresize";
import type { HarnessDoc } from "@/core/types";
import { rowId } from "./rows";
import { cellRoles, refsOf } from "./state";

/** One row of a cavity table, which is one end of a wire. */
export interface WireEnd {
  /** what its table is called in keys, and the row in it */
  table: string;
  row: string;
  /** the connector it belongs to and the name that connector has */
  owner: string;
  name: string;
  /** the connector and the cavity */
  pin: string;
  /** where the wire goes: rows, a splice, or the text as it is written when nothing answers to it */
  to: string;
  /** the connectors and tables of the name it goes to, `node/n4` and `table/t2` */
  reaches: string[];
  /** the row at the other end, as `<table>/<row>` */
  far: string | null;
  /** the pin it goes to, whether or not there is a row for it */
  aim: string | null;
  /** the other end does not say that it goes here */
  half: boolean;
}

export interface Wiring {
  /** by `<table>/<row>` */
  ends: Map<string, WireEnd>;
  /** the rows of each pin: one for every wire crimped into it */
  pins: Map<string, WireEnd[]>;
  /** the rows that send a wire to each pin */
  aimed: Map<string, WireEnd[]>;
  /** connectors by name, as they are called in keys. More than one is a fault, and then all of them count. */
  named: Map<string, string[]>;
  /** what the rows with the pins of a name belong to: a connector, or a table that has none */
  owners: Map<string, Set<string>>;
}

export const rowAt = (table: string, row: string): string => `${table}/${row}`;

const push = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

export function wiringOf(doc: HarnessDoc): Wiring {
  const tableRefs = new Map(refsOf("tables", doc.tables).map((ref, i) => [doc.tables[i]!, ref]));
  const nodeRefs = new Map(refsOf("nodes", doc.nodes).map((ref, i) => [doc.nodes[i]!, ref]));
  const named = new Map<string, string[]>();
  for (const [node, ref] of nodeRefs) if (node.name.trim()) push(named, node.name.trim(), `node/${ref}`);

  const tables = cavityTables(doc);
  const byOwner = new Map<string, CavityTable[]>();
  for (const ct of tables) push(byOwner, ct.owner, ct);

  const refOfRow = (ct: CavityTable, row: string[]): string => rowAt(tableRefs.get(ct.table)!, rowId(row)!);
  const reached = (name: string): string[] => [
    ...(named.get(name) ?? []),
    ...(byOwner.get(name) ?? []).map((ct) => `table/${tableRefs.get(ct.table)}`),
  ];

  interface Target {
    to: string;
    reaches: string[];
    aim?: string;
    far?: { ct: CavityTable; row: string[] };
  }

  /** Where a row sends its wire, and the row there. */
  const target = (ct: CavityTable, row: string[]): Target => {
    const dest = rowDest(row, ct.cols);
    if (dest.kind === "none") return { to: "", reaches: [] };
    if (dest.kind === "name") {
      const name = endpointConnector(dest.name);
      const reaches = reached(name);
      const text = reaches.length && dest.name === name ? "" : dest.name;
      return { to: `${reaches.join(" ")} ${text}`, reaches };
    }
    const reaches = reached(dest.connector);
    const there = byOwner.get(dest.connector)?.[0];
    const here = { connector: ct.owner, cavity: cell(row, ct.cols.cavity) };
    const far = there && rowTowards(there, dest.cavity, here);
    const aim = reaches.length ? `${reaches[0]}.${dest.cavity}` : undefined;
    if (far)
      return {
        to: `${reaches.join(" ")} ${refOfRow(there, far)}`,
        reaches,
        aim,
        far: { ct: there, row: far },
      };
    return { to: `${reaches.join(" ") || dest.connector} .${dest.cavity}`, reaches, aim };
  };

  const ends = new Map<string, WireEnd>();
  const pins = new Map<string, WireEnd[]>();
  const aimed = new Map<string, WireEnd[]>();
  const owners = new Map<string, Set<string>>();
  for (const ct of tables) {
    const node = nodeForTable(doc, ct.table);
    const table = tableRefs.get(ct.table)!;
    const owner = node ? `node/${nodeRefs.get(node)}` : `table/${table}`;
    owners.set(ct.owner, (owners.get(ct.owner) ?? new Set()).add(owner));
    for (const row of ct.table.rows) {
      const cavity = cell(row, ct.cols.cavity);
      const { to, reaches, aim, far } = target(ct, row);
      const end: WireEnd = {
        table,
        row: rowId(row)!,
        owner,
        name: ct.owner,
        pin: `${owner}.${cavity}`,
        to,
        reaches,
        far: far ? refOfRow(far.ct, far.row) : null,
        aim: aim ?? null,
        // a table left out of the linking is a note, and nobody writes its wires at the other end
        half:
          !!far &&
          isAutoLinkEnabled(ct.table) &&
          isAutoLinkEnabled(far.ct.table) &&
          (isFreeRow(far.row, far.ct.cols) || target(far.ct, far.row).far?.row !== row),
      };
      ends.set(rowAt(table, end.row), end);
      if (cavity) push(pins, end.pin, end);
      if (end.aim) push(aimed, end.aim, end);
    }
  }
  return { ends, pins, aimed, named, owners };
}

/** The rows of a pin as it is written, `C1.3`. */
export function rowsOfPin({ owners, pins }: Wiring, pin: unknown): WireEnd[] {
  if (typeof pin !== "string") return [];
  const at = pin.indexOf(".");
  if (at < 0) return [];
  const cavity = pin.slice(at + 1).trim();
  return [...(owners.get(pin.slice(0, at).trim()) ?? [])].flatMap(
    (owner) => pins.get(`${owner}.${cavity}`) ?? [],
  );
}

/** What one row says. */
export interface RowFacts {
  /** which pin it is, where its wire goes and what that wire is */
  wire: Map<string, string>;
  /** the rest, which no wire depends on */
  text: Map<string, string>;
}

/**
 * Everything the rows of all tables say, by `<table>/<row>`. A cell goes by what
 * its column is for and not by the number of it: a value in a column that has
 * become another one, or a bare size in a drawing that has changed its unit, is
 * not the same any more. What is only counted is left out.
 */
export function rowFacts(doc: HarnessDoc, wiring: Wiring): Map<string, RowFacts> {
  const facts = new Map<string, RowFacts>();
  const unit = wireUnitOf(doc);
  const refs = refsOf("tables", doc.tables);
  doc.tables.forEach((table, i) => {
    const role = cellRoles(table);
    const { section } = tableColumns(table);
    const head = (table.head ?? []).map((heading) => heading.trim().toLowerCase());
    const columns = Array.from(
      { length: Math.max(head.length, ...table.rows.map((row) => row.length)) },
      (_, col) => {
        const heading = head[col] ?? "";
        const nth = head.slice(0, col).filter((other) => other === heading).length;
        const name = `${heading || col} ${nth} ${col === section ? columnUnit(heading, unit) : ""}`;
        return { name, role: role(col) };
      },
    );
    for (const row of table.rows) {
      const at = rowAt(refs[i]!, rowId(row)!);
      const said: RowFacts = { wire: new Map(), text: new Map() };
      const end = wiring.ends.get(at);
      if (end) said.wire.set("pin", end.pin).set("to", end.to);
      row.forEach((value, col) => {
        const { name, role } = columns[col]!;
        if (value === "" || role === "counted") return;
        said[role === "text" || role === "signal" ? "text" : "wire"].set(`in ${name}`, value);
        const line = role === "signal" && canLine(value);
        if (line) said.wire.set("on the bus", `${line.bus} ${line.conductor}`);
      });
      facts.set(at, said);
    }
  });
  for (const { name, grounds } of doc.cables ?? []) {
    for (const { end, to } of grounds ?? []) {
      for (const { table, row } of rowsOfPin(wiring, to))
        facts.get(rowAt(table, row))?.wire.set(`shield of ${name}`, end);
    }
  }
  return facts;
}
