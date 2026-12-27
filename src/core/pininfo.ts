/**
 * What a pin is and where its wire goes, in the words somebody holding the
 * connector would use: `24V` to `ECU`. A splice on the way is not an answer to
 * that, so the wire is followed through it to the connectors on the other side.
 */
import { cavityTables, cell, destLabel, isBlankCell, resolveDest, tableColumns } from "./doc";
import type { TableColumns } from "./doc";
import { buildNetGraph, rowNet } from "./netgraph";
import type { HarnessDoc, Table } from "./types";
import { columnUnit, parseSize, unitLabel, wireUnitOf } from "./wiresize";

export interface PinInfo {
  /** its net, or what the table calls its circuit; empty when neither is written */
  what: string;
  /** the names of what it is wired to, each once; empty when it has no wire */
  to: string[];
  /** the cavities or ends its own wires reach, `C3.2` or `S1` */
  ends: string[];
  /** the size of its wire, with the unit */
  size: string;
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
  let wiring: ReturnType<typeof readWiring> | undefined;
  return (table, cavity) => {
    const { links, pins, passes, owners } = (wiring ??= readWiring(doc));
    const cols = tableColumns(table);
    const rows = table.rows.filter((row) => cell(row, cols.cavity) === cavity);
    const written = (col: number | undefined): string =>
      rows.map((row) => cell(row, col)).find((value) => !isBlankCell(value)) ?? "";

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
    for (const row of rows) {
      const label = destLabel(row, cols);
      if (!label || ends.has(label) || label === id) continue;
      const name = nameIn(row, cols, label);
      if (own && ends.has(name)) continue;
      ends.add(label);
      to.add(name);
    }
    return {
      what: rows.map((row) => rowNet(row, cols.net)).find(Boolean) || written(cols.func),
      to: [...to],
      ends: [...ends],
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
