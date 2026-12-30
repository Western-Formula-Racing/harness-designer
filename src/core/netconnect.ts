/**
 * Wiring a net: turning "these pins are all 24V" into wires that can be cut.
 *
 * Which wires those are is a decision about the harness and not something the
 * list of pins contains, so the net says how it is to be joined: at a splice,
 * with separate wires from one pin, or as a chain through every device. What is
 * already wired stays, and only what is missing is added; when the wires there
 * cannot be added to, the net can be wired afresh instead, which is asked for
 * and never done unasked.
 */
import { applyBirthDefaults, autoLinkRow } from "./autolink";
import { wireColorKey } from "./colors";
import { cloneDoc, findSegment, nodeDegree, segmentsOf } from "./doc";
import { DEST_RE, cell, destLabel, isBlankCell, roomForWire, setCell } from "./cavity";
import { connectNodes, deleteEntity, nextSpliceName, splitSegment } from "./graphedit";
import { segmentPath } from "./branchpath";
import { dist } from "./geometry";
import { uid } from "./ids";
import { parseLengthMm } from "./length";
import { buildNetGraph, netIslands, netKey, physicalRegions, pinsOnNet, rowNet, rowTarget } from "./netgraph";
import type { NetGraph, NetPin } from "./netgraph";
import { findNet, isOverride, joinedInside, sourceConnector, syncNets } from "./nets";
import { namedNodes } from "./routing";
import type { HarnessDoc, HNode, Net, Point } from "./types";
import { wireKey } from "./wirekey";
import { columnUnit, sameSize, wireUnitOf } from "./wiresize";

export interface ConnectResult {
  /** wires made */
  added: number;
  /** wires taken out first, when the net was wired afresh */
  removed: number;
  /** splices put on the sheet */
  splices: string[];
  /** lengths of branches that were divided to make room for a splice, as they were written */
  split: string[];
  /** groups of pins still not joined to each other; one or none means the net is wired */
  left: number;
  /** true when what is left cannot be joined without touching the wires there are */
  blocked: boolean;
  /** pins whose wires leave no room to add to, when blocked */
  stuck: string[];
  /** pins that rewiring would leave without a wire they have now, when blocked for that */
  apart: string[];
  /** pins left out because their name cannot be written as a destination */
  unwritable: string[];
  /** CAN splices the net runs through: its nodes are added there, and it is never wired as a whole */
  canSplices: string[];
  /** new wires whose two ends give a different size or type, as `A.1 / B.1` */
  differ: string[];
}

const nothing = (): ConnectResult => ({
  added: 0,
  removed: 0,
  splices: [],
  split: [],
  left: 0,
  blocked: false,
  stuck: [],
  apart: [],
  unwritable: [],
  canSplices: [],
  differ: [],
});

interface Island {
  pins: NetPin[];
  /** splices and rings the island already reaches */
  hubs: string[];
}

/** The free row of a pin, if it has one. */
const freeRow = (pin: NetPin): string[] | undefined => roomForWire(pin.rows, pin.ct.cols);
const freePin = (pins: readonly NetPin[]): NetPin | undefined => pins.find((p) => freeRow(p));

/**
 * Another row for a cavity that already has a wire: two wires in one contact.
 * It says the same about the wire as the row it is copied from, and goes under it.
 */
function secondRow(pin: NetPin): string[] {
  const { table, cols } = pin.ct;
  const last = pin.rows[pin.rows.length - 1]!;
  const row = [...last];
  row[cols.dest] = "";
  if (cols.destPin !== undefined) row[cols.destPin] = "";
  // the second wire goes somewhere else, so it is in no cable of the first's
  if (cols.cable !== undefined) row[cols.cable] = "";
  // a colour of its own belongs to the first wire; this one gets the net's
  if (cols.color !== undefined) row[cols.color] = "";
  table.rows.splice(table.rows.indexOf(last) + 1, 0, row);
  pin.rows.push(row);
  return row;
}

