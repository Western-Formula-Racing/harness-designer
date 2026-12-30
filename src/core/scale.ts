/**
 * Drawing the harness to scale.
 *
 * With the scale on, a branch is drawn as long as it says it is: so many
 * millimetres to a square of the grid. The length typed on a branch stays the
 * only truth. The drawing follows it and never the other way round, which is
 * why nothing here writes a length: dragging a node swings its branch and
 * cannot stretch it, and the cut lengths of the wires are what they were.
 *
 * Three kinds of branch cannot be drawn to scale, and say so: one with no
 * length, one too short to be seen, and one that closes a loop the lengths
 * round it do not allow to close.
 */
import { mateOf, nodeForTable, segmentsOf } from "./doc";
import { segmentPath } from "./branchpath";
import { polylineLength } from "./geometry";
import { branchLengthMm } from "./routing";
import type { DrawingScale, HarnessDoc, HNode, Point, Segment } from "./types";

/** Side of a square of the grid the sheet shows, in the drawing's units. */
export const SQUARE = 20;
/** The shortest a branch is ever drawn: any less and its two ends lie on each other. */
export const MIN_DRAWN = 40;
/** The longest a branch too short to show may be drawn, which is as far as it can be dragged. */
export const MAX_SHORT = 160;
/** Limits of the scale: past these every branch is either off the sheet or too short to show. */
export const MIN_MM = 0.1;
export const MAX_MM = 100_000;
/** Differences smaller than this are rounding, and moving for them would never settle. */
const SLACK = 0.05;
/** The same with branches squared off, where corners are kept to whole units. */
const SQUARE_SLACK = 0.6;

export type ScaleState =
  /** drawn as long as it says */
  | "true"
  /** no readable length to draw it to */
  | "unknown"
  /** shorter than can be shown, so drawn longer */
  | "short"
  /** closes a loop, and is as long as the rest of the loop leaves it */
  | "loop";

/** The scale read from a file: absent unless it says how much a square is. */
export function normalizeScale(raw: unknown): DrawingScale | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { on, mmPerSquare } = raw as Record<string, unknown>;
  if (typeof mmPerSquare !== "number" || !Number.isFinite(mmPerSquare) || mmPerSquare <= 0) return undefined;
  return { on: on === true, mmPerSquare: Math.min(MAX_MM, Math.max(MIN_MM, mmPerSquare)) };
}

/**
 * How long a branch is to be drawn, or null when nothing says. One too short to
 * show is not to scale however long it is drawn, so within reason it keeps the
 * length it has: that is what lets two splices at one junction stand apart.
 */
export function drawnTarget(doc: HarnessDoc, seg: Segment): { length: number; short: boolean } | null {
  if (!doc.scale) return null;
  const mm = branchLengthMm(doc, seg);
  if (mm === null) return null;
  const length = (mm / doc.scale.mmPerSquare) * SQUARE;
  if (length >= MIN_DRAWN) return { length, short: false };
  const now = polylineLength(segmentPath(doc, seg) ?? []);
  return { length: Math.min(MAX_SHORT, Math.max(MIN_DRAWN, now)), short: true };
}

/** Whether a branch is drawn to scale, and why not when it is not. */
export function scaleState(doc: HarnessDoc, seg: Segment): ScaleState {
  const target = drawnTarget(doc, seg);
  if (!target) return "unknown";
  const path = segmentPath(doc, seg);
  // a node is placed to a hundredth of a unit, and a loop is off by far more
  if (path && Math.abs(polylineLength(path) - target.length) > 1) return "loop";
  return target.short ? "short" : "true";
}

/* ---------------- laying the drawing out ---------------- */

/** A way from one node to the next: along a branch, or across a joint. */
interface Step {
  to: string;
  seg?: Segment;
}

function neighbours(doc: HarnessDoc): Map<string, Step[]> {
  const out = new Map<string, Step[]>(doc.nodes.map((n) => [n.id, []]));
  for (const seg of doc.segments) {
    out.get(seg.a)?.push({ to: seg.b, seg });
    out.get(seg.b)?.push({ to: seg.a, seg });
  }
  // two halves of a joint keep the place they have beside each other
  for (const n of doc.nodes) if (n.mate) out.get(n.id)?.push({ to: n.mate });
  return out;
}

/** Everything reached from a node without going through another. */
function reach(steps: Map<string, Step[]>, from: string, without?: ReadonlySet<string>): Set<string> {
  const seen = new Set([from]);
  const queue = [from];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const { to } of steps.get(at) ?? []) {
      if (without?.has(to) || seen.has(to)) continue;
      seen.add(to);
      queue.push(to);
    }
  }
  return seen;
}

/**
 * The node each connected part of the drawing is laid out from, which is the
 * one that stays where it is. It is the middle of the part, so a length that
 * changes moves the smaller side and the bulk of the drawing holds still.
 */
