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

/** The note of a table, wrapped to a width, or null for one that is tracked and for a drawing on paper. */
export function trackingNote(table: Table, width = MIN_W): TrackingNote | null {
  if (screenMarksLeftOut() || isAutoLinkEnabled(table) || !isCavityTable(table)) return null;
  const { status, about } = trackingTexts();
  const room = width - PAD * 2;
  const lines = [...wrap(status, room, true), ...wrap(about, room, false)];
  const w = Math.max(width, ...lines.map((line) => textWidth(line.text, FONT, line.bold) + PAD * 2));
  return { lines, w, h: lines.length * LINE_H + PAD };
}

/** The note under an open table as wide as this. */
export const noteUnder = (table: Table, width: number): TrackingNote | null =>
  trackingNote(table, Math.max(width, MIN_W));

export function drawTrackingNote(note: TrackingNote, x: number, y: number, parent: Element): void {
  // the class is for the page itself being printed, where nothing is redrawn first
  const g = el("g", { class: "screen-only" }, parent);
  el(
    "rect",
    {
      x,
      y,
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
      x + PAD,
      y + LINE_H * (i + 1) - 1,
      line.text,
      { "font-size": FONT, fill: palette().text, ...(line.bold ? { "font-weight": 700 } : {}) },
      g,
    );
  });
}