/** Whether two pins describe the wire between them in ways that cannot both be right. */
function disagree(doc: HarnessDoc, a: NetPin, b: NetPin): boolean {
  const unit = wireUnitOf(doc);
  const rowA = a.rows.find((r) => destLabel(r, a.ct.cols) === b.id);
  const rowB = b.rows.find((r) => destLabel(r, b.ct.cols) === a.id);
  const read = (pin: NetPin, row: string[] | undefined, col: "section" | "type"): string => {
    const value = cell(row, pin.ct.cols[col]);
    return isBlankCell(value) ? "" : value;
  };
  const unitOf = (pin: NetPin) => columnUnit(pin.ct.table.head?.[pin.ct.cols.section ?? -1], unit);
  const [sizeA, sizeB] = [read(a, rowA, "section"), read(b, rowB, "section")];
  if (sizeA && sizeB && !sameSize(sizeA, unitOf(a), sizeB, unitOf(b))) return true;
  const [typeA, typeB] = [read(a, rowA, "type"), read(b, rowB, "type")];
  return !!typeA && !!typeB && typeA.toLowerCase() !== typeB.toLowerCase();
}

/**
 * One wire has one colour. Two pins of a net can come to it with different ones
 * when either had been given a colour of its own, and that is the one kept.
 */
function oneColor(doc: HarnessDoc, a: NetPin, b: NetPin): void {
  const rowA = a.rows.find((r) => destLabel(r, a.ct.cols) === b.id);
  const rowB = b.rows.find((r) => destLabel(r, b.ct.cols) === a.id);
  const [colA, colB] = [a.ct.cols.color, b.ct.cols.color];
  if (!rowA || !rowB || colA === undefined || colB === undefined) return;
  const [colorA, colorB] = [cell(rowA, colA), cell(rowB, colB)];
  if (isBlankCell(colorA) || isBlankCell(colorB) || wireColorKey(colorA) === wireColorKey(colorB)) return;
  const net = findNet(doc, rowNet(rowA, a.ct.cols.net));
  if (isOverride(net, colorA)) setCell(rowB, colB, colorA);
  else setCell(rowA, colA, colorB);
}

/** Writes a wire from a pin to another pin or to a splice, at both ends. */
function addWire(doc: HarnessDoc, from: NetPin, to: NetPin | string, result: ConnectResult): void {
  const row = freeRow(from) ?? secondRow(from);
  const { cols, table } = from.ct;
  if (typeof to === "string") {
    row[cols.dest] = to;
    if (cols.destPin !== undefined) row[cols.destPin] = "";
  } else {
    if (!freeRow(to)) secondRow(to);
    if (cols.destPin !== undefined) {
      row[cols.dest] = to.connector;
      row[cols.destPin] = to.cavity;
    } else row[cols.dest] = to.id;
  }
  const index = table.rows.indexOf(row);
  autoLinkRow(doc, table.id, index);
  applyBirthDefaults(doc, table.id, index);
  if (typeof to !== "string") oneColor(doc, from, to);
  result.added++;
  if (typeof to !== "string" && disagree(doc, from, to)) result.differ.push(`${from.id} / ${to.id}`);
}

/* ---------------- where a splice goes ---------------- */

/** Distance along the branches from a node to every other: millimetres where written, a stand-in where not. */
function distancesFrom(doc: HarnessDoc, start: string): Map<string, number> {
  const known = doc.segments.map((s) => parseLengthMm(s.len)).filter((mm) => mm !== null);
  const typical = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const out = new Map([[start, 0]]);
  // a harness is a tree, so the first way found to a node is the only one
  const queue = [start];
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    for (const s of segmentsOf(doc, at)) {
      const next = s.a === at ? s.b : s.a;
      if (out.has(next)) continue;
      out.set(next, out.get(at)! + (parseLengthMm(s.len) ?? typical));
      queue.push(next);
    }
  }
  return out;
}

/** Half of a length, in the unit it was written in. Text that is not a length has no half. */
export function halfLength(len: string): string {
  if (parseLengthMm(len) === null) return "";
  return len.trim().replace(/^[0-9]+(?:[.,][0-9]+)?/, (n) => {
    const half = String(Number((Number(n.replace(",", ".")) / 2).toFixed(4)));
    return n.includes(",") ? half.replace(".", ",") : half;
  });
}