function middleOf(steps: Map<string, Step[]>, part: ReadonlySet<string>): string {
  const [first] = part;
  const order: { id: string; parent: string }[] = [{ id: first!, parent: "" }];
  const seen = new Set([first!]);
  for (const { id } of order) {
    for (const { to } of steps.get(id) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      order.push({ id: to, parent: id });
    }
  }
  const size = new Map<string, number>();
  const heaviest = new Map<string, number>();
  for (const { id, parent } of [...order].reverse()) {
    const own = (size.get(id) ?? 0) + 1;
    size.set(id, own);
    size.set(parent, (size.get(parent) ?? 0) + own);
    heaviest.set(parent, Math.max(heaviest.get(parent) ?? 0, own));
  }
  let best = first!;
  let least = Infinity;
  for (const { id } of order) {
    const side = Math.max(heaviest.get(id) ?? 0, part.size - size.get(id)!);
    if (side < least) [best, least] = [id, side];
  }
  return best;
}

const round = (v: number): number => Math.round(v * 100) / 100;

/** Moves the tables that belong to the nodes that moved, by as much. */
function carryTables(doc: HarnessDoc, moved: ReadonlyMap<string, Point>): void {
  if (!moved.size) return;
  for (const table of doc.tables) {
    if (table.kind !== "table") continue;
    const by = moved.get(nodeForTable(doc, table)?.id ?? "");
    if (!by) continue;
    table.x = round(table.x + by.x);
    table.y = round(table.y + by.y);
  }
}

/**
 * Draws every branch as long as it says it is, keeping the way it runs.
 *
 * Laid out from the middle outwards: each branch is stretched or shrunk along
 * its own shape, bends included, and whatever is past it is carried along. A
 * branch with no length keeps the one it is drawn with. Does nothing to a
 * drawing that is already to scale, so it can run after every edit.
 */
export function applyScale(doc: HarnessDoc): void {
  if (!doc.scale?.on) return;
  const steps = neighbours(doc);
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const placed = new Map<string, Point>();
  const bends = new Map<Segment, Point[]>();
  // plugged into a module, a connector is where the module is, and it is its branch that is out of scale
  const plugged = new Set((doc.modules ?? []).flatMap((m) => m.sockets.flatMap((s) => s.node ?? [])));

  for (const start of doc.nodes) {
    if (placed.has(start.id)) continue;
    const root = byId.get(middleOf(steps, reach(steps, start.id)))!;
    placed.set(root.id, { x: root.x, y: root.y });
    const queue = [root.id];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      const from = byId.get(at)!;
      const origin = placed.get(at)!;
      for (const { to, seg } of steps.get(at) ?? []) {
        const node = byId.get(to);
        if (!node || placed.has(to)) continue;
        if (plugged.has(to)) {
          placed.set(to, { x: node.x, y: node.y });
          queue.push(to);
          continue;
        }
        const factor = seg ? stretch(doc, seg) : 1;
        const put = (p: Point): Point => ({
          x: origin.x + (p.x - from.x) * factor,
          y: origin.y + (p.y - from.y) * factor,
        });
        if (seg?.points?.length) bends.set(seg, seg.points.map(put));
        // two nodes on one spot give no direction to go in, so any will do
        const onTop = !!seg && !seg.points?.length && Math.hypot(node.x - from.x, node.y - from.y) < SLACK;
        placed.set(
          to,
          onTop ? { x: origin.x + (drawnTarget(doc, seg)?.length ?? 0), y: origin.y } : put(node),
        );
        queue.push(to);
      }
    }
  }

  const moved = new Map<string, Point>();
  for (const node of doc.nodes) {
    const to = placed.get(node.id)!;
    const by = { x: to.x - node.x, y: to.y - node.y };
    if (Math.hypot(by.x, by.y) < SLACK) continue;
    moved.set(node.id, by);
  }
  // the bends of a branch that closes a loop follow the end it starts from
  for (const seg of doc.segments) {
    const by = moved.get(seg.a);
    if (seg.points?.length && !bends.has(seg) && by) {
      bends.set(
        seg,
        seg.points.map((p) => ({ x: p.x + by.x, y: p.y + by.y })),
      );
    }
  }
  carryTables(doc, moved);
  for (const [seg, points] of bends) {
    const still = points.every(
      (p, i) => Math.hypot(p.x - seg.points![i]!.x, p.y - seg.points![i]!.y) < SLACK,
    );
    if (!still) seg.points = points.map((p) => ({ x: round(p.x), y: round(p.y) }));
  }
  for (const [id, by] of moved) {
    const node = byId.get(id)!;
    node.x = round(node.x + by.x);
    node.y = round(node.y + by.y);
  }
}

/** How much a branch has to be stretched to be as long as it says; 1 when it already is. */
function stretch(doc: HarnessDoc, seg: Segment): number {
  const target = drawnTarget(doc, seg);
  const now = polylineLength(segmentPath(doc, seg) ?? []);
  if (!target || now < SLACK || Math.abs(now - target.length) < (doc.square ? SQUARE_SLACK : SLACK)) return 1;
  return target.length / now;
}

/* ---------------- moving a node ---------------- */

