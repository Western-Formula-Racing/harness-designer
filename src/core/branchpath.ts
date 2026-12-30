/* The shape a branch takes between its two ends: squared off, bent by hand or straight. */

import type { HarnessDoc, Point, Segment } from "./types";
import { segmentEnds, segmentsOf } from "./doc";
import { dist } from "./geometry";

/**
 * The corners a branch turns by itself when the drawing is square.
 *
 * Two ends that do not line up are joined by right angles rather than by a
 * diagonal, and the crossover is put exactly halfway between them: out along
 * one axis, across at the midpoint, and on again to the far end. Both ends then
 * leave along the same axis and the jog sits in open sheet, away from whatever
 * is gathered at either end: a corner tucked against a node lands on the
 * fitting there, and against a connector it lands on the body.
 *
 * Which axis is the long one, so the crossover is the short leg and the branch
 * still reads as a run rather than as a staircase. `flip` takes the other.
 *
 * Ends that do line up need no corner at all, and get none, so a squared
 * drawing is mostly plain straight branches.
 */
function autoCorner(a: Point, b: Point, flip: boolean): Point[] {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  if (dx < 0.5 || dy < 0.5) return [];
  if (dx >= dy !== flip) {
    const x = (a.x + b.x) / 2;
    return [
      { x, y: a.y },
      { x, y: b.y },
    ];
  }
  const y = (a.y + b.y) / 2;
  return [
    { x: a.x, y },
    { x: b.x, y },
  ];
}

/**
 * Which way round the automatic crossover goes.
 *
 * A connector that has been told where to point decides it: the cable has to
 * leave along the axis the connector faces, or the symbol and the run it
 * carries disagree in plain sight. Told nothing, the branch keeps its own
 * answer, which is the long axis unless it has been flipped.
 *
 * Two connectors that disagree are settled by the one the branch starts at,
 * because something has to settle it and picking by position would change the
 * drawing when the file is written the other way round.
 */
function flipFor(doc: HarnessDoc, seg: Segment): boolean {
  const ends = segmentEnds(doc, seg);
  if (!ends) return seg.flip === true;
  const said = ends[0].facing ?? ends[1].facing;
  if (!said) return seg.flip === true;
  const dx = Math.abs(ends[1].x - ends[0].x);
  const dy = Math.abs(ends[1].y - ends[0].y);
  const horizontal = said === "right" || said === "left";
  return dx >= dy !== horizontal;
}

/**
 * Aims the automatic corners of every branch at a node, so the cable leaves
 * that node along the axis asked for.
 *
 * This is what makes dragging a node in a square drawing behave: the corner
 * follows the hand. Drag a connector sideways and its cable comes out of it
 * sideways; drag it up and the cable comes out of the top. Without it the shape
 * is decided by which way round the branch happens to be stored, and the
 * connector spins to face a direction the person dragging it never asked for.
 *
 * With the crossover in the middle both ends leave along the same axis, so this
 * aims the far end too. On a branch between two connectors that means dragging
 * one turns both, which is right: they are the two ends of one run and it has
 * one shape.
 *
 * Branches bent by hand are left alone: they have been given a shape, and this
 * is only about the shape a branch takes when it has not.
 */
export function faceNode(doc: HarnessDoc, nodeId: string, horizontal: boolean): void {
  for (const seg of segmentsOf(doc, nodeId)) {
    if (seg.points?.length) continue;
    const ends = segmentEnds(doc, seg);
    if (!ends) continue;
    const dx = Math.abs(ends[1].x - ends[0].x);
    const dy = Math.abs(ends[1].y - ends[0].y);
    if (dx < 0.5 || dy < 0.5) continue; // the ends line up: there is no corner to aim
    if (dx >= dy !== horizontal) seg.flip = true;
    else delete seg.flip;
  }
}

/**
 * Every point a branch passes through, from `a` to `b`, corners included.
 *
 * This is what the whole drawing measures, places and offsets against, so that
 * "the branch" is one thing however it gets from one end to the other: straight,
 * squared off by itself, or bent by hand.
 *
 * Bends put in by hand win. Squaring is what a branch does when left alone, and
 * a branch that has been given a shape has not been left alone.
 */
export function segmentPath(doc: HarnessDoc, seg: Segment): Point[] | null {
  const ends = segmentEnds(doc, seg);
  if (!ends) return null;
  const a = { x: ends[0].x, y: ends[0].y };
  const b = { x: ends[1].x, y: ends[1].y };
  const bends = seg.points?.length
    ? seg.points.map((p) => ({ ...p }))
    : doc.square
      ? autoCorner(a, b, flipFor(doc, seg))
      : [];
  return [a, ...bends, b];
}

/**
 * Unit vector of a branch leaving one of its nodes.
 *
 * The way the cable actually goes, which on a branch that bends is not the way
 * the far end lies. Everything that has to point along a branch at a node (the
 * fillet, the way a connector faces) asks this rather than subtracting the two
 * ends.
 */
export function branchDirection(doc: HarnessDoc, seg: Segment, fromNodeId: string): Point | null {
  const path = segmentPath(doc, seg);
  if (!path) return null;
  if (seg.b === fromNodeId) path.reverse();
  const from = path[0]!;
  for (const to of path.slice(1)) {
    const len = dist(from, to);
    if (len > 0.01) return { x: (to.x - from.x) / len, y: (to.y - from.y) / len };
  }
  return null;
}