/** How far off the bundle a new splice is drawn. */
const SPLICE_OFF = 60;

/** Room a splice needs round it to be read: its symbol and its name. */
const SPLICE_ROOM = 34;

/**
 * A clear place for a splice round a node: close to it if there is one, and
 * farther out when the splices of other nets have taken those.
 */
export function clearSpot(doc: HarnessDoc, at: Point): Point {
  let best = { x: at.x, y: at.y + SPLICE_OFF };
  let room = -1;
  for (let ring = 1; ring <= 5 && room < SPLICE_ROOM; ring++) {
    const spots = 8 * ring;
    for (let i = 0; i < spots; i++) {
      // straight down first, then up, then the ways between
      const turn = Math.PI / 2 + (i % 2 ? 1 : 0) * Math.PI + (Math.floor(i / 2) * 2 * Math.PI) / spots;
      const spot = {
        x: Math.round(at.x + Math.cos(turn) * SPLICE_OFF * ring),
        y: Math.round(at.y + Math.sin(turn) * SPLICE_OFF * ring),
      };
      let near = Infinity;
      for (const n of doc.nodes) near = Math.min(near, dist(n, spot));
      for (const s of doc.segments) {
        const path = segmentPath(doc, s) ?? [];
        for (let k = 1; k < path.length; k++) near = Math.min(near, toLine(spot, path[k - 1]!, path[k]!));
      }
      if (near > room + 0.5) {
        room = near;
        best = spot;
      }
    }
  }
  return best;
}

/** Distance from a point to a straight piece of branch. */
function toLine(p: Point, a: Point, b: Point): number {
  const len = dist(a, b);
  if (!len) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len)));
  return dist(p, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
}

/**
 * Puts a splice on the sheet for the given connectors, at the junction that
 * asks for the least wire between them. With no junction on the way the longest
 * branch is divided in the middle, and its length with it.
 *
 * The splice sits in the bundle: the short branch that shows it is drawn to be
 * seen and is no wire at all, so its length is zero and the cut lengths end at
 * the junction.
 */
function placeSplice(doc: HarnessDoc, connectors: readonly string[]): { name: string; split?: string } {
  const byName = namedNodes(doc);
  const ends = connectors.map((c) => byName.get(c)).filter((n): n is HNode => !!n);
  const from = ends.map((n) => distancesFrom(doc, n.id));
  const total = (id: string): number => from.reduce((sum, d) => sum + (d.get(id) ?? 1e9), 0);

  let anchor: HNode | undefined;
  let split: string | undefined;
  for (const node of doc.nodes) {
    if (node.kind !== "junction" || !from.some((d) => d.has(node.id))) continue;
    if (!anchor || total(node.id) < total(anchor.id)) anchor = node;
  }
  if (!anchor) {
    const between = doc.segments
      .filter((s) => from.some((d) => d.has(s.a)))
      .sort((p, q) => (parseLengthMm(q.len) ?? 0) - (parseLengthMm(p.len) ?? 0))[0];
    const segment = between ? findSegment(doc, between.id) : undefined;
    if (segment) {
      const len = segment.len.trim();
      const count = doc.segments.length;
      anchor = splitSegment(doc, segment, 0.5) ?? undefined;
      const tail = doc.segments[count];
      if (anchor && len) {
        split = len;
        segment.len = halfLength(len);
        if (tail) tail.len = halfLength(len);
      }
    }
  }

  const name = nextSpliceName(doc);
  const at = anchor ?? ends[0] ?? { x: 0, y: 0 };
  const node: HNode = {
    id: uid("n"),
    ...clearSpot(doc, at),
    kind: "connector",
    name,
    style: "splice",
    refs: "",
  };
  doc.nodes.push(node);
  if (anchor) {
    const stub = connectNodes(doc, anchor.id, node.id);
    if (stub) stub.len = "0 mm";
  }
  return split === undefined ? { name } : { name, split };
}

/* ---------------- taking the wires out ---------------- */

