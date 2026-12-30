/** The tag a folded cavity table is drawn as: the name of its connector, to press to open it. */
import type { HNode, Point, Rect, Table } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import { el, text, textWidth } from "./svg";
import {
  drawOffMark,
  drawTrackingNote,
  saysTrackingOff,
  shortTrackingNote,
  trackingNote,
} from "./trackingnote";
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
  /** how much further down, to be clear of other tags */
  down?: number;
}

const labelOf = (table: Table, node: HNode | undefined): string =>
  table.tag || (node ? [node.name, node.refs].filter(Boolean).join(" ") : (table.title ?? "").trim()) || "?";

/**
 * Under the connector, or over it when the cable hangs down from it and would
 * run through the tag. A table with no connector leaves its tag where it was.
 */
function labelBox(table: Table, place: TagPlace | null): Rect {
  const arrow = table.tag === undefined ? ARROW : 0;
  const w = Math.max(44, textWidth(labelOf(table, place?.node), FONT, true) + PAD * 2 + arrow);
  if (!place) return { x: table.x, y: table.y, w, h: H };
  const { node, cable, tip, plug, mated } = place;
  if (plug) return { x: plug.x + (plug.w - w) / 2, y: plug.y + (plug.h - H) / 2 + 1, w, h: H };
  const nose = { x: node.x - cable.x * tip, y: node.y - cable.y * tip };
  if (mated && Math.abs(cable.y) > 0.5) return { x: node.x + 18, y: (node.y + nose.y - H) / 2, w, h: H };
  const middle = (node.x + nose.x) / 2 - w / 2;
  const x = !mated ? middle : cable.x > 0 ? Math.max(middle, nose.x + 3) : Math.min(middle, nose.x - 3 - w);
  if (cable.y > 0.5) return { x, y: nose.y - 6 - H, w, h: H };
  return {
    x,
    y: Math.max(node.y + CLEAR * (1 - Math.abs(cable.y)), nose.y + 6) + (place.down ?? 0),
    w,
    h: H,
  };
}

interface PlacedNote {
  note: TrackingNote;
  /** the room it takes, as it is turned */
  box: Rect;
  turned?: boolean;
}

/** Half of what a cable takes of the room round it, to be seen and pressed. */
const CABLE = 10;

/**
 * What a folded table with tracking off says, against its tag on the side away
 * from its cable and from the connector it is mated with. On a module there is
 * a cable past the plug and others on both sides, so there it is one line in the
 * gap: under a plug on a side, and along the cable where the cables hang.
 */
function noteAt(table: Table, place: TagPlace | null): PlacedNote | null {
  const { cable, plug, mated } = place ?? {};
  const note = plug ? shortTrackingNote(table) : trackingNote(table);
  if (!note) return null;
  const { w, h } = note;
  const upright = !!cable && Math.abs(cable.y) > 0.5;
  if (place && plug) {
    if (upright) {
      const y = place.cable.y > 0 ? plug.y + plug.h + 2 : plug.y - w - 2;
      return { note, box: { x: place.node.x + CABLE, y, w: h, h: w }, turned: true };
    }
    const x = place.cable.x > 0 ? plug.x : plug.x + plug.w - w;
    return { note, box: { x, y: plug.y + plug.h + 2, w, h } };
  }
  const tag = labelBox(table, place);
  const at = (x: number, y: number): PlacedNote => ({ note, box: { x, y, w, h } });
  if (!cable) return at(tag.x, tag.y + tag.h);
  // its mate has a tag as near on the other side of where they meet
  if (mated && upright) return at(tag.x + tag.w, cable.y > 0 ? tag.y : tag.y + tag.h - h);
  const x = !mated ? tag.x + (tag.w - w) / 2 : cable.x > 0 ? tag.x : tag.x + tag.w - w;
  return at(x, cable.y > 0.5 ? tag.y - h : tag.y + tag.h);
}

/** The room the tag takes; as in `tableSize`, the note beside it is counted only when asked for. */
export function tagBox(table: Table, place: TagPlace | null, withNote = false): Rect {
  const tag = labelBox(table, place);
  const box = withNote ? noteAt(table, place)?.box : undefined;
  if (!box) return tag;
  const x = Math.min(tag.x, box.x);
  const y = Math.min(tag.y, box.y);
  return {
    x,
    y,
    w: Math.max(tag.x + tag.w, box.x + box.w) - x,
    h: Math.max(tag.y + tag.h, box.y + box.h) - y,
  };
}

/** The note of a folded table, on the layer behind everything there is to press. */
export function drawTagNote(table: Table, place: TagPlace | null, parent: Element): void {
  const said = noteAt(table, place);
  if (!said) return;
  const { note, box, turned } = said;
  const target = place
    ? ({ ent: "node", id: place.node.id } as const)
    : ({ ent: "table", id: table.id } as const);
  drawTrackingNote(note, box.x, box.y, target, parent, turned);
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
      ...(marks.exporting
        ? {}
        : { "data-tag": table.id, "data-tip": t(table.tag === undefined ? "collapse.open" : "tag.canBus") }),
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
  if (saysTrackingOff(table)) g.append(drawOffMark(box.x + 2, box.y + 9, 8));
  const arrow = marks.exporting || table.tag !== undefined ? 0 : ARROW;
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
