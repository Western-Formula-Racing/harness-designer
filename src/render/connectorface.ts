/**
 * The picture of a connector's face, drawn as part of its cavity table.
 *
 * It is a drawing of lines in the colours of the sheet and not an image, so it
 * follows the theme, stays sharp at any zoom, and is exported and printed like
 * everything else. What the pins show is read off the rows of the table: filled
 * with the colour of their wire, hollow when they have none.
 */
import { isLightColor } from "@/core/colors";
import { pinStates, shownType } from "@/core/connectorpins";
import type { PinState } from "@/core/connectorpins";
import type { ConnectorType, FacePin } from "@/core/connectortypes";
import { cell, destLabel, isBlankCell, tableColumns } from "@/core/doc";
import type { Table } from "@/core/types";
import type { Translate } from "@/i18n";
import { palette } from "./palette";
import type { TableMarks } from "./tables";
import type { Attrs } from "./svg";
import { el, ellipsize, text, textWidth } from "./svg";

/** Clear space between the picture and the edges of the table. */
const PAD = 9;
const LINE_H = 13;
const CAPTION_FONT = 9;
const MAX_HEIGHT = 250;
/** How far apart the closest pins are drawn: fewer of them can be drawn larger. */
const pitchFor = (pins: number): number => (pins <= 3 ? 44 : pins <= 12 ? 32 : pins <= 36 ? 25 : 21);

/** What a type is called on the sheet: `DTM 8, key A · plug`. */
export const typeLabel = (type: ConnectorType, t: Translate): string =>
  (type.key ? t("connector.keyed", { name: type.name, key: type.key }) : type.name) +
  (type.half ? ` · ${t(`connector.half.${type.half}`)}` : "");

const spacings = new Map<string, number>();

/** The distance between the two closest pins of a face, in its own units. */
function spacing(type: ConnectorType): number {
  let min = spacings.get(type.id);
  if (min !== undefined) return min;
  min = Infinity;
  const { pins } = type.face;
  pins.forEach((a, i) => {
    for (const b of pins.slice(0, i)) min = Math.min(min!, Math.hypot(a.x - b.x, a.y - b.y));
  });
  spacings.set(type.id, min);
  return min;
}

const scaleFor = (type: ConnectorType, width: number): number =>
  Math.min(
    pitchFor(type.labels.length) / spacing(type),
    Math.max(1, width - PAD * 2) / type.face.box.w,
    MAX_HEIGHT / type.face.box.h,
  );

/** The room the picture takes in a table this wide: none when it is closed. */
export function faceHeight(table: Table, width: number): number {
  const type = shownType(table);
  if (!type) return 0;
  const drawn = type.face.box.h * scaleFor(type, width);
  return Math.ceil(PAD * 2 + drawn + LINE_H * (type.note ? 2 : 1));
}

type FaceMarks = Pick<TableMarks, "lit" | "picked" | "exporting">;

/** Draws the face at the top of `parent`, `top` down from the table's corner. */
export function drawFace(
  table: Table,
  width: number,
  top: number,
  t: Translate,
  parent: Element,
  marks: FaceMarks = {},
): void {
  const type = shownType(table);
  if (!type) return;
  const { face } = type;
  const k = scaleFor(type, width);
  const cx = width / 2 - (face.box.x + face.box.w / 2) * k;
  const cy = top + PAD - face.box.y * k;
  const g = el("g", {}, parent);

  const art = el("g", { transform: `translate(${cx},${cy}) scale(${k})`, "pointer-events": "none" }, g);
  for (const shape of face.shapes) {
    const shell = shape.part === "shell";
    el(
      "path",
      {
        d: shape.d,
        fill: shell ? (shape.tint ?? palette().tableTitleBg) : "none",
        "fill-opacity": shape.tint ? 0.3 : 1,
        stroke: palette().bundleOuter,
        // the outline keeps its weight whatever the face is measured in
        "stroke-width": (shell ? 1.2 : 1) / k,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      },
      art,
    );
  }

  const states = pinStates(table);
  const cols = tableColumns(table);
  /** What is on the pin, so that a long table need not be scrolled to: `41 · 24V → ECU.3`. */
  const tipOf = (label: string): string => {
    const rows = (states.get(label)?.rows ?? []).map((i) => table.rows[i]);
    const net = rows.map((row) => cell(row, cols.net)).find((v) => !isBlankCell(v));
    const to = rows.map((row) => destLabel(row, cols)).filter(Boolean);
    const wired = to.length ? ` → ${to.join(", ")}` : ` · ${t("connector.noWire")}`;
    return `${label}${net ? ` · ${net}` : ""}${wired}`;
  };
  for (const pin of face.pins) {
    drawPin(
      table.id,
      pin,
      states.get(pin.label),
      { x: cx + pin.x * k, y: cy + pin.y * k, r: pin.r * k },
      g,
      marks,
      marks.exporting ? "" : tipOf(pin.label),
    );
  }

  const captions = [`${t("connector.wireSide")} · ${type.part}`, ...(type.note ? [t(type.note)] : [])];
  captions.forEach((line, i) => {
    const caption = text(
      width / 2,
      top + PAD + face.box.h * k + 6 + LINE_H * (i + 1) - 3,
      ellipsize(line, CAPTION_FONT, width - PAD),
      { "font-size": CAPTION_FONT, "text-anchor": "middle", fill: palette().textDim },
      g,
    );
    if (!marks.exporting) caption.setAttribute("data-tip", line);
  });
}

