/* Edits to the drawing's graph: names, joints, junctions, bends, branches and deletion. */

import type { HarnessDoc, HNode, Inline, Point, Segment } from "./types";
import { segmentPath } from "./branchpath";
import { cavityTables, cell, resolveDest, setCell, writeDest } from "./cavity";
import {
  findNode,
  isLineSplice,
  mateOf,
  nodeDegree,
  segmentsOf,
  tableForNode,
  titleMatchesName,
  unmateConnector,
} from "./doc";
import { deleteModule } from "./modules";
import { normalizeConnectors, normalizeMates } from "./normalize";
import { uid } from "./ids";
import { parseLengthMm } from "./length";
import { T_MAX, T_MIN, alongPolyline, clamp, dist, polylineLength, projectPolyline } from "./geometry";

/**
 * A free name for a splice: not one a node has, and not one the tables still
 * use either. A splice deleted from the sheet leaves its name in the cells of
 * the wires that went to it, and a new one of that name would join them all.
 */
export function nextSpliceName(doc: HarnessDoc): string {
  const taken = new Set(doc.nodes.map((n) => n.name.trim()));
  for (const { table, cols, owner } of cavityTables(doc)) {
    taken.add(owner);
    for (const row of table.rows) taken.add(leadingName(cell(row, cols.dest)));
  }
  let i = 1;
  while (taken.has(`S${i}`)) i++;
  return `S${i}`;
}

/** The name a destination starts with: `S1` in `S1`, in `S1 → W1` and in `S1 (spare)`. */
const leadingName = (dest: string): string => /^([A-Za-z0-9_+-]+)/.exec(dest)?.[1] ?? "";

/**
 * Makes a node a splice: named, joining the wires that reach it, with no cavity
 * table. A connector that had one lets it go, and the table stays on the sheet
 * as a table of its own, still called what the connector was, so every wire that
 * went to it still does; the splice takes a new name, which nothing refers to.
 */
export function spliceNode(doc: HarnessDoc, nodeId: string): boolean {
  const node = findNode(doc, nodeId);
  if (!node) return false;
  const owned = node.kind === "connector" && node.style !== "splice" ? tableForNode(doc, nodeId) : undefined;
  if (owned) {
    const old = node.name.trim();
    delete owned.node;
    if (old) owned.spliced = old;
    // a table known by something else than the connector's name would stop answering to it
    if (old && !titleMatchesName(owned.title, old)) owned.title = `${old} ${owned.title ?? ""}`.trim();
  }
  node.kind = "connector";
  node.style = "splice";
  if (!node.name || owned) node.name = nextSpliceName(doc);
  return true;
}

/**
 * Renames a connector, propagating the new name to its table title and to every
 * `NAME.cavity` reference in the other cavity tables. Returns how many
 * references were updated.
 */
export function renameNode(doc: HarnessDoc, node: HNode, newName: string): number {
  const old = node.name.trim();
  const name = newName.trim();
  node.name = name;
  if (!old || old === name) return 0;

  // the box in the schematic is keyed by the name, so it follows the rename
  // rather than springing back to wherever the automatic layout would put it
  const placed = doc.schematic?.[old];
  if (placed && doc.schematic) {
    delete doc.schematic[old];
    if (name) doc.schematic[name] = placed;
  }

  // a net remembers connectors by name too: where its wires start, and in what order
  for (const net of name ? (doc.nets ?? []) : []) {
    if (net.from?.startsWith(`${old}.`)) net.from = name + net.from.slice(old.length);
    if (net.order) net.order = net.order.map((c) => (c === old ? name : c));
  }

  for (const { grounds } of name ? (doc.cables ?? []) : []) {
    for (const ground of grounds ?? []) {
      if (ground.end === old) ground.end = name;
      if (ground.to === old) ground.to = name;
      else if (ground.to.startsWith(`${old}.`)) ground.to = name + ground.to.slice(old.length);
    }
  }

  const linked =
    doc.tables.find((t) => t.node === node.id) ??
    doc.tables.find((t) => t.kind === "table" && titleMatchesName(t.title, old));
  if (linked?.title && titleMatchesName(linked.title, old)) {
    linked.title = name + linked.title.slice(old.length);
  }

  let updated = 0;
  if (!name) return updated; // clearing the name would leave broken references: leave them alone
  for (const { table, cols } of cavityTables(doc)) {
    for (const row of table.rows) {
      const dest = resolveDest(row, cols);
      if (dest?.connector === old) writeDest(row, cols, { connector: name, cavity: dest.cavity });
      // a splice and a ring have no cavity, and are written by their name alone
      else if (!dest && leadingName(cell(row, cols.dest)) === old) {
        setCell(row, cols.dest, name + cell(row, cols.dest).slice(old.length));
      } else continue;
      updated++;
    }
  }
  return updated;
}

