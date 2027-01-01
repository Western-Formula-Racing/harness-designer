/**
 * What is electrically one point.
 *
 * The wires say which pins are joined, a splice or a ring joins whatever
 * reaches it, and cavity 3 of a connector is cavity 3 of the one it mates with.
 * Put together, those three make groups of pins that are one point whatever
 * their net cells say, and that is what a net is checked and joined against.
 */
import {
  cavityTables,
  cell,
  isAutoLinkEnabled,
  isBlankCell,
  isFreeRow,
  resolveDest,
  type CavityTable,
} from "./cavity";
import { isLineSplice } from "./doc";
import { endpointConnector, namedNodes } from "./routing";
import type { HarnessDoc } from "./types";
import { wireKey } from "./wirekey";

/** Ends that are a single conductor: every wire reaching one is joined to the others. */
const JOINING_STYLES: ReadonlySet<string> = new Set(["splice", "ring", "faston", "pin"]);

/** Net names are matched without regard to case or surrounding spaces. */
export const netKey = (name: string): string => name.trim().toLowerCase();

/** The net a row names, or nothing when the cell is empty or holds a dash. */
export function rowNet(row: string[] | undefined, col: number | undefined): string {
  const value = cell(row, col);
  return isBlankCell(value) ? "" : value;
}

/** One cavity. It may have several rows: one for each wire crimped into it. */
export interface NetPin {
  /** the cavity as the tables refer to it, `C3.2` */
  id: string;
  connector: string;
  cavity: string;
  ct: CavityTable;
  rows: string[][];
}

/** A wire between two points: pins by id, splices and rings by name. */
export interface NetWire {
  a: string;
  b: string;
}

export interface NetGraph {
  pins: Map<string, NetPin>;
  /** splices, rings and the like that the drawing has, by name */
  hubs: ReadonlySet<string>;
  /** names of the splices put into a line, whose pins are joints and not cavities of something that plugs in */
  lineSplices: ReadonlySet<string>;
  wires: NetWire[];
  /** the same value for two points that are joined */
  rootOf(point: string): string;
}

/** Groups that can be joined, two at a time. */
class Groups {
  private readonly parent = new Map<string, string>();

  find(id: string): string {
    let root = id;
    for (let up = this.parent.get(root); up !== undefined && up !== root; up = this.parent.get(root))
      root = up;
    // the way up is shortened as it is walked, or a long chain is walked in full every time
    for (let at = id; at !== root;) {
      const up = this.parent.get(at) ?? root;
      this.parent.set(at, root);
      at = up;
    }
    return root;
  }

  join(a: string, b: string): void {
    this.parent.set(this.find(a), this.find(b));
  }
}

/** The names of the ends that join the wires reaching them, and have no cavities of their own. */
function joiningNames(doc: HarnessDoc, tables: readonly CavityTable[]): Set<string> {
  const withTable = new Set(tables.map((ct) => ct.owner));
  const names = new Set<string>();
  for (const node of doc.nodes) {
    const name = node.name.trim();
    if (!name || withTable.has(name)) continue;
    // a splice the bundle carries on past is a junction to the drawing, and is
    // still where its wires meet
    if (node.style === "splice" || (node.kind === "connector" && JOINING_STYLES.has(node.style))) {
      names.add(name);
    }
  }
  return names;
}

/** Where a row sends its wire: the id of a pin, the name of a splice or ring, or null. */
export function rowTarget(
  row: string[],
  ct: CavityTable,
  hubs: ReadonlySet<string>,
  known: (pin: string) => boolean,
): string | null {
  const dest = resolveDest(row, ct.cols);
  if (dest) {
    if (hubs.has(dest.connector)) return dest.connector;
    const id = `${dest.connector}.${dest.cavity}`;
    return known(id) ? id : null;
  }
  const raw = cell(row, ct.cols.dest);
  if (isBlankCell(raw)) return null;
  const name = endpointConnector(raw);
  return hubs.has(name) ? name : null;
}

/**
 * Builds the graph. An isolated table is a note and takes no part in it. With
 * `mated` false connectors are taken apart, and only the wires join anything.
 */
