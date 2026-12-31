import type { PinNeed } from "@/core/modules";
import { isCavityTable, tableColumns, type TableColumns } from "@/core/cavity";
import { colorsOf } from "@/core/colors";
import { hasTypeLine, isPictureOnly } from "@/core/connectorpins";
import { connectorType } from "@/core/connectortypes";
import type { PinInfo } from "@/core/pininfo";
import type { RowSuggestions } from "@/core/wiresuggest";
import { suggestedWires, suggestionCount } from "@/core/wiresuggest";
import type { DocMeta, HarnessDoc, Table } from "@/core/types";
import { t as translate } from "@/i18n";
import type { Translate } from "@/i18n";
import { drawFace, faceHeight, pictureWidth, typeLabel } from "./connectorface";
import type { Attrs } from "./svg";
import { el, ellipsize, text, textWidth } from "./svg";
import { WARN_FILL, drawWarning } from "./modules";
import { palette } from "./palette";
import { screenMarksLeftOut } from "./screenonly";
import { drawOffMark, drawTrackingNote, noteUnder, saysTrackingOff, trackingTexts } from "./trackingnote";

/** Row height and text size of the tables. */
export const ROW_H = 17;
export const FONT = 11;
const MIN_COL = 30;
const MAX_COL = 360;

/**
 * Index of the column holding wire colours. Swatches are drawn only there: a
 * cell reading "rosso" in a prose column stays prose.
 */
function colorColumn(t: Table): number | undefined {
  return tableColumns(t).color;
}

/** What a cell shows after what is written in it: where the wire comes out past the splice it goes to. */
export function beyondText(t: Table, row: number, col: number, cols: TableColumns): string {
  const beyond = t.beyond?.[row];
  if (!beyond) return "";
  if (col === cols.dest) return ` → ${beyond.to}`;
  return col === cols.destPin ? (beyond.pins ?? "") : "";
}

/**
 * The wires suggested for the tables on show. They are told here before drawing,
 * and not with the drawing, because the columns are as wide as what is in them
 * and the width of a table is asked for in many places.
 */
const suggested = new WeakMap<Table, RowSuggestions>();

export function setSuggestions(table: Table, rows: RowSuggestions | undefined): void {
  if (rows) suggested.set(table, rows);
  else suggested.delete(table);
}

/** Tells the tables of a drawing what is suggested for them, for one that is measured before it is first drawn. */
export function suggestAll(doc: HarnessDoc): void {
  const offers = suggestedWires(doc);
  for (const table of doc.tables) setSuggestions(table, offers.get(table.id));
}

/** What a cell with nothing in it says of the wire suggested there. */
export function suggestedText(
  rows: RowSuggestions | undefined,
  row: number,
  col: number,
  cols: TableColumns,
  t: Translate,
): string {
  const offer = rows?.get(row);
  if (!offer || (col !== cols.dest && col !== cols.destPin)) return "";
  if (!offer.to) return col === cols.dest ? t("suggest.options", { n: offer.options ?? 0 }) : "";
  if (cols.destPin === undefined) return offer.to;
  const [connector = "", cavity = ""] = offer.to.split(".");
  return col === cols.dest ? connector : cavity;
}

/** Room for the button that takes a suggestion. */
const TAKE_W = 18;

export function tableColumnWidths(t: Table): number[] {
  const columns = Math.max(t.head?.length ?? 0, ...t.rows.map((r) => r.length), 1);
  const colorCol = colorColumn(t);
  const cols = tableColumns(t);
  const widths: number[] = [];

  for (let c = 0; c < columns; c++) {
    const heading = t.head?.[c];
    let width = heading ? textWidth(heading, FONT, true) + 14 : MIN_COL;
    for (const [index, row] of t.rows.entries()) {
      const value = (row[c] ?? "") + beyondText(t, index, c, cols);
      const bands = c === colorCol ? colorsOf(value) : null;
      width = Math.max(width, bands ? Math.max(34, bands.length * 13 + 8) : textWidth(value, FONT) + 14);
    }
    const offers = screenMarksLeftOut() ? undefined : suggested.get(t);
    if (offers && (c === cols.dest || c === cols.destPin)) {
      for (const row of offers.keys()) {
        const offer = suggestedText(offers, row, c, cols, translate);
        width = Math.max(width, textWidth(offer, FONT) + 14 + (c === cols.dest ? TAKE_W : 0));
      }
    }
    widths.push(Math.max(MIN_COL, Math.min(MAX_COL, width)));
  }
  return widths;
}

