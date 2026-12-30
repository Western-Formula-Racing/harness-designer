/** What the sheet says under a pin table whose automatic tracking is off. */
import { isAutoLinkEnabled, isCavityTable } from "@/core/cavity";
import type { Table } from "@/core/types";
import { t } from "@/i18n";
import { palette } from "./palette";
import { screenMarksLeftOut } from "./screenonly";
import { el, text, textWidth } from "./svg";

const FONT = 9;
const LINE_H = 12;
const PAD = 5;
/** Narrower than this it takes too many lines, so under a narrow table it sticks out. */
const MIN_W = 190;

interface Line {
  text: string;
  bold: boolean;
}

export interface TrackingNote {
  lines: Line[];
  w: number;
  h: number;
  /** the whole of it, when the lines are not */
  tip?: string;
}

/** The mark and the words, here and in the table view: what is off, what that stops, and the way back. */
export const trackingTexts = (): { status: string; about: string } => ({
  status: `⊘ ${t("props.table.autoLinkOff")}`,
  about: t("table.trackingOff", { action: t("menu.autoLinkOn") }),
});

function wrap(value: string, width: number, bold: boolean): Line[] {
  const lines: string[] = [];
  for (const word of value.split(" ")) {
    const longer = `${lines.at(-1)} ${word}`;
    if (lines.length && textWidth(longer, FONT, bold) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines.map((line) => ({ text: line, bold }));
}

/** Whether a table is to say that its tracking is off: it is, and this is not a drawing on paper. */
export const saysTrackingOff = (table: Table): boolean =>
  !screenMarksLeftOut() && !isAutoLinkEnabled(table) && isCavityTable(table);

/** The note of a table, wrapped to a width, or null for one with nothing to say. */
export function trackingNote(table: Table, width = MIN_W): TrackingNote | null {
  if (!saysTrackingOff(table)) return null;
  const { status, about } = trackingTexts();
  const room = width - PAD * 2;
  const lines = [...wrap(status, room, true), ...wrap(about, room, false)];
  const w = Math.max(width, ...lines.map((line) => textWidth(line.text, FONT, line.bold) + PAD * 2));
  return { lines, w, h: lines.length * LINE_H + PAD };
}

/** On one line, where there is no room for more: what is off, and where to turn it back on. The rest is its tip. */
export function shortTrackingNote(table: Table): TrackingNote | null {
  if (!saysTrackingOff(table)) return null;
  const { status, about } = trackingTexts();
  const line = `${status} · ${t("table.trackingHere")}`;
  return {
    lines: [{ text: line, bold: true }],
    w: textWidth(line, FONT, true) + PAD * 2,
    h: LINE_H + PAD,
    tip: `${status}. ${about}`,
  };
}

/** The short mark on the table itself, for when something in front is on the note: the sign, or the `words` as well. */
export function drawOffMark(
  x: number,
  y: number,
  size: number,
  options: { words?: boolean; end?: boolean } = {},
): SVGTextElement {
  const { status } = trackingTexts();
  return text(x, y, options.words ? status : "⊘", {
    class: "screen-only",
    role: "img",
    "aria-label": status,
    "font-size": size,
    fill: palette().text,
    ...(options.end ? { "text-anchor": "end" } : {}),
  });
}

/** The note under an open table as wide as this. */
export const noteUnder = (table: Table, width: number): TrackingNote | null =>
  trackingNote(table, Math.max(width, MIN_W));

/** Draws a note with its corner at x, y; one that is `turned` is read from the bottom up. */
export function drawTrackingNote(
  note: TrackingNote,
  x: number,
  y: number,
  /** what a press on it is a press on */
  target: { ent: "node" | "table"; id: string },
  parent: Element,
  turned = false,
): void {
  const g = el(
    "g",
    {
      // for the page itself being printed, where nothing is redrawn first
      class: "screen-only",
      transform: turned ? `translate(${x},${y + note.w}) rotate(-90)` : `translate(${x},${y})`,
      "data-ent": target.ent,
      "data-id": target.id,
      ...(note.tip ? { "data-tip": note.tip } : {}),
      style: "cursor:move",
    },
    parent,
  );
  el(
    "rect",
    {
      x: 0,
      y: 0,
      width: note.w,
      height: note.h,
      fill: palette().tableHeadBg,
      stroke: palette().tableBorder,
      "stroke-width": 1,
      "stroke-dasharray": "4 2",
    },
    g,
  );
  note.lines.forEach((line, i) => {
    text(
      PAD,
      LINE_H * (i + 1) - 1,
      line.text,
      { "font-size": FONT, fill: palette().text, ...(line.bold ? { "font-weight": 700 } : {}) },
      g,
    );
  });
}
