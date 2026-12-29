/**
 * Modules on the sheet: an enclosure with its connectors along one edge,
 * and the harness connectors plugged into them.
 *
 * Like the symbols of the terminations, an enclosure stands for a thing one can
 * pick up, so it is black in both guises of the sheet and on paper.
 */
import type { Facing } from "@/core/doc";
import { CAP, moduleShape, plateWidth, sideOf, socketNames } from "@/core/modules";
import type { SocketPlace } from "@/core/modules";
import type { HarnessDoc, Module, Rect } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import { el, ellipsize, text } from "./svg";

const CASE = "#231f20";
const CASE_LINE = "#4a4445";
const CASE_EDGE = "#8a8384";
const PLATE = "#ffffff";
const INK = "#000000";
/** The mark of a connector that is not wired as its module needs. */
export const WARN_FILL = "#ffe600";

const PLATE_H = 26;
const NAME_FONT = 14;

export function drawModule(
  doc: HarnessDoc,
  module: Module,
  t: Translate,
  parent: Element,
  exporting: boolean,
): void {
  const { body, sockets } = moduleShape(doc, module);
  const side = sideOf(module);
  const level = side === "down" || side === "up";
  const g = el("g", { "data-ent": "module", "data-id": module.id, style: "cursor:move" }, parent);
  if (!exporting) g.setAttribute("data-tip", t("module.open.tip"));

  // each runs on under the enclosure, which is drawn over it
  for (const { rect } of sockets) {
    el(
      "rect",
      {
        x: rect.x - (side === "right" ? 4 : 0),
        y: rect.y - (side === "down" ? 4 : 0),
        width: rect.w + (level ? 0 : 4),
        height: rect.h + (level ? 4 : 0),
        rx: 2,
        fill: CASE_LINE,
        stroke: CASE_EDGE,
        "stroke-width": 1,
      },
      g,
    );
  }
  el(
    "rect",
    {
      x: body.x,
      y: body.y,
      width: body.w,
      height: body.h,
      rx: 0,
      fill: CASE,
      stroke: CASE_EDGE,
      "stroke-width": 1.2,
    },
    g,
  );
  const cap = cut(body, side, body[level ? "h" : "w"] - CAP);
  const line =
    side === "down"
      ? `M${body.x},${cap.y + cap.h}h${body.w}`
      : side === "up"
        ? `M${body.x},${cap.y}h${body.w}`
        : `M${side === "right" ? cap.x + cap.w : cap.x},${body.y}v${body.h}`;
  el("path", { d: line, stroke: CASE_LINE, "stroke-width": 1.4 }, g);
  for (const x of [cap.x + 12, cap.x + cap.w - 12])
    for (const y of [cap.y + 12, cap.y + cap.h - 12])
      el(
        "circle",
        { cx: x, cy: y, r: 3.6, fill: palette().paper, stroke: CASE_EDGE, "stroke-width": 0.8 },
        g,
      );

  // the name is level whichever way the module is turned, between the screws and the sockets
  const names = socketNames(module);
  const { x, y, w, h } = cut(cut(body, side, names), OTHER[side], CAP);
  const [cx, cy] = [x + w / 2, y + h / 2];
  const plate = Math.min(w - 12, plateWidth(module.name));
  el(
    "rect",
    { x: cx - plate / 2, y: cy - PLATE_H / 2, width: plate, height: PLATE_H, rx: 4, fill: PLATE },
    g,
  );
  text(
    cx,
    cy + 5,
    ellipsize(module.name || t("module.unnamed"), NAME_FONT, plate - 10, true),
    { "font-size": NAME_FONT, "font-weight": 700, "text-anchor": "middle", fill: INK },
    g,
  );

  for (const { socket, rect } of sockets) {
    const at = level
      ? { x: rect.x + rect.w / 2, y: side === "down" ? body.y + body.h - 7 : body.y + 15 }
      : { x: side === "right" ? body.x + body.w - 8 : body.x + 8, y: rect.y + rect.h / 2 + 3.5 };
    text(
      at.x,
      at.y,
      ellipsize(socket.name, 10, level ? rect.w : names),
      {
        "font-size": 10,
        "font-weight": 600,
        "text-anchor": level ? "middle" : side === "right" ? "end" : "start",
        fill: "#c9d2dc",
      },
      g,
    );
  }
  if (!sockets.length && !exporting) {
    text(
      cx,
      side === "up" ? body.y + 16 : body.y + body.h - 10,
      t("module.empty"),
      { "font-size": 10, "text-anchor": "middle", fill: "#c9d2dc" },
      g,
    );
  }
}