/**
 * Takes out every wire between pins of the net, and to its splices. A wire to a
 * ring or some other single terminal stays: that is an end of the net and not a
 * way of joining it. So does one with something written after the splice, as in
 * `S1 → W1`, which may be said nowhere else. Returns how many wires went, and the splices they left.
 */
function clearNetWires(doc: HarnessDoc, name: string): { removed: number; splices: string[] } {
  const graph = buildNetGraph(doc);
  const styles = new Map(doc.nodes.map((n) => [n.name.trim(), n.style]));
  const key = netKey(name);
  const onNet = new Set(pinsOnNet(graph, name).map((p) => p.id));
  const gone = new Set<string>();
  const splices = new Set<string>();
  for (const id of onNet) {
    const pin = graph.pins.get(id)!;
    const { cols, table } = pin.ct;
    const emptied = new Set<string[]>();
    for (const row of pin.rows) {
      if (netKey(rowNet(row, cols.net)) !== key) continue;
      // the name of a splice deleted from the sheet stays written, and goes nowhere
      const written = destLabel(row, cols);
      const lost = /^S\d+$/i.test(written) && !styles.has(written);
      const to = lost ? written : rowTarget(row, pin.ct, graph.hubs, (p) => graph.pins.has(p));
      if (!to) continue;
      if (!lost && graph.hubs.has(to)) {
        if (styles.get(to) !== "splice" || written !== to) continue;
        splices.add(to);
      } else if (!lost && !onNet.has(to)) continue;
      gone.add(wireKey(id, to));
      row[cols.dest] = "";
      if (cols.destPin !== undefined) row[cols.destPin] = "";
      if (cols.cable !== undefined) row[cols.cable] = "";
      emptied.add(row);
    }
    // A second row was there for a second wire, and with that gone it goes too,
    // unless it says something the row that stays does not: a note is not ours to lose.
    const kept = pin.rows.find((r) => !emptied.has(r)) ?? pin.rows[0]!;
    for (const row of emptied) {
      if (row === kept) continue;
      const adds = row.some(
        (value, i) => i !== cols.color && !isBlankCell(value) && value.trim() !== cell(kept, i),
      );
      if (!adds) table.rows.splice(table.rows.indexOf(row), 1);
    }
  }
  return { removed: gone.size, splices: [...splices] };
}

/** Whether any row still sends a wire to a splice. */
function spliceInUse(doc: HarnessDoc, name: string): boolean {
  return buildNetGraph(doc).wires.some((w) => w.a === name || w.b === name);
}

/* ---------------- wiring ---------------- */

/**
 * The order a chain visits connectors in: the one chosen, with any others
 * after it. Where nothing was chosen it runs from one end of the harness to the
 * other, which is the way a bus is laid.
 */
export function chainOrder(doc: HarnessDoc, net: Net, connectors: readonly string[]): string[] {
  const chosen = (net.order ?? []).filter((c) => connectors.includes(c));
  const rest = connectors.filter((c) => !chosen.includes(c));
  if (chosen.length || rest.length < 3) return [...chosen, ...rest];

  const byName = namedNodes(doc);
  const reach = new Map<string, Map<string, number>>();
  for (const c of rest) {
    const node = byName.get(c);
    if (node) reach.set(c, distancesFrom(doc, node.id));
  }
  const between = (a: string, b: string): number => reach.get(a)?.get(byName.get(b)?.id ?? "") ?? 0;
  let start = rest[0]!;
  let far = -1;
  for (const a of rest) {
    for (const b of rest) {
      if (between(a, b) <= far) continue;
      far = between(a, b);
      start = a;
    }
  }
  return [...rest].sort((a, b) => between(start, a) - between(start, b));
}

/** The pins of a net in one part of the drawing, in the groups that are joined. */
function islandsIn(graph: NetGraph, net: Net, all: readonly NetPin[], region: readonly NetPin[]): Island[] {
  const islands: Island[] = [];
  for (const group of netIslands(graph, all, joinedInside(net, all))) {
    const pins = group.filter((p) => region.includes(p));
    if (!pins.length) continue;
    const ids = new Set(pins.map((p) => p.id));
    const hubs = graph.wires.filter((w) => ids.has(w.a) && graph.hubs.has(w.b)).map((w) => w.b);
    islands.push({ pins, hubs: [...new Set(hubs)] });
  }
  return islands;
}