/** Where each part of a table starts, down from its corner; a part it has not got takes no room. */
interface Bands {
  /** the line saying what connector it is, or null */
  type: number | null;
  /** the picture under that line */
  face: number;
  head: number;
  rows: number;
  end: number;
}

function bands(table: Table, width: number): Bands {
  const type = table.title ? ROW_H : 0;
  if (isPictureOnly(table)) {
    const end = type + faceHeight(table, width);
    return { type: null, face: type, head: end, rows: end, end };
  }
  const typed = hasTypeLine(table);
  const face = type + (typed ? ROW_H : 0);
  const head = face + faceHeight(table, width);
  const rows = head + (table.head?.length ? ROW_H : 0);
  return { type: typed ? type : null, face, head, rows, end: rows + table.rows.length * ROW_H };
}

/** The end of the Type line that opens and closes the picture. */
const TOGGLE_W = 24;

const hasFace = (table: Table): boolean => !!connectorType(table.connector?.type);

/** How wide the table is drawn: its columns, or the picture when that is all it shows. */
export const tableWidth = (table: Table): number =>
  isPictureOnly(table)
    ? pictureWidth(table, TOGGLE_W * 2)
    : tableColumnWidths(table).reduce((a, b) => a + b, 0);

export function titleBlockLayout(
  meta: DocMeta,
  t: Translate,
): { X1: number; X2: number; W: number; H: number } {
  const X1 = Math.max(
    250,
    textWidth(meta.title || "-", 13, true) + 18,
    textWidth(meta.description, 10.5) + 18,
    textWidth(t("meta.description"), 7.5) + 18,
  );
  const middle = Math.max(
    130,
    textWidth(meta.partNumber || "-", 11, true) + 16,
    textWidth(meta.revision, 11, true) + 16,
    textWidth(`${meta.drawnBy}  ${meta.date}`, 10) + 16,
    textWidth(t("meta.drawnByDate"), 7.5) + 16,
  );
  const right = Math.max(120, textWidth(meta.company, 13, true) + 28);
  return { X1, X2: X1 + middle, W: X1 + middle + right, H: ROW_H * 4 };
}

/**
 * How big a table is drawn. The note of the screen under it is counted only when
 * asked for: what is worked out from this is mostly where things are saved.
 */
export function tableSize(
  table: Table,
  meta: DocMeta,
  t: Translate,
  withNote = false,
): { w: number; h: number } {
  if (table.kind === "title") {
    const layout = titleBlockLayout(meta, t);
    return { w: layout.W, h: layout.H };
  }
  const w = tableWidth(table);
  const { end } = bands(table, w);
  const note = withNote ? noteUnder(table, w) : null;
  return note ? { w: Math.max(w, note.w), h: end + note.h } : { w, h: end };
}

/**
 * What Find has turned up, for the sheet to mark.
 *
 * Keys are the ones `cellKey` gives (`t` for the title, `y` for the Type line, `h:2` for a heading,
 * `r:3:1` for a cell). `current` is the one match the person is looking at, in
 * the form `tableId|key`, drawn stronger than the rest.
 */
export interface FoundMarks {
  tables: ReadonlyMap<string, ReadonlySet<string>>;
  current: string | null;
}

/** What is marked in a table besides what Find found, and what it is drawn for. */
export interface TableMarks {
  /** rows whose colour is not the one of their net */
  overrides?: ReadonlySet<number>;
  /** rows whose size is not the one of their net */
  otherSizes?: ReadonlySet<number>;
  /** rows that are not on the net the module or the mated connector has there, with that net */
  needs?: ReadonlyMap<number, PinNeed>;
  /** rows on the net that is lit */
  lit?: ReadonlySet<number>;
  /** the cavity that was picked */
  picked?: string;
  /** what each pin is and where it goes, for the picture to tell when pointed at */
  info?: (table: Table, cavity: string) => PinInfo;
  /** drawn for a file or for paper, where there is nothing to press */
  exporting?: boolean;
}

/** The note under a table, on a layer of its own: it goes behind every table, and hides nothing of one. */
export function drawTableNote(table: Table, parent: Element): void {
  const w = tableWidth(table);
  const note = noteUnder(table, w);
  if (note)
    drawTrackingNote(note, table.x, table.y + bands(table, w).end, { ent: "table", id: table.id }, parent);
}