/** The junction a splice is shown at. */
const junctionUnder = (doc: HarnessDoc, splice: HNode): HNode | undefined =>
  segmentsOf(doc, splice.id)
    .map((s) => findNode(doc, s.a === splice.id ? s.b : s.a))
    .find((n) => n?.kind === "junction");

/**
 * Moves a node to a point, and with it what it is one thing with: the connector it
 * is mated with, and for a CAN splice the point of the bundle it is on.
 */
export function moveNode(doc: HarnessDoc, nodeId: string, to: Point): void {
  const node = findNode(doc, nodeId);
  if (!node) return;
  for (const other of [mateOf(doc, nodeId), isLineSplice(node) ? junctionUnder(doc, node) : undefined]) {
    if (!other) continue;
    other.x += to.x - node.x;
    other.y += to.y - node.y;
  }
  node.x = to.x;
  node.y = to.y;
}

/**
 * Joins two connectors into a mated pair, breaking whatever either of them was
 * paired with before. A connector mates with one other, so pairing X with Z
 * when X was already on Y leaves Y free rather than leaving a triangle.
 */
export function mateConnectors(doc: HarnessDoc, aId: string, bId: string): boolean {
  const a = findNode(doc, aId);
  const b = findNode(doc, bId);
  if (!a || !b || a.id === b.id) return false;
  if (nodeDegree(doc, a.id) > 1 || nodeDegree(doc, b.id) > 1) return false;
  if (a.mate === b.id && b.mate === a.id) return false;

  unmateConnector(doc, a.id);
  unmateConnector(doc, b.id);
  a.mate = b.id;
  b.mate = a.id;
  // a joint is between two terminations, so both ends become one
  a.kind = "connector";
  b.kind = "connector";
  normalizeMates(doc);
  return true;
}

export function createJunction(doc: HarnessDoc, x: number, y: number): HNode {
  const n: HNode = { id: uid("n"), x, y, kind: "junction", name: "", style: "plug", refs: "" };
  doc.nodes.push(n);
  return n;
}

