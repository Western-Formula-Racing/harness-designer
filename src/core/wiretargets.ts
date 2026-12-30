/**
 * Where the wire of a pin can go: the connectors and splices of the drawing,
 * those on the net of the wire first and then those its own connector is joined
 * to by branches, and the pins of one of them with what is already on each.
 */
import { findTable } from "./doc";
import {
  cavityTables,
  cell,
  destLabel,
  isFreeRow,
  ownerName,
  resolveDest,
  tableColumns,
  type CavityTable,
} from "./cavity";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import { parseEnd } from "./rewire";
import { namedNodes } from "./routing";
import type { HarnessDoc } from "./types";

export interface WireTarget {
  name: string;
  /** it has a cavity table, so the wire has to say which pin; a splice or a ring takes it as it is */
  hasPins: boolean;
  free: number;
  total: number;
  /** a name that a cell can refer to: one with a space in it cannot be told from what follows it */
  usable: boolean;
}

export interface WireTargets {
  /** the net of the wire, when it has one */
  net: string;
  /** on that net already, wherever they are: the ones with a free pin on it come first */
  sameNet: WireTarget[];
  /** joined to this connector by branches, however many junctions there are on the way */
  joined: WireTarget[];
  others: WireTarget[];
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Every place the wire of this row could go. */
export function wireTargets(doc: HarnessDoc, tableId: string, rowIndex: number): WireTargets {
  const table = findTable(doc, tableId);
  const own = table ? ownerName(doc, table) : "";
  const net = table ? rowNet(table.rows[rowIndex], tableColumns(table).net) : "";
  const onNet = net ? hubsOn(doc, net) : new Set<string>();
  const freeOnNet = new Set<string>(onNet);
  const nodes = namedNodes(doc);
  const pins = new Map<string, { free: number; total: number }>();
  const tables = cavityTables(doc);
  const pointed = pointedPins(tables);
  for (const ct of tables) {
    if (pins.has(ct.owner)) continue;
    const count = listPins(ct, pointed.get(ct.owner));
    const same = net ? count.filter((p) => netKey(p.net) === netKey(net)) : [];
    if (same.length) onNet.add(ct.owner);
    if (same.some((p) => !p.to)) freeOnNet.add(ct.owner);
    pins.set(ct.owner, { free: count.filter((p) => !p.to).length, total: count.length });
  }
  const names = [...nodes].filter(([, node]) => node.kind === "connector" || node.style === "splice");
  // a table can be filled in before its connector has been drawn
  const all = new Set([...names.map(([name]) => name), ...pins.keys()]);
  all.delete(own);

  const near = reach(doc, nodes.get(own)?.id);
  const out: WireTargets = { net, sameNet: [], joined: [], others: [] };
  for (const name of [...all].sort(byName.compare)) {
    const count = pins.get(name);
    const node = nodes.get(name);
    const list = onNet.has(name) ? out.sameNet : node && near.has(node.id) ? out.joined : out.others;
    list.push({
      name,
      hasPins: !!count,
      free: count?.free ?? 0,
      total: count?.total ?? 0,
      usable: !!parseEnd(name) && !name.includes("."),
    });
  }
  // the order `suggestedWires` chooses in, so that what it offers is the first of the list
  const rank = ({ name, hasPins }: WireTarget): number =>
    (freeOnNet.has(name) ? 4 : 0) + (near.has(nodes.get(name)?.id ?? "") ? 1 : 0) + (hasPins ? 0 : 2);
  out.sameNet.sort((a, b) => rank(b) - rank(a));
  return out;
}

/** The splices and rings on a net. They have no Net cell: they are on the one of the pins wired to them. */
function hubsOn(doc: HarnessDoc, net: string): Set<string> {
  const graph = buildNetGraph(doc);
  const roots = new Set<string>();
  for (const pin of graph.pins.values()) {
    if (pin.rows.some((row) => netKey(rowNet(row, pin.ct.cols.net)) === netKey(net))) {
      roots.add(graph.rootOf(pin.id));
    }
  }
  return new Set([...graph.hubs].filter((name) => roots.has(graph.rootOf(name))));
}

/** Everything the branches lead to from a node. Mated connectors are not passed through: no wire is. */
export function reach(doc: HarnessDoc, from: string | undefined): Set<string> {
  const seen = new Set<string>(from ? [from] : []);
  const links = new Map<string, string[]>();
  for (const { a, b } of doc.segments) {
    links.set(a, [...(links.get(a) ?? []), b]);
    links.set(b, [...(links.get(b) ?? []), a]);
  }
  // a set goes on giving what is added to it while it is walked
  for (const id of seen) for (const next of links.get(id) ?? []) seen.add(next);
  return seen;
}

export interface TargetPin {
  cavity: string;
  net: string;
  /** where its wire goes, when it has one and no free row for another */
  to: string;
}

/** The pins of a connector, in the order its table has them. */
export function pinsOf(doc: HarnessDoc, connector: string): TargetPin[] {
  const tables = cavityTables(doc);
  const ct = tables.find((c) => c.owner === connector);
  return ct ? listPins(ct, pointedPins(tables).get(connector)) : [];
}

/** By connector and pin, where each wire comes from: a wire can be written at its other end alone. */
function pointedPins(tables: readonly CavityTable[]): Map<string, Map<string, string>> {
  const pointed = new Map<string, Map<string, string>>();
  for (const other of tables) {
    for (const row of other.table.rows) {
      const dest = resolveDest(row, other.cols);
      const from = cell(row, other.cols.cavity);
      if (!dest || !from) continue;
      let pins = pointed.get(dest.connector);
      if (!pins) pointed.set(dest.connector, (pins = new Map<string, string>()));
      if (!pins.has(dest.cavity)) pins.set(dest.cavity, `${other.owner}.${from}`);
    }
  }
  return pointed;
}

/** The pins of one table, given the wires written to it from elsewhere. */
function listPins(ct: CavityTable, pointed: ReadonlyMap<string, string> | undefined): TargetPin[] {
  const out = new Map<string, TargetPin>();
  for (const row of ct.table.rows) {
    const cavity = cell(row, ct.cols.cavity);
    if (!cavity) continue;
    const net = rowNet(row, ct.cols.net);
    const free = isFreeRow(row, ct.cols);
    const known = out.get(cavity);
    if (!known) {
      out.set(cavity, { cavity, net, to: free ? (pointed?.get(cavity) ?? "") : destLabel(row, ct.cols) });
      continue;
    }
    known.net ||= net;
    // a second row for a cavity is room for a second wire
    if (free) known.to = "";
  }
  return [...out.values()];
}

/** The pins of `connector` for the wire of a row: the free ones on the row's net apart, and first. */
export function pinsFor(
  doc: HarnessDoc,
  tableId: string,
  rowIndex: number,
  connector: string,
): { net: string; sameNet: TargetPin[]; rest: TargetPin[] } {
  const table = findTable(doc, tableId);
  const net = table ? rowNet(table.rows[rowIndex], tableColumns(table).net) : "";
  const pins = pinsOf(doc, connector);
  const same = (pin: TargetPin): boolean => !!net && !pin.to && netKey(pin.net) === netKey(net);
  return { net, sameNet: pins.filter(same), rest: pins.filter((pin) => !same(pin)) };
}