const OTHER: Record<Facing, Facing> = { down: "up", up: "down", left: "right", right: "left" };

/** A rectangle with `by` taken off one of its sides. */
function cut({ x, y, w, h }: Rect, side: Facing, by: number): Rect {
  if (side === "down") return { x, y, w, h: h - by };
  if (side === "up") return { x, y: y + by, w, h: h - by };
  if (side === "right") return { x, y, w: w - by, h };
  return { x: x + by, y, w: w - by, h };
}

/** The body of a connector that is plugged in, as long as its socket and rounded at its outer end. */
export function drawPlug({ plug, side }: SocketPlace, parent: Element): void {
  const [right, bottom] = [plug.x + plug.w, plug.y + plug.h];
  const r = (...sides: Facing[]): number => (sides.includes(side) ? 7 : 0);
  const [tl, tr, br, bl] = [r("up", "left"), r("up", "right"), r("down", "right"), r("down", "left")];
  el(
    "path",
    {
      d:
        `M${plug.x + tl},${plug.y}H${right - tr}A${tr},${tr} 0 0 1 ${right},${plug.y + tr}` +
        `V${bottom - br}A${br},${br} 0 0 1 ${right - br},${bottom}` +
        `H${plug.x + bl}A${bl},${bl} 0 0 1 ${plug.x},${bottom - bl}` +
        `V${plug.y + tl}A${tl},${tl} 0 0 1 ${plug.x + tl},${plug.y}Z`,
      fill: "#c9d2dc",
      stroke: "#5b6773",
      "stroke-width": 1.3,
    },
    parent,
  );
}

/** A small yellow disc with an exclamation mark. */
export function drawWarning(x: number, y: number, r: number, parent: Element): SVGGElement {
  const g = el("g", {}, parent);
  el("circle", { cx: x, cy: y, r, fill: WARN_FILL, stroke: INK, "stroke-width": r * 0.16 }, g);
  el(
    "rect",
    { x: x - r * 0.12, y: y - r * 0.55, width: r * 0.24, height: r * 0.66, rx: r * 0.1, fill: INK },
    g,
  );
  el("circle", { cx: x, cy: y + r * 0.42, r: r * 0.15, fill: INK }, g);
  return g;
}

/** Where the connector in hand would go: its socket lit, and what letting go of it does. */
export function drawPlugTarget(
  { rect, side }: SocketPlace,
  label: string,
  fits: boolean,
  parent: Element,
): void {
  const color = fits ? palette().selection : palette().errorStroke;
  el(
    "rect",
    {
      x: rect.x - 5,
      y: rect.y - 4,
      width: rect.w + 10,
      height: rect.h + 8,
      rx: 5,
      fill: "none",
      stroke: color,
      "stroke-width": 3,
    },
    parent,
  );
  const w = label.length * 6.6 + 18;
  const x = rect.x + rect.w / 2;
  // over the enclosure, and not over the connector being held
  const y = side === "up" ? rect.y + rect.h + 12 : rect.y - 34;
  el("rect", { x: x - w / 2, y, width: w, height: 22, rx: 6, fill: color }, parent);
  text(
    x,
    y + 15,
    label,
    { "font-size": 12, "font-weight": 600, "text-anchor": "middle", fill: fits ? INK : "#ffffff" },
    parent,
  );
}