/** Whether any of these has no pin a wire could be added to; which ones goes into the result. */
function isStuck(islands: readonly Island[], result: ConnectResult): boolean {
  const full = islands.filter((i) => !freePin(i.pins));
  result.stuck.push(...full.flatMap((i) => i.pins.map((p) => p.id)));
  return full.length > 0;
}

/** Joins the islands of one part of the drawing. Returns false when the wires there leave no room to. */
function wireRegion(
  doc: HarnessDoc,
  net: Net,
  region: readonly string[],
  idle: string[],
  result: ConnectResult,
): boolean {
  const graph = buildNetGraph(doc);
  const all = pinsOnNet(graph, net.name);
  const here = all.filter((p) => region.includes(p.connector) && DEST_RE.test(p.id));
  const islands = islandsIn(graph, net, all, here);
  if (islands.length < 2) return true;

  if (net.join === "daisy") return wireChain(doc, net, graph, here, result);

  if (net.join === "separate") {
    // on the far side of a joint the wires start from the half that plugs in
    const source = sourceConnector(net, all);
    const byName = namedNodes(doc);
    const start = here.some((p) => p.connector === source)
      ? source
      : (here.find((p) => byName.get(p.connector)?.mate)?.connector ?? here[0]!.connector);
    const others = islands.filter((i) => !i.pins.some((p) => p.connector === start));
    const starts = here.filter((p) => p.connector === start);
    const chosen = starts.find((p) => p.id === net.from) ?? starts[0]!;
    const order = [chosen, ...starts.filter((p) => p !== chosen)];
    if (isStuck(others, result)) return false;
    for (const island of others) addWire(doc, freePin(order) ?? chosen, freePin(island.pins)!, result);
    return true;
  }

  const styles = new Map(doc.nodes.map((n) => [n.name.trim(), n.style]));
  const hubs = islands.flatMap((i) => i.hubs);
  const hub = hubs.find((h) => styles.get(h) === "splice") ?? hubs[0];
  const loose = islands.filter((i) => !hub || !i.hubs.includes(hub));
  if (isStuck(loose, result)) return false;
  const pins = loose.map((i) => freePin(i.pins)!);
  if (!hub && pins.length === 2 && pins[0]!.connector !== pins[1]!.connector) {
    addWire(doc, pins[0]!, pins[1]!, result);
    return true;
  }
  let to = hub ?? idle.shift();
  if (!to) {
    const made = placeSplice(
      doc,
      pins.map((p) => p.connector),
    );
    to = made.name;
    result.splices.push(made.name);
    if (made.split !== undefined) result.split.push(made.split);
  }
  for (const pin of pins) addWire(doc, pin, to, result);
  return true;
}

/** Runs the chain from each connector to the next, going in on one pin and out on another where there are two. */
function wireChain(
  doc: HarnessDoc,
  net: Net,
  graph: NetGraph,
  here: readonly NetPin[],
  result: ConnectResult,
): boolean {
  const order = chainOrder(doc, net, [...new Set(here.map((p) => p.connector))]);
  const place = new Map(order.map((c, i) => [c, i]));
  const linked = new Set<string>();
  const connectorOf = new Map(here.map((p) => [p.id, p.connector]));
  for (const wire of graph.wires) {
    const a = connectorOf.get(wire.a);
    const b = connectorOf.get(wire.b);
    if (a === undefined) continue;
    // a wire that skips a device, or goes to a splice, is not part of a chain in this order
    if (b === undefined) {
      if (graph.hubs.has(wire.b) && doc.nodes.some((n) => n.name === wire.b && n.style === "splice")) {
        result.stuck.push(wire.a);
        return false;
      }
      continue;
    }
    if (Math.abs(place.get(a)! - place.get(b)!) !== 1) {
      result.stuck.push(wire.a, wire.b);
      return false;
    }
    linked.add(wireKey(a, b));
  }
  const pinsOf = (connector: string): NetPin[] => here.filter((p) => p.connector === connector);
  for (let i = 1; i < order.length; i++) {
    const a = order[i - 1]!;
    const b = order[i]!;
    if (linked.has(wireKey(a, b))) continue;
    const from = pinsOf(a);
    const to = pinsOf(b);
    addWire(doc, freePin(from) ?? from[from.length - 1]!, freePin(to) ?? to[to.length - 1]!, result);
  }
  return true;
}