export function connectNodes(doc: HarnessDoc, a: string, b: string): Segment | null {
  if (a === b) return null;
  const exists = doc.segments.some((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
  if (exists) return null;
  const s: Segment = { id: uid("s"), a, b, len: "", refs: "" };
  doc.segments.push(s);
  normalizeConnectors(doc);
  return s;
}

export function addInline(doc: HarnessDoc, segId: string, t: number, text: string): Inline {
  const it: Inline = { id: uid("i"), seg: segId, t: clamp(t, T_MIN, T_MAX), text, color: "#e8942a" };
  doc.inlines.push(it);
  return it;
}

/**
 * Adds a bend where the branch is closest to `at`, and returns its index.
 *
 * Which leg of the run the point falls on is what decides where in the order
 * the bend goes, so bends stay in the order the cable meets them however the
 * user clicks them in.
 */
export function addBend(doc: HarnessDoc, seg: Segment, at: Point): number | null {
  const path = segmentPath(doc, seg);
  if (!path) return null;
  const target = projectPolyline(path, at) * polylineLength(path);

  let walked = 0;
  let leg = 0;
  for (let i = 1; i < path.length; i++) {
    leg = i - 1;
    const step = dist(path[i - 1]!, path[i]!);
    if (target <= walked + step) break;
    walked += step;
  }

  const points = [...(seg.points ?? [])];
  points.splice(leg, 0, { x: at.x, y: at.y });
  seg.points = points;
  return leg;
}

/** Removes one bend, and the field with it once the branch runs straight again. */
export function removeBend(seg: Segment, index: number): boolean {
  const points = seg.points;
  if (!points || index < 0 || index >= points.length) return false;
  const left = points.filter((_, i) => i !== index);
  if (left.length) seg.points = left;
  else delete seg.points;
  return true;
}

/**
 * Splits a branch by inserting a junction at parametric position t.
 *
 * The length written on the branch is cleared rather than shared out: the
 * junction is put where it is easy to draw, not where it sits on the real
 * harness, so neither half of the number would be true. Callers that want the
 * person told read `seg.len` first.
 */
export function splitSegment(doc: HarnessDoc, seg: Segment, t: number): HNode | null {
  const path = segmentPath(doc, seg);
  if (!path) return null;
  const total = polylineLength(path);
  const cut = alongPolyline(path, t).point;
  const mid = createJunction(doc, cut.x, cut.y);

  // the bends are shared out by which side of the cut they fall on
  const before: Point[] = [];
  const after: Point[] = [];
  let walked = 0;
  for (let i = 1; i < path.length - 1; i++) {
    walked += dist(path[i - 1]!, path[i]!);
    (walked <= t * total ? before : after).push({ ...path[i]! });
  }

  const tail: Segment = { id: uid("s"), a: mid.id, b: seg.b, len: "", refs: "" };
  if (after.length) tail.points = after;
  doc.segments.push(tail);

  // labels past the cut point move to the new stretch
  for (const it of doc.inlines) {
    if (it.seg !== seg.id) continue;
    if (it.t > t) {
      it.seg = tail.id;
      it.t = clamp((it.t - t) / (1 - t), T_MIN, T_MAX);
    } else {
      it.t = clamp(it.t / t, T_MIN, T_MAX);
    }
  }

  seg.b = mid.id;
  seg.len = "";
  if (before.length) seg.points = before;
  else delete seg.points;
  normalizeConnectors(doc);
  return mid;
}

/**
 * Makes one branch again of the two that meet at a junction nothing else is at,
 * where that changes nothing that can be seen: it runs as it did, with the same
 * covering, and its length is the two added up.
 */
export function healJunction(doc: HarnessDoc, id: string): boolean {
  const mid = findNode(doc, id);
  const [a, b, ...others] = segmentsOf(doc, id);
  if (mid?.kind !== "junction" || mid.name.trim() || mid.refs.trim() || !a || !b || others.length)
    return false;
  const [from, to] = [a, b].map((s) => (s.a === id ? s.b : s.a)) as [string, string];
  const joined = doc.segments.some((s) => (s.a === from && s.b === to) || (s.a === to && s.b === from));
  const lengths = [a.len, b.len].map(parseLengthMm);
  const blank = !a.len.trim() && !b.len.trim();
  const [pathA, pathB] = [segmentPath(doc, a), segmentPath(doc, b)];
  if (from === to || joined || a.refs !== b.refs || !pathA || !pathB) return false;
  if (!blank && lengths.includes(null)) return false;

  const bends = (s: Segment, forward: boolean): Point[] =>
    forward ? [...(s.points ?? [])] : [...(s.points ?? [])].reverse();
  const points = [...bends(a, a.b === id), ...bends(b, b.a === id)];
  const whole: Segment = { ...a, a: from, b: to, len: blank ? "" : `${lengths[0]! + lengths[1]!} mm` };
  if (points.length) whole.points = points;
  else delete whole.points;
  const path = segmentPath(doc, whole);
  const [longA, longB] = [polylineLength(pathA), polylineLength(pathB)];
  // round a corner the junction is what holds the shape
  if (!path || projectionOff(path, mid) > 1 || Math.abs(polylineLength(path) - longA - longB) > 1)
    return false;

  const share = longA / (longA + longB || 1);
  for (const it of doc.inlines) {
    if (it.seg === a.id) it.t = share * (a.b === id ? it.t : 1 - it.t);
    else if (it.seg === b.id) it.t = share + (1 - share) * (b.a === id ? it.t : 1 - it.t);
    else continue;
    it.seg = whole.id;
    it.t = clamp(it.t, T_MIN, T_MAX);
  }
  doc.segments = doc.segments.flatMap((s) => (s === a ? [whole] : s === b ? [] : [s]));
  doc.nodes = doc.nodes.filter((n) => n !== mid);
  normalizeConnectors(doc);
  return true;
}

/** How far a point is from a run. */
const projectionOff = (path: readonly Point[], p: Point): number =>
  dist(alongPolyline(path, projectPolyline(path, p)).point, p);

/**
 * Merges several nodes into one, which keeps its place on the sheet.
 *
 * This is the way out of the two situations a formboard gets into on its own: a
 * junction drawn twice a few millimetres apart, and two runs that were meant to
 * meet and never quite did. Both look joined and behave as though they are not,
 * because routing follows branches and not proximity, so the fix has to be an
 * edit to the drawing rather than a tolerance in the reader.
 *
 * Branches follow their ends over to the survivor. One that ends up with both
 * ends on it was the branch *between* two of the merged nodes: it has no length
 * left to have, so it goes, and so do its labels. A branch that ends up
 * doubling one already there goes the same way, because two runs between the
 * same pair of nodes are one run drawn twice.
 *
 * The survivor keeps its own name, and takes one only if it has none: merging
 * an unnamed junction into a connector must not cost the connector its
 * identity, and doing it the other way round must not throw the name away.
 *
 * Returns how many nodes disappeared.
 */
export function mergeNodes(doc: HarnessDoc, ids: readonly string[], intoId: string): number {
  const survivor = findNode(doc, intoId);
  if (!survivor) return 0;
  const gone = new Set(ids.filter((id) => id !== intoId && findNode(doc, id)));
  if (!gone.size) return 0;

  // the survivor may be about to inherit an identity, so read it while the
  // nodes it could come from are still there
  const donor = doc.nodes.find((n) => gone.has(n.id) && n.name.trim());

  for (const s of doc.segments) {
    if (gone.has(s.a)) s.a = intoId;
    if (gone.has(s.b)) s.b = intoId;
  }

  const dropped = new Set<string>();
  const pairs = new Set<string>();
  for (const s of doc.segments) {
    // the same NUL separator normalizeDoc uses, and for the same reason:
    // written as an escape, because a raw byte in the source makes the file
    // binary to Git and to text search and the diff is lost
    const pair = [s.a, s.b].sort().join("\u0000");
    if (s.a === s.b || pairs.has(pair)) dropped.add(s.id);
    else pairs.add(pair);
  }
  doc.segments = doc.segments.filter((s) => !dropped.has(s.id));
  doc.inlines = doc.inlines.filter((i) => !dropped.has(i.seg));

  if (!survivor.name.trim() && donor) {
    survivor.name = donor.name;
    survivor.kind = donor.kind;
    survivor.style = donor.style;
    if (!survivor.refs.trim()) survivor.refs = donor.refs;
  }

  // A cavity table follows its connector, unless the survivor already has one:
  // two tables claiming one connector would leave the second one silently
  // ignored, so it keeps its place on the sheet and merely stops claiming.
  let taken = doc.tables.some((t) => t.node === intoId);
  for (const table of doc.tables) {
    if (!table.node || !gone.has(table.node)) continue;
    if (taken) delete table.node;
    else {
      table.node = intoId;
      taken = true;
    }
  }

  // a joint the survivor does not already have follows the node it was on
  if (!survivor.mate) {
    const joined = doc.nodes.find((n) => gone.has(n.id) && n.mate && !gone.has(n.mate));
    if (joined?.mate) {
      survivor.mate = joined.mate;
      const other = findNode(doc, joined.mate);
      if (other) other.mate = intoId;
    }
  }

  doc.nodes = doc.nodes.filter((n) => !gone.has(n.id));
  normalizeConnectors(doc);
  normalizeMates(doc);
  return gone.size;
}

/** Deletes an element and everything that depends on it. */
export function deleteEntity(doc: HarnessDoc, type: string, id: string): void {
  if (type === "node") {
    const segIds = new Set(segmentsOf(doc, id).map((s) => s.id));
    doc.inlines = doc.inlines.filter((i) => !segIds.has(i.seg));
    doc.segments = doc.segments.filter((s) => !segIds.has(s.id));
    doc.nodes = doc.nodes.filter((n) => n.id !== id);
    for (const t of doc.tables) if (t.node === id) delete t.node;
  } else if (type === "segment") {
    doc.inlines = doc.inlines.filter((i) => i.seg !== id);
    doc.segments = doc.segments.filter((s) => s.id !== id);
    // junctions left with nothing attached have no meaning any more
    doc.nodes = doc.nodes.filter((n) => n.kind === "connector" || nodeDegree(doc, n.id) > 0);
  } else if (type === "inline") {
    doc.inlines = doc.inlines.filter((i) => i.id !== id);
  } else if (type === "table") {
    doc.tables = doc.tables.filter((t) => t.id !== id);
  } else if (type === "module") {
    deleteModule(doc, id);
  }
  normalizeConnectors(doc);
  normalizeMates(doc);
}
