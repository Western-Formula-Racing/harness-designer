/**
 * Where a pin with a net and no wire probably goes: the match that the list
 * under To puts at the top, worked out for every pin at once so that it can be
 * shown without opening the list.
 *
 * It is only ever offered. Nothing of it is written in the document, so it is
 * not in the wire list, the check or an export until somebody takes it.
 */
import { cell, isFreeRow, resolveDest } from "./cavity";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import type { NetPin } from "./netgraph";
import { connectEnds, detailsConflict, parseEnd } from "./rewire";
import { namedNodes } from "./routing";
import type { HarnessDoc } from "./types";
import { reach } from "./wiretargets";

export type WireSuggestion =
  /** the one place that fits: `C3.2`, or a splice by its name */
  | { to: string; options?: never }
  /** how many fit equally well, which is for the person to choose from */
  | { options: number; to?: never };

export type RowSuggestions = ReadonlyMap<number, WireSuggestion>;

interface Place {
  to: string;
  connector: string;
  hub: boolean;
  root: string;
}

/** By table, what to suggest for each row that has a net and no wire. */
export function suggestedWires(doc: HarnessDoc): Map<string, Map<number, WireSuggestion>> {
  const out = new Map<string, Map<number, WireSuggestion>>();
  if (!doc.nets?.length) return out;
  const graph = buildNetGraph(doc);

  // a wire can be written at its other end alone, and then its pin is not free
  const pointed = new Set<string>();
  for (const pin of graph.pins.values()) {
    for (const row of pin.rows) {
      const dest = resolveDest(row, pin.ct.cols);
      if (dest) pointed.add(`${dest.connector}.${dest.cavity}`);
    }
  }
  /** the row of a pin that is waiting for a wire; a dash under To says that none is meant */
  const waiting = (pin: NetPin): string[] | undefined =>
    pointed.has(pin.id) && pin.rows.length === 1
      ? undefined
      : pin.rows.find((row) => isFreeRow(row, pin.ct.cols) && !cell(row, pin.ct.cols.dest));

  const usable = (name: string): boolean => !name.includes(".") && !!parseEnd(name);
  const places = new Map<string, Map<string, Place>>();
  const add = (net: string, place: Place): void => {
    if (!usable(place.connector)) return;
    const list = places.get(netKey(net)) ?? new Map<string, Place>();
    list.set(place.to, place);
    places.set(netKey(net), list);
  };
  const hubsByRoot = new Map<string, string[]>();
  for (const name of graph.hubs) {
    const root = graph.rootOf(name);
    hubsByRoot.set(root, [...(hubsByRoot.get(root) ?? []), name]);
  }
  const open: { pin: NetPin; row: string[]; net: string }[] = [];
  for (const pin of graph.pins.values()) {
    const root = graph.rootOf(pin.id);
    for (const row of pin.rows) {
      const net = rowNet(row, pin.ct.cols.net);
      if (!net) continue;
      for (const hub of hubsByRoot.get(root) ?? []) add(net, { to: hub, connector: hub, hub: true, root });
    }
    const row = waiting(pin);
    const net = row && rowNet(row, pin.ct.cols.net);
    if (!row || !net) continue;
    open.push({ pin, row, net });
    if (!graph.hubs.has(pin.connector) && parseEnd(pin.id)?.cavity)
      add(net, { to: pin.id, connector: pin.connector, hub: false, root });
  }

  const nodes = namedNodes(doc);
  const near = new Map<string, Set<string>>();
  for (const { pin, row, net } of open) {
    if (!parseEnd(pin.id)?.cavity) continue;
    const root = graph.rootOf(pin.id);
    // what this pin is joined to already, a mated one included, is not somewhere else to go
    const fits = [...(places.get(netKey(net))?.values() ?? [])].filter(
      (place) => place.connector !== pin.connector && place.root !== root,
    );
    if (!fits.length) continue;
    let reached = near.get(pin.connector);
    if (!reached) near.set(pin.connector, (reached = reach(doc, nodes.get(pin.connector)?.id)));
    // where the net has a splice that is what the splice is for, on a branch yet or not
    const hubs = fits.filter((place) => place.hub);
    const kind = hubs.length ? hubs : fits;
    const joined = kind.filter((place) => reached.has(nodes.get(place.connector)?.id ?? ""));
    const best = joined.length ? joined : kind;
    const { table } = pin.ct;
    const rows = out.get(table.id) ?? new Map<number, WireSuggestion>();
    rows.set(table.rows.indexOf(row), best.length === 1 ? { to: best[0]!.to } : { options: best.length });
    out.set(table.id, rows);
  }
  return out;
}

/** How many wires taking every suggestion of a table would make: two pins offered the same one make one. */
export function suggestionCount(rows: RowSuggestions | undefined): number {
  const taken = new Set<string>();
  let hubs = 0;
  for (const { to } of rows?.values() ?? []) {
    if (!to) continue;
    if (to.includes(".")) taken.add(to);
    else hubs++;
  }
  return taken.size + hubs;
}

/**
 * Takes the suggestions of a table that were on show, and no more: a pin that had
 * several to choose from is still to be chosen when the others are taken. One
 * whose two ends disagree on colour or size is left, because that is a question.
 * Mutates the document, so it has to be called from inside a store edit.
 */
export function takeSuggestions(doc: HarnessDoc, tableId: string): { made: number; differ: number } {
  const rows = suggestedWires(doc).get(tableId);
  const pins = new Map([...buildNetGraph(doc).pins.values()].flatMap((p) => p.rows.map((r) => [r, p.id])));
  const table = doc.tables.find((t) => t.id === tableId);
  const wires = [...(rows ?? [])].flatMap(([row, { to }]) => {
    const from = pins.get(table?.rows[row] ?? []);
    return from && to ? [{ from, to }] : [];
  });
  const done = { made: 0, differ: 0 };
  const used = new Set<string>();
  for (const { from, to } of wires) {
    if (used.has(to)) continue;
    if (detailsConflict(doc, { kind: "new", from }, to)) done.differ++;
    else if (connectEnds(doc, from, to).ok) {
      done.made++;
      if (to.includes(".")) used.add(to);
    }
  }
  return done;
}