export function drawTable(
  table: Table,
  meta: DocMeta,
  t: Translate,
  parent: Element,
  /** rows to highlight in red: same colour across more than two connectors */
  errorRows?: ReadonlySet<number>,
  /** cells Find matched in this table, and which of them is the current one */
  found?: ReadonlySet<string>,
  currentKey?: string,
  /** no connector on the sheet answers to this table */
  orphan = false,
  nets: TableMarks = {},
): void {
  const g = el(
    "g",
    {
      transform: `translate(${table.x},${table.y})`,
      "data-ent": "table",
      "data-id": table.id,
      style: "cursor:move",
    },
    parent,
  );
  if (table.kind === "title") {
    drawTitleBlock(meta, t, g);
    return;
  }

  const widths = tableColumnWidths(table);
  const W = tableWidth(table);
  const at = bands(table, W);
  const H = at.end;
  const colorCol = colorColumn(table);
  const cols = tableColumns(table);
  const { cavity: cavityCol, section: sizeCol } = cols;
  /** buttons and marks, put on last, over the hit area of the title */
  const onTop: SVGElement[] = [];
  let y = 0;

  /** Marks one cell Find matched; behind the text, so the text stays readable. */
  const mark = (key: string, x: number, top: number, w: number): void => {
    if (!found?.has(key)) return;
    const current = key === currentKey;
    el(
      "rect",
      {
        x,
        y: top,
        width: w,
        height: ROW_H,
        fill: palette().foundFill,
        "fill-opacity": current ? 0.75 : 0.35,
        stroke: current ? palette().foundEdge : "none",
        "stroke-width": current ? 1.5 : 0,
        "pointer-events": "none",
      },
      g,
    );
  };

  el(
    "rect",
    {
      x: 0,
      y: 0,
      width: W,
      height: H,
      fill: palette().bundleInner,
      stroke: palette().tableBorder,
      "stroke-width": 1.2,
    },
    g,
  );

  /** A mark in the title, or in another cell, that has something to say when pointed at and is otherwise that cell. */
  const hint = (mark: SVGElement, tip: string, row = TITLE_ROW, col = 0): void => {
    if (nets.exporting) return;
    const attrs = {
      "data-tip": tip,
      "data-ent": "table",
      "data-id": table.id,
      "data-row": row,
      "data-col": col,
    };
    for (const [name, value] of Object.entries(attrs)) mark.setAttribute(name, String(value));
    onTop.push(mark);
  };

  const isolated = saysTrackingOff(table);
  const { status, about } = trackingTexts();
  if (isolated && !table.title) {
    // with no title it goes in the space after the last heading, or over the picture
    const off = drawOffMark(W - 1.5, (isPictureOnly(table) ? 0 : at.head) + 8, 8, { end: true });
    hint(off, `${status}. ${about}`, HEAD_ROW, widths.length - 1);
  }

  if (table.title) {
    el(
      "rect",
      {
        x: 0,
        y: 0,
        width: W,
        height: ROW_H,
        fill: palette().tableTitleBg,
        stroke: palette().tableBorder,
        "stroke-width": 1,
      },
      g,
    );
    mark("t", 0, 0, W);
    const title = ellipsize(
      // a connector's housing is read off its table, where the pin-out is
      table.housing ? `${table.title}  ·  ${table.housing}` : table.title,
      FONT + 1,
      W -
        10 -
        (isolated ? 16 : 0) -
        (orphan ? 16 : 0) -
        (!nets.exporting && suggestionCount(suggested.get(table)) > 1 ? TAKE_ALL_W * 2 : 0) -
        (isCavityTable(table) && !nets.exporting ? TOGGLE_W * (hasFace(table) ? 4 : 2) : 0),
      true,
    );
    text(
      W / 2,
      ROW_H - 5,
      title,
      {
        "font-size": FONT + 1,
        "font-weight": 700,
        "text-anchor": "middle",
        fill: orphan ? palette().errorStroke : palette().text,
      },
      g,
    );
    if (orphan) {
      hint(
        text(6, ROW_H - 5, "⚠", { "font-size": FONT + 1, fill: palette().errorStroke }, g),
        t("table.noConnector"),
      );
    }
    const offers = nets.exporting ? 0 : suggestionCount(suggested.get(table));
    if (offers > 1) onTop.push(drawTakeAll(orphan ? 20 : 3, offers, table, t));
    if (isolated) {
      // said here too, since the table in front may be on the note
      const x = 6 + (orphan ? 16 : 0) + (offers > 1 ? TAKE_ALL_W : 0);
      const room = (W - textWidth(title, FONT + 1, true)) / 2 - x - 6;
      const fits = textWidth(status, 9) <= room;
      hint(drawOffMark(x, ROW_H - 5, fits ? 9 : FONT + 1, { words: fits }), `${status}. ${about}`);
    }
    // the control at the end, on a table that folds and only on screen
    const folds = isCavityTable(table) && !nets.exporting;
    const pictured = folds && hasFace(table) && hasTypeLine(table);
    if (folds) onTop.push(drawFold(W, table, t));
    if (pictured) onTop.push(drawViewSwitch(W - TOGGLE_W, table, t));
    y += ROW_H;
  }

  if (at.type !== null) {
    drawTypeLine(table, W, at.type, t, g, nets.exporting ?? false, mark);
    drawFace(table, W, at.face, t, g, nets);
    y = at.head;
  }

  if (isPictureOnly(table)) {
    drawFace(table, W, at.face, t, g, { ...nets, found: foundRows(found) });
    // a row with an error is not there to be seen, so the edge says there is one
    if (errorRows?.size)
      el(
        "rect",
        {
          x: 0,
          y: 0,
          width: W,
          height: H,
          fill: "none",
          stroke: palette().errorStroke,
          "stroke-width": 1.6,
          "pointer-events": "none",
        },
        g,
      );
    drawTitleHit(table, W, g, onTop);
    return;
  }

  if (table.head?.length) {
    el(
      "rect",
      {
        x: 0,
        y,
        width: W,
        height: ROW_H,
        fill: palette().tableHeadBg,
        stroke: palette().tableBorder,
        "stroke-width": 0.8,
      },
      g,
    );
    let x = 0;
    table.head.forEach((heading, c) => {
      const w = widths[c] ?? MIN_COL;
      mark(`h:${c}`, x, y, w);
      text(
        x + 5,
        y + ROW_H - 5,
        ellipsize(heading, FONT, w - 9, true),
        {
          "font-size": FONT,
          "font-weight": 600,
          fill: palette().text,
        },
        g,
      );
      x += w;
    });
    y += ROW_H;
  }

  const offerHits: { right: number; y: number; r: number; c: number }[] = [];
  const cellHits: { x: number; y: number; w: number; r: number; c: number }[] = [];

  table.rows.forEach((row, rowIndex) => {
    let x = 0;
    // same colour across more than two connectors: the row has to stand out
    const inError = errorRows?.has(rowIndex) ?? false;
    if (inError) {
      el("rect", { x: 0, y, width: W, height: ROW_H, fill: palette().errorFill }, g);
    }
    const need = nets.needs?.get(rowIndex);
    if (need !== undefined) {
      el(
        "rect",
        { x: 0, y, width: W, height: ROW_H, fill: WARN_FILL, "fill-opacity": 0.3, "pointer-events": "none" },
        g,
      );
    }
    const picked = !!nets.picked && (row[cavityCol ?? -1] ?? "").trim() === nets.picked;
    if (nets.lit?.has(rowIndex) || picked) {
      const strength = picked ? 0.5 : 0.28;
      el(
        "rect",
        { x: 0, y, width: W, height: ROW_H, fill: palette().selection, "fill-opacity": strength },
        g,
      );
    }
    for (let c = 0; c < widths.length; c++) {
      cellHits.push({ x, y, w: widths[c] ?? MIN_COL, r: rowIndex, c });
      const w = widths[c] ?? MIN_COL;
      const value = row[c] ?? "";
      const bands = c === colorCol ? colorsOf(value) : null;
      mark(`r:${rowIndex}:${c}`, x, y, w);
      if (bands) {
        const x0 = x + 4;
        const y0 = y + 3.5;
        const w0 = w - 8;
        const h0 = ROW_H - 7;
        bands.forEach((color, i) => {
          el(
            "rect",
            { x: x0 + (w0 * i) / bands.length, y: y0, width: w0 / bands.length, height: h0, fill: color },
            g,
          );
        });
        el(
          "rect",
          {
            x: x0,
            y: y0,
            width: w0,
            height: h0,
            fill: "none",
            stroke: inError ? palette().errorStroke : palette().swatchBorder,
            "stroke-width": inError ? 1.6 : 0.8,
          },
          g,
        );
        if (nets.overrides?.has(rowIndex)) overrideMark(x + w, y, g);
        // No name over the swatch. It only ever fitted on single colours, so
        // the column came out half labelled and half not, and the eye read the
        // difference as meaning something it did not.
      } else if (value !== "") {
        text(
          x + 5,
          y + ROW_H - 5,
          ellipsize(value, FONT, w - 9),
          { "font-size": FONT, fill: palette().text },
          g,
        );
        if (c === sizeCol && nets.otherSizes?.has(rowIndex)) overrideMark(x + w, y, g);
      }
      const beyond = bands ? "" : beyondText(table, rowIndex, c, cols);
      if (beyond) {
        // a space at the start of a text is dropped, so the gap is measured instead
        const from = value ? textWidth(`${value} `, FONT) : 0;
        text(
          x + 5 + from,
          y + ROW_H - 5,
          ellipsize(beyond.trimStart(), FONT, w - 9 - from),
          { "font-size": FONT, fill: palette().textDim },
          g,
        );
      }
      const offer = nets.exporting ? "" : suggestedText(suggested.get(table), rowIndex, c, cols, t);
      if (offer && !value.trim()) {
        const takes = c === cols.dest;
        text(
          x + 5,
          y + ROW_H - 5,
          ellipsize(offer, FONT, w - 9 - (takes ? TAKE_W : 0)),
          { "font-size": FONT, "font-style": "italic", fill: palette().textDim },
          g,
        );
        if (takes) offerHits.push({ right: x + w, y, r: rowIndex, c });
      }
      x += w;
    }
    if (need !== undefined) {
      const right = widths.slice(0, (cavityCol ?? 0) + 1).reduce((sum, w) => sum + w, 0);
      drawWarning(right - 9, y + ROW_H / 2, 6, g);
    }
    el("line", { x1: 0, y1: y, x2: W, y2: y, stroke: palette().tableLine, "stroke-width": 0.7 }, g);
    y += ROW_H;
  });

  let x = 0;
  for (let c = 0; c < widths.length - 1; c++) {
    x += widths[c] ?? MIN_COL;
    el("line", { x1: x, y1: at.head, x2: x, y2: y, stroke: palette().tableLine, "stroke-width": 0.7 }, g);
  }

  // Per-cell hit areas, on top of everything else: they are what lets a cell be
  // edited directly on the sheet. They stay invisible and do not steal the
  // table drag, which still starts from the group.
  for (const hit of cellHits) {
    const need = nets.needs?.get(hit.r);
    el(
      "rect",
      {
        x: hit.x,
        y: hit.y,
        width: hit.w,
        height: ROW_H,
        fill: "transparent",
        "data-ent": "table",
        "data-id": table.id,
        "data-row": hit.r,
        "data-col": hit.c,
        ...(need === undefined ? {} : { "data-tip": needText(need, t) }),
        style: "cursor:text",
      },
      g,
    );
  }
  for (const hit of offerHits) {
    const offer = suggested.get(table)?.get(hit.r);
    if (offer) drawTake(hit.right, hit.y, hit.r, hit.c, offer.to, table, t, g);
  }
  // headers: same thing, with row -1 to tell them apart
  if (table.head?.length) {
    const headY = at.head;
    let hx = 0;
    table.head.forEach((_h, c) => {
      const w = widths[c] ?? MIN_COL;
      el(
        "rect",
        {
          x: hx,
          y: headY,
          width: w,
          height: ROW_H,
          fill: "transparent",
          "data-ent": "table",
          "data-id": table.id,
          "data-row": -1,
          "data-col": c,
          style: "cursor:text",
        },
        g,
      );
      hx += w;
    });
  }
  drawTitleHit(table, W, g, onTop);
}