/**
 * Wires whatever on a net is not joined yet. With `afresh` the wires it has are
 * taken out first, and its splices used again or removed.
 *
 * Two halves of a joint are wired each on its own side: no wire can be laid
 * through a pair of connectors. Mutates the document, so it must be called from
 * inside a store edit.
 */
export function connectNet(doc: HarnessDoc, name: string, afresh = false): ConnectResult {
  const graph = buildNetGraph(doc);
  const canSplices = [...new Set(pinsOnNet(graph, name).map((p) => p.connector))].filter((c) =>
    graph.canSplices.has(c),
  );
  if (canSplices.length) {
    // where a trunk is cut was decided by hand, and wiring the net by itself would make a star of it
    const left = pinGroups(doc, name).length;
    return { ...nothing(), left, blocked: afresh || left > 1, canSplices };
  }
  if (!afresh) return wireNet(doc, name, false);
  // Taking a working net apart is only worth it if it can be put together
  // again, so it is tried first: failing half way would leave it unwired.
  const copy = cloneDoc(doc);
  const { blocked, stuck, unwritable } = wireNet(copy, name, true);
  // pins with no branch between them, or a name no wire can be written to, may
  // have a wire all the same: one drawn by hand, that would go and not come back
  const after = pinGroups(copy, name);
  const apart = blocked
    ? []
    : pinGroups(doc, name)
        .filter((group) => !after.some((g) => group.every((pin) => g.includes(pin))))
        .flat();
  if (!blocked && !apart.length) return wireNet(doc, name, true);
  return { ...nothing(), left: pinGroups(doc, name).length, blocked: true, stuck, apart, unwritable };
}

/** The pins of a net in the groups they are joined in: one group when it is all wired. */
function pinGroups(doc: HarnessDoc, name: string): string[][] {
  const graph = buildNetGraph(doc);
  const pins = pinsOnNet(graph, name);
  const net = findNet(doc, name);
  return net ? netIslands(graph, pins, joinedInside(net, pins)).map((g) => g.map((p) => p.id)) : [];
}

function wireNet(doc: HarnessDoc, name: string, afresh: boolean): ConnectResult {
  const result = nothing();
  const net = findNet(doc, name);
  if (!net) return result;

  let freed: string[] = [];
  if (afresh) {
    const cleared = clearNetWires(doc, name);
    result.removed = cleared.removed;
    freed = cleared.splices.filter((s) => !spliceInUse(doc, s));
  }

  const connectors = [...new Set(pinsOnNet(buildNetGraph(doc), name).map((p) => p.connector))];
  const regionOf = physicalRegions(doc, [...connectors, ...freed]);
  for (const region of new Set(connectors.map((c) => regionOf.get(c)!))) {
    const inside = connectors.filter((c) => regionOf.get(c) === region);
    const idle = freed.filter((s) => regionOf.get(s) === region);
    if (!wireRegion(doc, net, inside, idle, result)) result.blocked = true;
  }
  for (const splice of freed) {
    if (spliceInUse(doc, splice)) continue;
    const node = doc.nodes.find((n) => n.name.trim() === splice);
    if (!node) continue;
    if (nodeDegree(doc, node.id) < 2) deleteEntity(doc, "node", node.id);
    else {
      // the bundle runs on through it: without its wires it is a plain junction
      node.kind = "junction";
      node.style = "plug";
      node.name = "";
    }
  }

  syncNets(doc);
  const pins = pinsOnNet(buildNetGraph(doc), name);
  result.unwritable = pins.filter((p) => !DEST_RE.test(p.id)).map((p) => p.id);
  result.stuck = [...new Set(result.stuck)];
  result.left = pinGroups(doc, name).length;
  return result;
}
