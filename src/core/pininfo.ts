/**
 * What a pin is and where its wire goes, in the words somebody holding the
 * connector would use: `24V` to `ECU`. A splice on the way is not an answer to
 * that, so the wire is followed through it to the connectors on the other side.
 */
import { cavityTables, cell, destLabel, isBlankCell, resolveDest, tableColumns } from "./doc";
import type { TableColumns } from "./doc";
import { buildNetGraph, rowNet } from "./netgraph";
import type { Beyond, HarnessDoc, Table } from "./types";
import { columnUnit, parseSize, unitLabel, wireUnitOf } from "./wiresize";

export interface PinInfo {
  /** its net, or what the table calls its circuit; empty when neither is written */
  what: string;
  /** the names of what it is wired to, each once; empty when it has no wire */
  to: string[];
  /** the cavities or ends its own wires reach, `C3.2`, or `S1 → C3.2` through a splice */
  ends: string[];
  /** the size of its wire, with the unit */
  size: string;
}

function indexPins(table: Table) {
  const cols = tableColumns(table);
  const byCavity = new Map<string, { row: string[]; index: number }[]>();
  table.rows.forEach((row, index) => {
    const pin = cell(row, cols.cavity);
    const entries = byCavity.get(pin) ?? [];
    entries.push({ row, index });
    byCavity.set(pin, entries);
  });
  return { cols, byCavity };
}

/** Answers for the pins of any table of one drawing. The wires are read once, and only if asked. */
export function pinInfo(doc: HarnessDoc): (table: Table, cavity: string) => PinInfo {
  const drawing = wireUnitOf(doc);
  /** A heading that names the unit leaves it out of the cells, and here there is no heading to be seen. */
  const withUnit = (size: string, heading: string | undefined): string => {
    const unit = columnUnit(heading, drawing);
    const parsed = parseSize(size, unit);
    return parsed ? `${parsed.figure} ${unitLabel(parsed.unit ?? unit)}` : size;
  };
  const tables = new Map<Table, ReturnType<typeof indexPins>>();
  let wiring: ReturnType<typeof readWiring> | undefined;
  return (table, cavity) => {
    const { links, pins, passes, owners } = (wiring ??= readWiring(doc));
    let indexed = tables.get(table);
    if (!indexed) {
      indexed = indexPins(table);
      tables.set(table, indexed);
    }
    const { cols, byCavity } = indexed;
    const rows = byCavity.get(cavity) ?? [];
    const written = (col: number | undefined): string =>
      rows.map(({ row }) => cell(row, col)).find((value) => !isBlankCell(value)) ?? "";

    const id = `${owners.get(table.id) ?? ""}.${cavity}`;
    // a second table of the same connector, and one left out of the wiring, are read as they are written
    const own = pins.get(id)?.ct.table.id === table.id;
    const ends = new Set(own ? links.get(id) : []);
    const to = new Set<string>();
    const seen = new Set([id]);
    const follow = (point: string): void => {
      if (seen.has(point)) return;
      seen.add(point);
      const pin = pins.get(point);
      if (pin) to.add(pin.connector);
      else if (passes.has(point)) {
        const before = to.size;
        const onward = [...(links.get(point) ?? [])].filter((next) => !seen.has(next));
        onward.forEach(follow);
        // one that leads nowhere yet is as far as the wire goes
        if (!onward.length && to.size === before) to.add(point);
      } else to.add(point);
    };
    [...ends].forEach(follow);
    // what is written but leads to nothing the drawing has is still what was meant
    for (const { row } of rows) {
      const label = destLabel(row, cols);
      if (!label || ends.has(label) || label === id) continue;
      const name = nameIn(row, cols, label);
      if (own && ends.has(name)) continue;
      ends.add(label);
      to.add(name);
    }
    return {
      what: rows.map(({ row }) => rowNet(row, cols.net)).find(Boolean) || written(cols.func),
      // through a splice it also reaches pins beside it, which is not where it goes
      to: to.size > 1 ? [...to].filter((name) => name !== owners.get(table.id)) : [...to],
      ends: [...ends].map((end) => {
        if (!table.beyond) return end;
        const at = rows.find(({ row }) => destLabel(row, cols) === end);
        const beyond = at && table.beyond[at.index];
        if (!beyond) return end;
        const { to: name, pins: cavities } = beyond;
        return `${end} → ${cavities ? cavities.replace(/(^|, )/g, `$1${name}.`) : name}`;
      }),
      size: withUnit(written(cols.section), table.head?.[cols.section ?? -1]),
    };
  };
}