function drawPin(
  tableId: string,
  pin: FacePin,
  state: PinState | undefined,
  at: { x: number; y: number; r: number },
  parent: Element,
  marks: FaceMarks,
  tip: string,
): void {
  const { x, y, r } = at;
  const g = el(
    "g",
    { "data-ent": "table", "data-id": tableId, "data-pin": pin.label, style: "cursor:pointer" },
    parent,
  );

  if (tip) g.setAttribute("data-tip", tip);

  // the pin that was picked stands out among the others of its net
  const picked = marks.picked === pin.label;
  if (picked || state?.rows.some((row) => marks.lit?.has(row))) {
    const w = picked ? 4.2 : 1.8;
    el(
      "circle",
      { cx: x, cy: y, r: r + 1 + w / 2, fill: "none", stroke: palette().selection, "stroke-width": w },
      g,
    );
  }

  const [first, second] = state?.wires ?? [];
  const base = first && (first[0] ?? palette().wireUnknown);
  // an empty pin is a hole, seen through to the shell: white is the colour of a wire
  el("circle", { cx: x, cy: y, r, fill: base ?? "transparent" }, g);
  // two wires in one contact: half the pin each
  const other = second && (second[0] ?? palette().wireUnknown);
  const split = !!other && other !== base;
  if (split) el("path", { d: `M${x},${y - r}A${r},${r} 0 0 1 ${x},${y + r}Z`, fill: other }, g);
  // the tracer of a two-colour wire, or the colour a pin with no wire is waiting for, as a ring inside the edge
  const ring = first ? (split ? undefined : first[1]) : state?.planned?.[0];
  if (ring) {
    const w = Math.max(1.6, r * 0.24);
    el("circle", { cx: x, cy: y, r: r - w / 2, fill: "none", stroke: ring, "stroke-width": w }, g);
  }
  // two wires are two whatever their colours
  if (second)
    el("path", { d: `M${x},${y - r}V${y + r}`, stroke: palette().bundleInner, "stroke-width": 1.2 }, g);
  const edge: Attrs = first
    ? { stroke: palette().swatchBorder, "stroke-width": 1.1 }
    : { stroke: palette().textDim, "stroke-width": 0.8, "stroke-dasharray": "2.2 1.8" };
  el("circle", { cx: x, cy: y, r, fill: "none", ...edge }, g);

  const room = (r - (ring ? r * 0.24 : 0)) * 1.75;
  const wide = textWidth(pin.label, 10, true);
  const size = Math.min(10, r * 1.15, (10 * room) / Math.max(wide, 1));
  // over two wires no one ink can be read on both, so the number brings its own ground
  if (second) el("circle", { cx: x, cy: y, r: size * 0.72, fill: palette().bundleInner }, g);
  const ink = base && !second ? (isLightColor(base) ? "#222222" : "#ffffff") : palette().text;
  text(
    x,
    y + size * 0.35,
    pin.label,
    {
      "font-size": Math.round(size * 100) / 100,
      "font-weight": 600,
      "text-anchor": "middle",
      fill: ink,
      "pointer-events": "none",
    },
    g,
  );
}
