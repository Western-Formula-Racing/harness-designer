/**
 * What must be true of a shared drawing, worked out without anything of the
 * code that is tested but the names of rows. It reads the tables with its own
 * eyes on purpose: a mistake in how `src/collab` reads a wire must not hide here.
 */
import { rowId } from "@/collab/rows";
import { settle } from "@/core/settled";
import { diff, fromState, toState } from "@/collab/state";
import type { State } from "@/collab/types";
import type { HarnessDoc, Table } from "@/core/types";
import { validateDoc } from "@/core/validate";

const COLUMNS = {
  pin: /^(cavity|pin|cav)$/i,
  to: /^(to|dest|destination|from\s*\/\s*to)$/i,
  toPin: /^(pin|to pin|dest pin)$/i,
  colour: /^colou?r/i,
  size: /^(section|gauge|size|wire size|awg)/i,
  net: /^net$/i,
  cable: /^cable$/i,
  length: /^length/i,
  termination: /^termination/i,
} as const;

const column = (table: Table, name: keyof typeof COLUMNS): number =>
  (table.head ?? []).findIndex(
    (heading, i) => COLUMNS[name].test(heading.trim()) && (name !== "toPin" || i > column(table, "to")),
  );
const at = (table: Table, row: readonly string[], name: keyof typeof COLUMNS): string =>
  (row[column(table, name)] ?? "").trim().replace(/^-$/, "");

const ownerOf = (doc: HarnessDoc, table: Table) =>
  doc.nodes.find((node) => node.id === table.node) ??
  doc.nodes.find((node) => node.name && node.name === (table.title ?? "").trim());

export interface Seen {
  /** by row: which pin it is and what its wire is, as one text */
  wires: Map<string, string>;
  readonly problems: Set<string>;
}

/** Looks at a drawing. Things that `known` does not have are called by name, for their ids are made up on the spot. */
export function look(doc: HarnessDoc, known: HarnessDoc = doc): Seen {
  const ids = new Set([...known.nodes, ...known.tables].map(({ id }) => id));
  const called = (id: string, name: string): string => (ids.has(id) ? id : `new ${name}`);
  const byName = new Map<string, string[]>();
  for (const node of doc.nodes) {
    if (node.name) byName.set(node.name, [...(byName.get(node.name) ?? []), called(node.id, node.name)]);
  }
  const wires = new Map<string, string>();
  const pointers = new Map<string, string>();
  for (const table of doc.tables) {
    if (column(table, "pin") < 0 || column(table, "to") < 0) continue;
    const node = ownerOf(doc, table);
    const owner = node ? called(node.id, node.name) : called(table.id, table.title ?? "");
    for (const row of table.rows) {
      let [to = "", pin = at(table, row, "toPin")] = [at(table, row, "to")];
      if (!pin && to.includes(".")) [to = "", pin = ""] = to.split(".");
      const here = `${owner}.${at(table, row, "pin")}`;
      const there = to && `${byName.get(to)?.join("+") ?? `"${to}"`}.${pin}`;
      // a heading that names a unit says what the sizes under it are, whatever the drawing is in
      const unit = /\bawg\b|\bmm/i.exec(table.head?.[column(table, "size")] ?? "")?.[0].toLowerCase();
      const size = at(table, row, "size") && `${at(table, row, "size")} ${unit ?? doc.wireUnit}`;
      const rest = (["colour", "net", "cable", "length", "termination"] as const).map((x) =>
        at(table, row, x),
      );
      wires.set(`${table.id}/${rowId(row)}`, [`${here} > ${there}`, size, ...rest].join(" | "));
      if (table.autoLink !== false && there) pointers.set(`${here} > ${there}`, `${table.id}/${rowId(row)}`);
    }
  }
  let found: Set<string> | undefined;
  return {
    wires,
    get problems() {
      return (found ??= problems(doc, pointers));
    },
  };
}

