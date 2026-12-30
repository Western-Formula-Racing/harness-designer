/**
 * Where the things around a connector go: its nose, its name, its socket and
 * the tag of its folded table. Drawing, bounding boxes and export all ask here,
 * so that they agree.
 */
import { facingVector, findNode, mateOf, nodeForTable, segmentsOf } from "@/core/doc";
import { branchDirection } from "@/core/branchpath";
import { dist } from "@/core/geometry";
import { isCollapsed } from "@/core/collapse";
import { overlaps } from "@/core/overlap";
import { moduleShape, pluggedInto } from "@/core/modules";
import type { SocketPlace } from "@/core/modules";
import type { HarnessDoc, HNode, Point, Rect, Table } from "@/core/types";
import { connectorSymbol } from "./connectors";
import { textWidth } from "./svg";
import { tagBox, type TagPlace } from "./tabletag";

/** Length of the arrowheads that mark a mated pair. */
export const JOINT_ARROW = 7;
/**
 * Clearance between the face of a connector and where the arrow of its joint
 * begins. Started any nearer, the arrowhead is drawn under the symbol, which is
 * painted over it: the arrow then looks as though it stops short of nothing.
 */
const JOINT_GAP = 4;
/** How far above its connector the name of a mated one sits. */
const LABEL_LIFT = 20;
/** What the name of a plugged connector leaves free before the point where the two meet. */
const NAME_CLEAR = 4;
/** Space between the nose of a connector and its name. */
const LABEL_GAP = 6;

/** What is written beside a connector. */
export const labelText = (node: HNode): string => [node.name, node.refs].filter(Boolean).join(" ");

/**
 * Angle of the attached branch, from the node towards the bundle.
 *
 * A connector told where to point uses that instead: it faces the way it was
 * told, and the cable is behind it. Otherwise it faces along whatever branch
 * it has, which is right almost always and is what a drawing that has never
 * been asked the question gets.
 */
export function attachAngle(doc: HarnessDoc, node: HNode): number {
  if (node.facing) {
    const away = facingVector(node.facing);
    return Math.atan2(-away.y, -away.x);
  }
  const seg = segmentsOf(doc, node.id)[0];
  const dir = seg ? branchDirection(doc, seg, node.id) : null;
  return dir ? Math.atan2(dir.y, dir.x) : 0;
}

/** The place a connector has in the module it is plugged into, if it is and is not being pulled out of it. */
export function plugOf(doc: HarnessDoc, nodeId: string): SocketPlace | undefined {
  const at = pluggedInto(doc, nodeId);
  const place = at && moduleShape(doc, at.module).sockets.find((s) => s.socket === at.socket);
  const node = findNode(doc, nodeId);
  return place && node && node.x === place.spot.x && node.y === place.spot.y ? place : undefined;
}

/** Whether a connector is right up against the one it is mated with, and no arrow is needed to say so. */
export function isPluggedTogether(doc: HarnessDoc, node: HNode): boolean {
  const other = mateOf(doc, node.id);
  return !!other && dist(mouthOf(doc, node).at, mouthOf(doc, other).at) <= JOINT_ARROW * 2.5;
}

/** Just past the nose of a connector, and the way it points. */
export function mouthOf(doc: HarnessDoc, n: HNode): { at: Point; away: Point } {
  const angle = attachAngle(doc, n) + Math.PI; // away from the bundle
  const away = { x: Math.cos(angle), y: Math.sin(angle) };
  const nose = (connectorSymbol(n.style)?.tip ?? 40) + JOINT_GAP;
  return { at: { x: n.x + away.x * nose, y: n.y + away.y * nose }, away };
}

/** How far from a connector its name ends, along the axis it is written on. */
export function labelReach(node: HNode): number {
  const label = labelText(node);
  if (!label) return 0;
  const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
  return tip + LABEL_GAP + textWidth(label, 12.5, true);
}

/** The middle of a connector's name: past its nose, or over its body when `busy` with something else there. */
export function labelPlace(doc: HarnessDoc, node: HNode, busy: boolean): Point {
  const plug = plugOf(doc, node.id)?.plug;
  if (plug) return { x: plug.x + plug.w / 2, y: plug.y + plug.h / 2 + 1 };
  const angle = attachAngle(doc, node);
  const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
  if (isPluggedTogether(doc, node)) {
    const w = textWidth(labelText(node), 12.5, true);
    const nose = { x: -Math.cos(angle), y: -Math.sin(angle) };
    // one over the other: beside its own body, clear of the one it is plugged into
    if (Math.abs(nose.y) > 0.5) return { x: node.x + 18 + w / 2, y: node.y + nose.y * tip * 0.4 };
    // side by side: not past the point where the two meet, or it runs into the other name
    const along = Math.min(tip * 0.4, tip - NAME_CLEAR - w / 2);
    return { x: node.x + Math.sign(nose.x) * along, y: node.y + nose.y * tip * 0.4 - LABEL_LIFT };
  }
  if (busy)
    return {
      x: node.x - Math.cos(angle) * tip * 0.4,
      y: node.y - Math.sin(angle) * tip * 0.4 - LABEL_LIFT,
    };
  const d = (tip + labelReach(node) + LABEL_GAP) / 2;
  return { x: node.x - Math.cos(angle) * d, y: node.y - Math.sin(angle) * d };
}

/** Where the tag of a folded table goes: its connector, or nowhere but its own place when it has none. */
export function tagPlace(doc: HarnessDoc, table: Table): TagPlace | null {
  const place = ownPlace(doc, table);
  if (place && table.tag !== undefined) place.down = clearOfTags(doc, table);
  return place;
}

/**
 * How far down the tag of a CAN splice goes so as not to lie on another tag:
 * splices can be closer together on the bundle than what is said about them is long.
 */
function clearOfTags(doc: HarnessDoc, table: Table): number {
  const folded = doc.tables.filter(isCollapsed);
  const taken = folded
    .filter((other) => other.tag === undefined)
    .map((other) => tagBox(other, ownPlace(doc, other)));
  for (const other of folded) {
    if (other.tag === undefined) continue;
    const place = ownPlace(doc, other);
    if (!place) continue;
    const box = tagBox(other, place);
    let down = 0;
    for (let hit; (hit = taken.find((t) => overlaps({ ...box, y: box.y + down }, t)));)
      down = hit.y + hit.h + TAG_GAP - box.y;
    if (other === table) return down;
    taken.push({ ...box, y: box.y + down });
  }
  return 0;
}

const TAG_GAP = 2;

function ownPlace(doc: HarnessDoc, table: Table): TagPlace | null {
  const node = nodeForTable(doc, table);
  if (!node) return null;
  const angle = attachAngle(doc, node);
  const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
  const plug = plugOf(doc, node.id)?.plug;
  return {
    node,
    cable: { x: Math.cos(angle), y: Math.sin(angle) },
    tip,
    ...(plug ? { plug } : {}),
    ...(isPluggedTogether(doc, node) ? { mated: true } : {}),
  };
}

/** Selection box of a node, taking in both symbol and label. */
export function nodeBox(node: HNode): Rect {
  return { x: node.x - 30, y: node.y - 24, w: 60, h: 48 };
}