const nameIn = (row: string[], cols: TableColumns, label: string): string =>
  resolveDest(row, cols)?.connector ?? label;

function readWiring(doc: HarnessDoc) {
  const graph = buildNetGraph(doc);
  const links = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => {
    const known = links.get(from);
    if (known) known.add(to);
    else links.set(from, new Set([to]));
  };
  for (const { a, b } of graph.wires) {
    link(a, b);
    link(b, a);
  }
  // a ring or a faston is where a wire ends, even with others on the same stud
  const splices = doc.nodes.filter((n) => n.style === "splice").map((n) => n.name.trim());
  const passes = new Set(splices.filter((name) => graph.hubs.has(name)));
  const owners = new Map(cavityTables(doc).map((ct) => [ct.table.id, ct.owner]));
  return { links, passes, owners, pins: graph.pins };
}

/** How many ends are written out in a cell; a ground can have dozens. */
const SHOWN = 3;

/**
 * Writes beside every wire that goes to a splice the pins it comes out at, so
 * that a table says `S1 → ECU`, pin `18`, and not only `S1`. They are worked out and not
 * typed: the cell itself goes on holding the splice, which is where the wire is
 * cut to.
 */
export function syncBeyond(doc: HarnessDoc): void {
  const spliced = doc.nodes.some((node) => node.style === "splice");
  const wiring = spliced ? readWiring(doc) : undefined;
  for (const table of doc.tables) {
    const beyond = wiring ? beyondOf(table, wiring) : {};
    if (Object.keys(beyond).length) table.beyond = beyond;
    else delete table.beyond;
  }
}

function beyondOf(table: Table, wiring: ReturnType<typeof readWiring>): Record<string, Beyond> {
  const { links, pins, passes, owners } = wiring;
  const owner = owners.get(table.id);
  const out: Record<string, Beyond> = {};
  if (!owner) return out;
  const cols = tableColumns(table);
  table.rows.forEach((row, index) => {
    const splice = destLabel(row, cols);
    if (!passes.has(splice)) return;
    const seen = new Set([`${owner}.${cell(row, cols.cavity)}`, splice]);
    const found: string[] = [];
    // a set goes on giving what is added to it while it is walked
    const through = new Set([splice]);
    for (const at of through) {
      for (const next of links.get(at) ?? []) {
        if (passes.has(next)) through.add(next);
        else if (!seen.has(next)) {
          seen.add(next);
          found.push(next);
        }
      }
    }
    // the other pins of this same connector are seen in this table: they are not where the wire goes
    const elsewhere = found.filter((end) => pins.get(end)?.connector !== owner);
    const ends = elsewhere.length ? elsewhere : found;
    if (!ends.length) return;
    const shown = ends.slice(0, ends.length > SHOWN ? SHOWN : undefined);
    const more = ends.length > shown.length ? ` +${ends.length - shown.length}` : "";
    const at = shown.map((end) => pins.get(end));
    const first = at[0]?.connector;
    // all on one connector it is said the way any other wire is: the connector here, its pins there
    out[index] =
      first && cols.destPin !== undefined && at.every((pin) => pin?.connector === first)
        ? { to: first, pins: at.map((pin) => pin?.cavity).join(", ") + more }
        : { to: shown.join(", ") + more };
  });
  return out;
}
