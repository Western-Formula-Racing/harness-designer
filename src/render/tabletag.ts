/** The tag a folded cavity table is drawn as: the name of its connector, to press to open it. */
import type { HNode, Point, Rect, Table } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import { el, text, textWidth } from "./svg";
import { drawTrackingNote, trackingNote } from "./trackingnote";
import type { TrackingNote } from "./trackingnote";

const H = 20;
const FONT = 12;
const PAD = 8;
/** Room for the arrow at the end. */
const ARROW = 14;
/** Half the thickness of a connector's body, and the space left under it. */
const CLEAR = 18;

export interface TagPlace {
  node: HNode;
  /** the way the cable leaves the connector */
  cable: Point;
  /** how far the body reaches the other way */
  tip: number;
  /** the body of a connector that is plugged into a module: the tag goes on it */
  plug?: Rect;
  /** right up against the connector it is mated with, whose own tag is next to this one */
  mated?: boolean;
}

const labelOf = (table: Table, node: HNode | undefined): string =>
  (node ? [node.name, node.refs].filter(Boolean).join(" ") : (table.title ?? "").trim()) || "?";

/**
 * Under the connector, or over it when the cable hangs down from it and would
 * run through the tag. A table with no connector leaves its tag where it was.
 */
function labelBox(table: Table, place: TagPlace | null): Rect {
  const w = Math.max(44, textWidth(labelOf(table, place?.node), FONT, true) + PAD * 2 + ARROW);
  if (!place) return { x: table.x, y: table.y, w, h: H };
  const { node, cable, tip, plug, mated } = place;
  if (plug) return { x: plug.x + (plug.w - w) / 2, y: plug.y + (plug.h - H) / 2 + 1, w, h: H };
  const nose = { x: node.x - cable.x * tip, y: node.y - cable.y * tip };
  if (mated && Math.abs(cable.y) > 0.5) return { x: node.x + 18, y: (node.y + nose.y - H) / 2, w, h: H };
  const middle = (node.x + nose.x) / 2 - w / 2;
  const x = !mated ? middle : cable.x > 0 ? Math.max(middle, nose.x + 3) : Math.min(middle, nose.x - 3 - w);
  if (cable.y > 0.5) return { x, y: nose.y - 6 - H, w, h: H };
  return { x, y: Math.max(node.y + CLEAR * (1 - Math.abs(cable.y)), nose.y + 6), w, h: H };
}

/**
 * What a folded table with tracking off says, against its tag on the side away
 * from its cable and from the connector it is mated with. On a module there is
 * no such side, so it goes past the plug, no wider than the place of the plug
 * where others can be next to it.
 */
function noteAt(table: Table, place: TagPlace | null): { note: TrackingNote; at: Point } | null {
  const tag = labelBox(table, place);
  const { cable, plug, mated } = place ?? {};
  const upright = !!cable && Math.abs(cable.y) > 0.5;
  const note = trackingNote(table, plug && upright ? Math.max(84, plug.w + 14) : undefined);
  if (!note) return null;
  const middle = tag.x + (tag.w - note.w) / 2;
  const level = tag.y + (tag.h - note.h) / 2;
  if (!cable) return { note, at: { x: tag.x, y: tag.y + tag.h } };
  if (plug && !upright) return { note, at: { x: cable.x > 0 ? plug.x + plug.w : plug.x - note.w, y: level } };
  if (plug) return { note, at: { x: middle, y: cable.y > 0 ? plug.y + plug.h : plug.y - note.h } };
  if (mated && upright)
    // its mate has a tag as near on the other side of where they meet
    return { note, at: { x: tag.x + tag.w, y: cable.y > 0 ? tag.y : tag.y + tag.h - note.h } };
  const x = !mated ? middle : cable.x > 0 ? tag.x : tag.x + tag.w - note.w;
  return { note, at: { x, y: cable.y > 0.5 ? tag.y - note.h : tag.y + tag.h } };
}

/** The room the tag takes, with what is said beside it. */
export function tagBox(table: Table, place: TagPlace | null): Rect {
  const tag = labelBox(table, place);
  const said = noteAt(table, place);
  if (!said) return tag;
  const { note, at } = said;
  const x = Math.min(tag.x, at.x);
  const y = Math.min(tag.y, at.y);
  return {
    x,
    y,
    w: Math.max(tag.x + tag.w, at.x + note.w) - x,
    h: Math.max(tag.y + tag.h, at.y + note.h) - y,
  };
}

export interface TagMarks {
  /** something in the table is on the lit net */
  lit: boolean;
  /** Find has turned something up inside */
  found: boolean;
  /** the check has something against one of its rows */
  error: boolean;
  exporting: boolean;
}

export function drawTag(
  table: Table,
  place: TagPlace | null,
  t: Translate,
  parent: Element,
  marks: TagMarks,
): void {
  const box = labelBox(table, place);
  // on a connector it is part of it, and dragging it drags the connector
  const g = el(
    "g",
    {
      "data-ent": place ? "node" : "table",
      "data-id": place ? place.node.id : table.id,
      ...(marks.exporting ? {} : { "data-tag": table.id, "data-tip": t("collapse.open") }),
      style: "cursor:pointer",
    },
    parent,
  );
  el(
    "rect",
    {
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
      rx: 5,
      fill: marks.found ? palette().foundFill : palette().tableTitleBg,
      stroke: marks.error ? palette().errorStroke : marks.lit ? palette().selection : palette().tableBorder,
      "stroke-width": marks.error || marks.lit ? 2 : 1.1,
    },
    g,
  );
  const said = noteAt(table, place);
  if (said) drawTrackingNote(said.note, said.at.x, said.at.y, g);
  const arrow = marks.exporting ? 0 : ARROW;
  text(
    box.x + (box.w - arrow) / 2,
    box.y + H / 2 + 4.2,
    labelOf(table, place?.node),
    { "font-size": FONT, "font-weight": 600, "text-anchor": "middle", fill: palette().text },
    g,
  );
  if (!arrow) return;
  const [x, y] = [box.x + box.w - PAD - 3, box.y + H / 2];
  el(
    "path",
    {
      d: `M${x - 2},${y - 3.6}L${x + 1.8},${y}L${x - 2},${y + 3.6}`,
      fill: "none",
      stroke: palette().textDim,
      "stroke-width": 1.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    g,
  );
}