/** The button of a suggested wire: a tick that takes it, or an arrow that opens the list when there are several. */
function drawTake(
  right: number,
  top: number,
  row: number,
  col: number,
  to: string | undefined,
  table: Table,
  t: Translate,
  parent: Element,
): void {
  const g = el(
    "g",
    {
      "data-ent": "table",
      "data-id": table.id,
      "data-row": row,
      "data-col": col,
      "data-suggest": "one",
      "data-tip": to ? t("suggest.take", { to }) : t("suggest.choose"),
      style: "cursor:pointer",
    },
    parent,
  );
  el("rect", { x: right - TAKE_W, y: top, width: TAKE_W, height: ROW_H, fill: "transparent" }, g);
  const [x, y] = [right - TAKE_W / 2 - 1, top + ROW_H / 2];
  if (to) {
    el(
      "rect",
      {
        x: x - 6.5,
        y: y - 6.5,
        width: 13,
        height: 13,
        rx: 3.5,
        fill: palette().selection,
        "fill-opacity": 0.3,
      },
      g,
    );
  }
  el(
    "path",
    {
      d: to
        ? `M${x - 3.5},${y}L${x - 1},${y + 3}L${x + 3.8},${y - 3}`
        : `M${x - 3.5},${y - 2}L${x},${y + 2}L${x + 3.5},${y - 2}`,
      fill: "none",
      stroke: to ? palette().text : palette().textDim,
      "stroke-width": 1.6,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    g,
  );
}

const TAKE_ALL_W = 32;

/** The button in the title that takes every suggestion of the table. */
function drawTakeAll(left: number, n: number, table: Table, t: Translate): SVGGElement {
  const g = el("g", {
    "data-ent": "table",
    "data-id": table.id,
    "data-suggest": "all",
    "data-tip": t("suggest.takeAll", { n }),
    style: "cursor:pointer",
  });
  el(
    "rect",
    {
      x: left,
      y: 2,
      width: TAKE_ALL_W - 3,
      height: ROW_H - 4,
      rx: 4,
      fill: palette().selection,
      "fill-opacity": 0.3,
    },
    g,
  );
  text(
    left + (TAKE_ALL_W - 3) / 2,
    ROW_H - 5.5,
    `✓ ${n}`,
    { "font-size": 9.5, "font-weight": 700, "text-anchor": "middle", fill: palette().text },
    g,
  );
  return g;
}

/** What the title answers to, and over it its buttons and marks. */
function drawTitleHit(table: Table, W: number, g: Element, onTop: readonly SVGElement[]): void {
  // title: row -2
  if (table.title) {
    el(
      "rect",
      {
        x: 0,
        y: 0,
        width: W,
        height: ROW_H,
        fill: "transparent",
        "data-ent": "table",
        "data-id": table.id,
        "data-row": -2,
        "data-col": 0,
        style: "cursor:text",
      },
      g,
    );
  }
  g.append(...onTop);
}

/** The rows Find matched a cell of. */
export function foundRows(found: ReadonlySet<string> | undefined): Set<number> {
  const rows = new Set<number>();
  for (const key of found ?? []) {
    const row = /^r:(\d+):/.exec(key)?.[1];
    if (row !== undefined) rows.add(Number(row));
  }
  return rows;
}

/** The button that goes from the rows to the connector alone, and back: it shows what pressing it gives. */
function drawViewSwitch(right: number, table: Table, t: Translate): SVGGElement {
  const only = isPictureOnly(table);
  const g = el("g", {
    "data-ent": "table",
    "data-id": table.id,
    "data-toggle": "view",
    "data-tip": t(only ? "connector.viewTable" : "connector.viewPicture"),
    style: "cursor:pointer",
  });
  el("rect", { x: right - TOGGLE_W, y: 0, width: TOGGLE_W, height: ROW_H, fill: "transparent" }, g);
  const [x, y] = [right - TOGGLE_W / 2, ROW_H / 2];
  const line: Attrs = { fill: "none", stroke: palette().text, "stroke-width": 1.2 };
  if (only) {
    el(
      "path",
      {
        d: `M${x - 5.5},${y - 4}H${x + 5.5}M${x - 5.5},${y}H${x + 5.5}M${x - 5.5},${y + 4}H${x + 5.5}`,
        ...line,
      },
      g,
    );
  } else {
    el("rect", { x: x - 6.5, y: y - 5, width: 13, height: 10, rx: 2.5, ...line }, g);
    for (const dx of [-3, 0, 3])
      for (const dy of [-2, 2]) el("circle", { cx: x + dx, cy: y + dy, r: 0.9, fill: palette().text }, g);
  }
  return g;
}

/** The control that folds the table into the tag of its connector. */
function drawFold(W: number, table: Table, t: Translate): SVGGElement {
  const g = el("g", {
    "data-ent": "table",
    "data-id": table.id,
    "data-toggle": "table",
    "data-tip": t("collapse.close"),
    style: "cursor:pointer",
  });
  el("rect", { x: W - TOGGLE_W, y: 0, width: TOGGLE_W, height: ROW_H, fill: "transparent" }, g);
  const [x, y] = [W - TOGGLE_W / 2, ROW_H / 2];
  el(
    "path",
    {
      d: `M${x - 4.5},${y}H${x + 4.5}`,
      stroke: palette().text,
      "stroke-width": 1.8,
      "stroke-linecap": "round",
    },
    g,
  );
  return g;
}

/**
 * The line saying what connector the table is of, with the arrow that opens the
 * picture. On paper the arrow is left out, and a type nobody has picked is a dash.
 */
function drawTypeLine(
  table: Table,
  W: number,
  top: number,
  t: Translate,
  g: Element,
  exporting: boolean,
  mark: (key: string, x: number, top: number, w: number) => void,
): void {
  const id = table.connector?.type ?? "";
  const type = connectorType(id);
  const toggle = hasFace(table) && !exporting;
  el(
    "rect",
    {
      x: 0,
      y: top,
      width: W,
      height: ROW_H,
      fill: palette().bundleInner,
      stroke: palette().tableBorder,
      "stroke-width": 0.8,
    },
    g,
  );
  const label = t("connector.type");
  mark("y", 0, top, W);
  const x = 5 + textWidth(label, FONT) + 7;
  text(5, top + ROW_H - 5, label, { "font-size": FONT, fill: palette().textDim }, g);
  // a type this copy does not know is shown as the file has it
  const value = type ? typeLabel(type, t) : id || (exporting ? "–" : t("connector.choose"));
  text(
    x,
    top + ROW_H - 5,
    ellipsize(value, FONT, W - x - (toggle ? TOGGLE_W : 5), !!type),
    {
      "font-size": FONT,
      ...(type ? { "font-weight": 600 } : {}),
      fill: type ? palette().text : palette().textDim,
    },
    g,
  );
  const hit = el(
    "rect",
    {
      x: 0,
      y: top,
      width: toggle ? W - TOGGLE_W : W,
      height: ROW_H,
      fill: "transparent",
      "data-ent": "table",
      "data-id": table.id,
      "data-row": TYPE_ROW,
      "data-col": 0,
      style: "cursor:pointer",
    },
    g,
  );
  // the whole of it, since a narrow table cuts it short
  if (!exporting) hit.setAttribute("data-tip", `${type ? `${value}. ` : ""}${t("connector.typeTip")}`);
  if (!toggle) return;

  const open = !!table.connector?.open;
  const [cx, cy] = [W - TOGGLE_W / 2, top + ROW_H / 2];
  el(
    "path",
    {
      d: open
        ? `M${cx - 4.5},${cy - 2.5}L${cx},${cy + 2.5}L${cx + 4.5},${cy - 2.5}`
        : `M${cx - 2.5},${cy - 4.5}L${cx + 2.5},${cy}L${cx - 2.5},${cy + 4.5}`,
      fill: "none",
      stroke: palette().text,
      "stroke-width": 1.6,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    g,
  );
  el(
    "rect",
    {
      x: W - TOGGLE_W,
      y: top,
      width: TOGGLE_W,
      height: ROW_H,
      fill: "transparent",
      "data-ent": "table",
      "data-id": table.id,
      "data-toggle": "face",
      "data-tip": t(open ? "connector.hide" : "connector.show"),
      style: "cursor:pointer",
    },
    g,
  );
}

/**
 * The mark of a colour that is not its net's: a corner turned over on the cell,
 * outlined so that it shows on whatever colour is under it.
 */
export function overrideMark(right: number, top: number, parent: Element): void {
  el(
    "path",
    {
      d: `M${right - 10},${top + 0.5} L${right - 0.5},${top + 0.5} L${right - 0.5},${top + 10} Z`,
      fill: palette().foundFill,
      stroke: palette().foundEdge,
      "stroke-width": 1,
      "pointer-events": "none",
    },
    parent,
  );
}

/** Conventional row indices used by the hit areas: type line, title and headers. */
export const TYPE_ROW = -3;
export const TITLE_ROW = -2;
export const HEAD_ROW = -1;

/**
 * The cell sitting under a point of the document.
 *
 * Needed because the sheet is redrawn between the two clicks of a double click:
 * the SVG elements are new objects by then and the event lands on the group
 * instead of the cell. Resolving by geometry does not care about DOM state.
 */
export function cellAt(table: Table, point: { x: number; y: number }): { row: number; col: number } | null {
  if (table.kind === "title") return null;
  const widths = tableColumnWidths(table);
  const W = tableWidth(table);
  const local = { x: point.x - table.x, y: point.y - table.y };
  if (local.x < 0 || local.x > W || local.y < 0) return null;
  if (isPictureOnly(table)) return table.title && local.y < ROW_H ? { row: TITLE_ROW, col: 0 } : null;

  let col = 0;
  let acc = 0;
  for (let c = 0; c < widths.length; c++) {
    acc += widths[c] ?? 0;
    if (local.x <= acc) {
      col = c;
      break;
    }
    col = c;
  }

  const at = bands(table, W);
  if (table.title && local.y < ROW_H) return { row: TITLE_ROW, col };
  if (at.type !== null && local.y < at.face) {
    // the arrow at its end is a button and not something to edit
    return hasFace(table) && local.x > W - TOGGLE_W ? null : { row: TYPE_ROW, col: 0 };
  }
  if (local.y < at.head) return null;
  if (local.y < at.rows) return { row: HEAD_ROW, col };
  const row = Math.floor((local.y - at.rows) / ROW_H);
  return row >= 0 && row < table.rows.length ? { row, col } : null;
}

/** What is said of a row that is not on the net it should be. */
export const needText = (need: PinNeed, t: Translate): string =>
  need.mate === undefined
    ? t("module.needs", { net: need.net })
    : need.absent
      ? t("mate.needsPin", { name: need.mate })
      : need.net
        ? t("mate.needs", { name: need.mate, net: need.net })
        : t("mate.needsNone", { name: need.mate });

/**
 * Box of a cell in document coordinates, used to place the in-place editor
 * exactly over it.
 */
export function cellRect(
  table: Table,
  row: number,
  col: number,
): { x: number; y: number; w: number; h: number } | null {
  if (table.kind === "title") return null;
  const widths = tableColumnWidths(table);
  const width = widths[col];
  if (width === undefined) return null;

  const W = tableWidth(table);
  let x = 0;
  for (let c = 0; c < col; c++) x += widths[c] ?? MIN_COL;

  if (row === TITLE_ROW) return { x: table.x, y: table.y, w: W, h: ROW_H };

  // shown as its connector it has no cells to put an editor over
  if (isPictureOnly(table)) return null;
  const at = bands(table, W);
  if (row === TYPE_ROW) return { x: table.x, y: table.y + (at.type ?? 0), w: W, h: ROW_H };
  if (row === HEAD_ROW) return { x: table.x + x, y: table.y + at.head, w: width, h: ROW_H };

  return { x: table.x + x, y: table.y + at.rows + row * ROW_H, w: width, h: ROW_H };
}

export function drawTitleBlock(meta: DocMeta, t: Translate, g: Element): void {
  const { X1, X2, W, H } = titleBlockLayout(meta, t);
  el(
    "rect",
    {
      x: 0,
      y: 0,
      width: W,
      height: H,
      fill: palette().bundleInner,
      stroke: palette().tableBorder,
      "stroke-width": 1.3,
    },
    g,
  );

  // left column: title and description
  el(
    "line",
    { x1: 0, y1: ROW_H * 2, x2: X1, y2: ROW_H * 2, stroke: palette().tableBorder, "stroke-width": 0.8 },
    g,
  );
  el("line", { x1: X1, y1: 0, x2: X1, y2: H, stroke: palette().tableBorder, "stroke-width": 1 }, g);
  text(5, 9, t("meta.title"), { "font-size": 7.5, fill: palette().textDim }, g);
  text(
    8,
    ROW_H * 2 - 7,
    ellipsize(meta.title || "-", 13, X1 - 14, true),
    {
      "font-size": 13,
      "font-weight": 700,
      fill: palette().text,
    },
    g,
  );
  text(5, ROW_H * 2 + 9, t("meta.description"), { "font-size": 7.5, fill: palette().textDim }, g);
  text(
    8,
    ROW_H * 4 - 8,
    ellipsize(meta.description, 10.5, X1 - 14),
    { "font-size": 10.5, fill: palette().text },
    g,
  );

  // middle column: part number, revision, author and date
  const cell = H / 3;
  el("line", { x1: X1, y1: cell, x2: X2, y2: cell, stroke: palette().tableBorder, "stroke-width": 0.8 }, g);
  el(
    "line",
    { x1: X1, y1: cell * 2, x2: X2, y2: cell * 2, stroke: palette().tableBorder, "stroke-width": 0.8 },
    g,
  );
  el("line", { x1: X2, y1: 0, x2: X2, y2: H, stroke: palette().tableBorder, "stroke-width": 1 }, g);
  text(X1 + 4, 8, t("meta.partNumber"), { "font-size": 7.5, fill: palette().textDim }, g);
  text(
    X1 + 7,
    cell - 4,
    meta.partNumber || "-",
    { "font-size": 11, "font-weight": 600, fill: palette().text },
    g,
  );
  text(X1 + 4, cell + 8, t("meta.revision"), { "font-size": 7.5, fill: palette().textDim }, g);
  text(X1 + 7, cell * 2 - 4, meta.revision, { "font-size": 11, "font-weight": 600, fill: palette().text }, g);
  text(X1 + 4, cell * 2 + 8, t("meta.drawnByDate"), { "font-size": 7.5, fill: palette().textDim }, g);
  text(X1 + 7, cell * 3 - 5, `${meta.drawnBy}  ${meta.date}`, { "font-size": 10, fill: palette().text }, g);

  // right column: company
  text(
    (X2 + W) / 2,
    H / 2 + 5,
    meta.company,
    {
      "font-size": 13,
      "font-weight": 800,
      "text-anchor": "middle",
      fill: palette().company,
    },
    g,
  );
}