export function buildNetGraph(doc: HarnessDoc, mated = true): NetGraph {
  const tables = cavityTables(doc).filter((ct) => isAutoLinkEnabled(ct.table));
  const hubs = joiningNames(doc, tables);
  const pins = new Map<string, NetPin>();
  for (const ct of tables) {
    for (const row of ct.table.rows) {
      const cavity = cell(row, ct.cols.cavity);
      if (!cavity) continue;
      const id = `${ct.owner}.${cavity}`;
      const pin = pins.get(id);
      if (!pin) pins.set(id, { id, connector: ct.owner, cavity, ct, rows: [row] });
      // a second table for one connector is reported as such, and is not read as more of the first
      else if (pin.ct.table === ct.table) pin.rows.push(row);
    }
  }

  const groups = new Groups();
  const wires: NetWire[] = [];
  const seen = new Set<string>();
  const known = (id: string): boolean => pins.has(id);
  for (const pin of pins.values()) {
    for (const row of pin.rows) {
      const to = rowTarget(row, pin.ct, hubs, known);
      if (!to || to === pin.id) continue;
      groups.join(pin.id, to);
      const key = wireKey(pin.id, to);
      if (seen.has(key)) continue;
      seen.add(key);
      wires.push({ a: pin.id, b: to });
    }
  }

  // plugged together, a cavity is one point with the same cavity of the other half
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  for (const node of doc.nodes) {
    const mate = mated && node.mate ? byId.get(node.mate) : undefined;
    if (!mate || node.id > mate.id) continue;
    for (const pin of pins.values()) {
      if (pin.connector !== node.name.trim()) continue;
      const other = `${mate.name.trim()}.${pin.cavity}`;
      if (pins.has(other)) groups.join(pin.id, other);
    }
  }
  const lineSplices = new Set(doc.nodes.filter(isLineSplice).map((n) => n.name.trim()));
  return { pins, hubs, lineSplices, wires, rootOf: (point) => groups.find(point) };
}

/** Whether a pin has any wire at all. */
export const isWired = (pin: NetPin): boolean => pin.rows.some((r) => !isFreeRow(r, pin.ct.cols));

/** Pins on a net, in the order the tables list them. */
export function pinsOnNet(graph: NetGraph, name: string): NetPin[] {
  const key = netKey(name);
  return [...graph.pins.values()].filter((pin) =>
    pin.rows.some((row) => netKey(rowNet(row, pin.ct.cols.net)) === key),
  );
}

/**
 * The pins of a net in the groups they are joined in: one group when the whole
 * net is wired.
 *
 * `joinedInside` names the connectors whose pins on this net are one point
 * behind the connector: a device a bus passes through, or the fuse box every
 * wire of a net starts from. The drawing cannot see inside them, so the way the
 * net is said to be wired is what tells.
 */
export function netIslands(
  graph: NetGraph,
  pins: readonly NetPin[],
  joinedInside: (connector: string) => boolean,
): NetPin[][] {
  const groups = new Groups();
  const inside = new Map<string, string>();
  for (const pin of pins) {
    const root = graph.rootOf(pin.id);
    if (!joinedInside(pin.connector)) continue;
    const first = inside.get(pin.connector);
    if (first === undefined) inside.set(pin.connector, root);
    else groups.join(first, root);
  }
  const islands = new Map<string, NetPin[]>();
  for (const pin of pins) {
    const root = groups.find(graph.rootOf(pin.id));
    const island = islands.get(root);
    if (island) island.push(pin);
    else islands.set(root, [pin]);
  }
  return [...islands.values()];
}

/** Which part of the drawing each connector is in, following branches and not joints. */
export function physicalRegions(doc: HarnessDoc, connectors: readonly string[]): Map<string, string> {
  const groups = new Groups();
  const attached = new Set<string>();
  for (const s of doc.segments) {
    groups.join(s.a, s.b);
    attached.add(s.a);
    attached.add(s.b);
  }
  const byName = namedNodes(doc);
  const out = new Map<string, string>();
  const size = new Map<string, number>();
  const undrawn: string[] = [];
  for (const name of connectors) {
    const node = byName.get(name);
    if (!node || !attached.has(node.id)) {
      undrawn.push(name);
      continue;
    }
    const region = groups.find(node.id);
    out.set(name, region);
    size.set(region, (size.get(region) ?? 0) + 1);
  }
  // pin-outs are often filled in before the branches are drawn, so a connector
  // with none yet is taken to be going where most of the others are
  const main = [...size].sort((p, q) => q[1] - p[1])[0]?.[0] ?? "";
  for (const name of undrawn) out.set(name, main);
  return out;
}