function problems(doc: HarnessDoc, pointers: ReadonlyMap<string, string>): Set<string> {
  const found = new Set(
    validateDoc(doc, (key, params) => `${key} ${JSON.stringify(params ?? {})}`).map((x) => x.message),
  );
  const nodes = new Set(doc.nodes.map(({ id }) => id));
  const dead = (what: string, id: string | undefined): void => {
    if (id && !nodes.has(id)) found.add(`${what} is on ${id}, which is not there`);
  };
  for (const segment of doc.segments) {
    dead(segment.id, segment.a);
    dead(segment.id, segment.b);
  }
  for (const node of doc.nodes) dead(node.id, node.mate);
  for (const table of doc.tables) dead(table.id, table.node);
  for (const module of doc.modules ?? []) for (const socket of module.sockets) dead(module.id, socket.node);
  for (const inline of doc.inlines) {
    if (!doc.segments.some(({ id }) => id === inline.seg)) found.add(`${inline.id} is on no branch`);
  }
  // a splice put into a line is a node with a table and a branch: without one of them it is half made
  for (const { id, style } of doc.nodes) {
    if (style !== "wiresplice" && style !== "cansplice") continue;
    if (!doc.tables.some(({ node }) => node === id)) found.add(`splice ${id} has no table`);
    if (!doc.segments.some(({ a, b }) => a === id || b === id)) found.add(`splice ${id} is on no branch`);
  }
  // a wire that is written at one end, and whose other end is a pin with a row of its own
  const pins = new Set([...pointers.keys()].map((wire) => wire.split(" > ")[0]!));
  for (const [wire, row] of pointers) {
    const [here, there] = wire.split(" > ") as [string, string];
    if (pins.has(there) && !pointers.has(`${there} > ${here}`)) found.add(`${row} has one end: ${wire}`);
  }
  for (const [what, names] of [
    ["connector", doc.nodes.map(({ name }) => name)],
    ["net", (doc.nets ?? []).map(({ name }) => name.toLowerCase())],
    ["cable", (doc.cables ?? []).map(({ name }) => name.toLowerCase())],
    ["id", [doc.nodes, doc.segments, doc.tables].flatMap((list) => list.map(({ id }) => id))],
  ] as const) {
    for (const name of names) {
      if (name && names.filter((x) => x === name).length > 1) found.add(`${what} ${name} is there twice`);
    }
  }
  return found;
}

/** The rows that are not the same in two drawings, with what the second says; undefined when it is gone there. */
export function changedRows(before: Seen, after: Seen): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const row of new Set([...before.wires.keys(), ...after.wires.keys()])) {
    if (before.wires.get(row) !== after.wires.get(row)) out.set(row, after.wires.get(row));
  }
  return out;
}

/**
 * What is wrong with an accepted edit. The drawing went from `was` to `is`, and
 * on the screen of whoever made it from `before` to `after`.
 */
export function faultsOf(was: Seen, is: Seen, before: Seen, after: Seen): string[] {
  const out: string[] = [];
  const meant = changedRows(before, after);
  for (const [row, wire] of meant) {
    if (is.wires.get(row) !== wire)
      out.push(`${row} should be ${wire ?? "gone"} and is ${is.wires.get(row) ?? "gone"}`);
  }
  for (const [row, wire] of changedRows(was, is)) {
    if (!meant.has(row))
      out.push(`${row} was ${was.wires.get(row) ?? "not there"} and became ${wire ?? "gone"}`);
  }
  for (const problem of is.problems) {
    if (!was.problems.has(problem) && !after.problems.has(problem)) out.push(`new problem: ${problem}`);
  }
  return out;
}

/** What is not at rest: what working the drawing out once more would change. */
export function restless(state: State): string[] {
  const copy = fromState(state);
  settle(copy);
  return diff(state, copy).map(({ key, value }) => `${key} would become ${JSON.stringify(value)}`);
}

/** A copy for trying something out. Its rows have the same names. */
export const copyOf = (doc: HarnessDoc): HarnessDoc => fromState(toState(doc));
