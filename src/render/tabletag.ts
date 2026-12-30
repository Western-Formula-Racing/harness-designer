/** The tag a folded cavity table is drawn as: the name of its connector, to press to open it. */
import type { HNode, Point, Rect, Table } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import { el, text, textWidth } from "./svg";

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
export function tagBox(table: Table, place: TagPlace | null): Rect {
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
  const box = tagBox(table, place);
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