/**
 * Moves a node towards a point without changing the length of any branch.
 *
 * The node swings round the neighbour with most of the drawing behind it, and
 * what is on its other side comes along as it is. A branch with no length
 * gives, as every branch does with the scale off.
 *
 * Two mated connectors swing as one, round the neighbour of either. With
 * `alone` only the one that is held moves, to change how the two lie.
 */
export function swingNode(doc: HarnessDoc, id: string, to: Point, alone = false): void {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) return;
  const mate = alone ? undefined : mateOf(doc, id);
  const held = mate ? [node, mate] : [node];
  const ids = new Set(held.map((n) => n.id));
  const steps = neighbours(doc);
  const sides = new Map<Segment, { from: HNode; past: Set<string> }>();
  for (const from of held) {
    for (const s of segmentsOf(doc, from.id)) {
      const other = s.a === from.id ? s.b : s.a;
      if (!ids.has(other) && drawnTarget(doc, s)) sides.set(s, { from, past: reach(steps, other, ids) });
    }
  }

  let pivot: Segment | undefined;
  for (const [s, { past }] of sides) if (!pivot || past.size > sides.get(pivot)!.past.size) pivot = s;

  let by = { x: to.x - node.x, y: to.y - node.y };
  if (pivot) {
    const { from } = sides.get(pivot)!;
    const target = swungTo(doc, pivot, from, { x: from.x + by.x, y: from.y + by.y });
    by = { x: target.x - from.x, y: target.y - from.y };
  }
  for (const n of held) {
    n.x = round(n.x + by.x);
    n.y = round(n.y + by.y);
  }

  const fixed = pivot ? sides.get(pivot)!.past : new Set<string>();
  const moved = new Map<string, Point>();
  for (const [s, { past }] of sides) {
    if (s === pivot) continue;
    for (const other of past) if (!fixed.has(other)) moved.set(other, by);
  }
  for (const n of doc.nodes) {
    if (!moved.has(n.id)) continue;
    n.x = round(n.x + by.x);
    n.y = round(n.y + by.y);
  }
  for (const s of doc.segments) {
    if (s === pivot || !s.points?.length) continue;
    const goes = (end: string): boolean => ids.has(end) || moved.has(end);
    if (goes(s.a) && goes(s.b))
      s.points = s.points.map((p) => ({ x: round(p.x + by.x), y: round(p.y + by.y) }));
  }
  carryTables(doc, moved);
}

/** Where a node ends up when its branch swings towards a point, the bends of the branch turning with it. */
function swungTo(doc: HarnessDoc, seg: Segment, node: HNode, to: Point): Point {
  const centre = doc.nodes.find((n) => n.id === (seg.a === node.id ? seg.b : seg.a))!;
  const length = drawnTarget(doc, seg)!.length;
  const way = { x: to.x - centre.x, y: to.y - centre.y };
  const far = Math.hypot(way.x, way.y);
  if (far < SLACK) return { x: node.x, y: node.y };
  const u = { x: way.x / far, y: way.y / far };

  if (seg.points?.length) {
    const was = { x: node.x - centre.x, y: node.y - centre.y };
    const chord = Math.hypot(was.x, was.y);
    const along = polylineLength(segmentPath(doc, seg) ?? []);
    if (chord < SLACK || along < SLACK) return { x: node.x, y: node.y };
    const grow = length / along;
    // the whole branch turns as one piece: a rotation and a stretch about the centre
    const cos = ((was.x * u.x + was.y * u.y) / chord) * grow;
    const sin = ((was.x * u.y - was.y * u.x) / chord) * grow;
    const turn = (p: Point): Point => {
      const x = p.x - centre.x;
      const y = p.y - centre.y;
      return { x: centre.x + x * cos - y * sin, y: centre.y + x * sin + y * cos };
    };
    seg.points = seg.points.map(turn).map((p) => ({ x: round(p.x), y: round(p.y) }));
    return turn(node);
  }
  // squared off, the branch runs along one side of the box and then the other
  const run = doc.square ? length / (Math.abs(u.x) + Math.abs(u.y)) : length;
  return { x: centre.x + u.x * run, y: centre.y + u.y * run };
}

/* ---------------- choosing a scale ---------------- */

/** The nearest of 1, 2, 5, 10, 20, 50… */
export function niceNumber(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const power = 10 ** Math.floor(Math.log10(v));
  const lead = v / power;
  return (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10) * power;
}

/** Millimetres to a square that keep the drawing about the size it is now. */
export function suggestScale(doc: HarnessDoc): number {
  const ratios: number[] = [];
  for (const seg of doc.segments) {
    const mm = branchLengthMm(doc, seg);
    const drawn = polylineLength(segmentPath(doc, seg) ?? []);
    if (mm && drawn > 1) ratios.push((mm / drawn) * SQUARE);
  }
  ratios.sort((a, b) => a - b);
  const middle = ratios[Math.floor(ratios.length / 2)];
  return middle === undefined ? 50 : Math.min(MAX_MM, Math.max(MIN_MM, niceNumber(middle)));
}
