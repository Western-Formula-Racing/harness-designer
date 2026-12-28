/**
 * Modules on the sheet: an enclosure with its connectors along the bottom edge,
 * and the harness connectors plugged into them.
 *
 * Like the symbols of the terminations, an enclosure stands for a thing one can
 * pick up, so it is black in both guises of the sheet and on paper.
 */
import { moduleShape } from "@/core/modules";
import type { SocketPlace } from "@/core/modules";
import type { HarnessDoc, Module, Rect } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import { el, ellipsize, text } from "./svg";

const CASE = "#1b1c21";
const CASE_LINE = "#3a3d47";
const CASE_EDGE = "#5b6773";
const PLATE = "#ffffff";
const INK = "#14151a";
/** The mark of a connector that is not wired as its module needs. */
export const WARN_FILL = "#ffc21a";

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
  const g = el("g", { "data-ent": "module", "data-id": module.id, style: "cursor:move" }, parent);
  if (!exporting) g.setAttribute("data-tip", t("module.open.tip"));

  for (const { rect } of sockets) {
    el(
      "rect",
      {
        x: rect.x,
        y: rect.y - 4,
        width: rect.w,
        height: rect.h + 4,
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
      rx: 8,
      fill: CASE,
      stroke: CASE_EDGE,
      "stroke-width": 1.2,
    },
    g,
  );
  const step = body.y + body.h * 0.4;
  el("path", { d: `M${body.x},${step}H${body.x + body.w}`, stroke: CASE_LINE, "stroke-width": 1.4 }, g);
  for (const x of [body.x + 12, body.x + body.w - 12])
    for (const y of [body.y + 12, step - 10])
      el(
        "circle",
        { cx: x, cy: y, r: 3.6, fill: palette().paper, stroke: CASE_EDGE, "stroke-width": 0.8 },
        g,
      );

  const plate = Math.min(body.w - 24, Math.max(110, module.name.length * 9 + 28));
  const cx = body.x + body.w / 2;
  const top = step + 9;
  el("rect", { x: cx - plate / 2, y: top, width: plate, height: PLATE_H, rx: 4, fill: PLATE }, g);
  text(
    cx,
    top + PLATE_H / 2 + 5,
    ellipsize(module.name || t("module.unnamed"), NAME_FONT, plate - 10, true),
    { "font-size": NAME_FONT, "font-weight": 700, "text-anchor": "middle", fill: INK },
    g,
  );

  for (const { socket, rect } of sockets) {
    text(
      rect.x + rect.w / 2,
      body.y + body.h - 7,
      ellipsize(socket.name, 10, rect.w),
      { "font-size": 10, "font-weight": 600, "text-anchor": "middle", fill: "#c9d2dc" },
      g,
    );
  }
  if (!sockets.length && !exporting) {
    text(
      cx,
      body.y + body.h - 10,
      t("module.empty"),
      { "font-size": 10, "text-anchor": "middle", fill: "#c9d2dc" },
      g,
    );
  }
}

/** The body of a connector that is plugged in, as wide as its socket. */
export function drawPlug({ plug }: SocketPlace, parent: Element): void {
  const r = 7;
  const [right, bottom] = [plug.x + plug.w, plug.y + plug.h];
  el(
    "path",
    {
      d:
        `M${plug.x},${plug.y}H${right}V${bottom - r}A${r},${r} 0 0 1 ${right - r},${bottom}` +
        `H${plug.x + r}A${r},${r} 0 0 1 ${plug.x},${bottom - r}Z`,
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
  el("circle", { cx: x, cy: y, r, fill: WARN_FILL, stroke: "#ffffff", "stroke-width": r * 0.16 }, g);
  el(
    "rect",
    { x: x - r * 0.12, y: y - r * 0.55, width: r * 0.24, height: r * 0.66, rx: r * 0.1, fill: INK },
    g,
  );
  el("circle", { cx: x, cy: y + r * 0.42, r: r * 0.15, fill: INK }, g);
  return g;
}

/** Where the connector in hand would go: its socket lit, and what letting go of it does. */
export function drawPlugTarget(rect: Rect, label: string, fits: boolean, parent: Element): void {
  const color = fits ? palette().selection : palette().errorStroke;
  el(
    "rect",
    {
      x: rect.x - 5,
      y: rect.y - 3,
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
  const y = rect.y - 34;
  el("rect", { x: x - w / 2, y, width: w, height: 22, rx: 6, fill: color }, parent);
  text(
    x,
    y + 15,
    label,
    { "font-size": 12, "font-weight": 600, "text-anchor": "middle", fill: "#ffffff" },
    parent,
  );
}
