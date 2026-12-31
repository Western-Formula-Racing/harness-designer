import type { AppContext } from "@/app/context";
import { isCollapsed } from "@/core/collapse";
import type { AutoLinkResult } from "@/core/autolink";
import { isCatalog, isDerivedColumn } from "@/core/catalog";
import { writeCell, writeHeading } from "@/core/celledit";
import type { CellWrite } from "@/core/celledit";
import {
  findInline,
  findNode,
  findSegment,
  findTable,
  nodeForTable,
  segmentEnds,
  titleProblem,
} from "@/core/doc";
import {
  cell,
  isCavityTable,
  isFreeRow,
  ownerName,
  resolveDest,
  tableColumns,
  isBlankCell,
} from "@/core/cavity";
import { fixedType } from "@/core/fixedpins";
import { lerpPoint } from "@/core/geometry";
import type { HarnessDoc, HNode, Point, Rect, Selection, Table } from "@/core/types";
import { typeLabel } from "@/render/connectorface";
import { HEAD_ROW, ROW_H, TITLE_ROW, TYPE_ROW, cellAt, cellRect, titleBlockLayout } from "@/render/tables";
import { textWidth } from "@/render/svg";
import { columnUnit, parseSize, sameSize, sizeChoices, wireUnitOf } from "@/core/wiresize";
import { netKey, netsAt, netsByName, rowNet } from "@/core/nets";
import { assignTermination } from "./catalog";
import { assignCable, openCableMenu } from "./cables";
import { assignConnectorType } from "./connectortype";
import { openModule } from "./moduleWindow";
import { assignNetTo, assignNewNet } from "./nets";
import { cellView } from "./cellview";
import { closeColorPicker, openColorPicker } from "./colorpicker";
import { holdCell, holdRows, holdText, readCell, rowOf, writeHeld } from "./heldtext";
import type { HeldCell, HeldText } from "./heldtext";
import { closeInlineEditor, isInlineEditing, openInlineEditor } from "./inline-edit";
import type { NextField } from "./inline-edit";
import { connectorOfRow, openWirePinMenu, openWireToMenu, unwireRow } from "./wireto";
import { openMenu } from "./menu";
import { renameFromInput } from "./rename";
import type { EditOptions } from "@/core/store";
import type { MenuItem, MenuSearch } from "./menu";

/**
 * Editing straight on the sheet.
 *
 * This module is what took the properties panel's place: it turns a double
 * click on a drawing element into the right editor, and takes care of what the
 * panel used to do implicitly, namely recording the change as a single undo
 * step and saying what mutual linking did when a table row changes.
 */

/** Target of an in-place edit. */
export interface EditTarget {
  selection: Selection;
  /** table row: an index, or TITLE_ROW / TYPE_ROW / HEAD_ROW */
  row?: number;
  col?: number;
  /** a pin in the picture of a connector, by its label */
  pin?: string;
  /** a control was hit: the arrow that opens that picture, the one that shows the connector alone, or the one that folds the table */
  toggle?: "face" | "view" | "table";
  /** the document point that was hit, used to work out the cell when the DOM is not enough */
  world?: Point;
}

/** Works out the target from the SVG element under the pointer. */
export function editTargetFrom(element: Element | null): EditTarget | null {
  const owner = element?.closest<SVGElement>("[data-ent]");
  if (!owner) return null;
  const type = owner.dataset["ent"];
  const id = owner.dataset["id"];
  if (
    !id ||
    (type !== "node" && type !== "segment" && type !== "inline" && type !== "table" && type !== "module")
  )
    return null;

  const target: EditTarget = { selection: { type, id } };
  const row = owner.dataset["row"];
  const col = owner.dataset["col"];
  if (row !== undefined) target.row = Number.parseInt(row, 10);
  if (col !== undefined) target.col = Number.parseInt(col, 10);
  if (owner.dataset["pin"] !== undefined) target.pin = owner.dataset["pin"];
  const toggle = owner.dataset["toggle"];
  if (toggle === "face" || toggle === "view" || toggle === "table") target.toggle = toggle;
  return target;
}

/** Opens the editor suited to the given element. Returns false if it cannot be edited here. */
export function editOnSheet(app: AppContext, target: EditTarget): boolean {
  const { selection } = target;
  if (app.store.shared) {
    // a text that was refused is not left behind for another
    closeInlineEditor();
    if (isInlineEditing()) {
      app.toast.error(app.t("edit.first"));
      return false;
    }
  }
  // among the tables it is the cell that is picked, and not a thing on the sheet that Delete would take away
  if (cellView() && selection.type === "table") return editTable(app, selection.id, target.row, target.col);
  app.store.select(selection);

  switch (selection.type) {
    case "table": {
      const table = findTable(app.store.doc, selection.id);
      if (!table) return false;

      // folded, it has no cells to edit: it is opened first
      if (isCollapsed(table)) return false;

      // the title block has no cells: the field is chosen from where the click landed
      if (table.kind === "title") {
        return editTitleBlock(app, table, target.world ? titleFieldAt(app, table, target.world) : 0);
      }

      let { row, col } = target;
      // if the event does not carry the cell, work it out from the position
      if ((row === undefined || col === undefined) && target.world) {
        const hit = cellAt(table, target.world);
        if (hit) {
          row = hit.row;
          col = hit.col;
        }
      }
      // with no cell identified nothing opens: the double click may have landed
      // outside the table that is still selected
      if (row === undefined || col === undefined) return false;
      return editTable(app, selection.id, row, col);
    }
    case "inline":
      return editInline(app, selection.id);
    case "segment":
      return editSegment(app, selection.id);
    case "node":
      return editNode(app, selection.id);
    case "module":
      return openModule(app, selection.id);
    default:
      return false;
  }
}

/* ---------------- tables ---------------- */

/** Edits a cell from an entry of a menu: the one the menu was opened on, wherever it is once the entry is picked. */
export function editCellItem(app: AppContext, id: string, row: number, col: number): () => void {
  const held = holdCell(app, id, row, col);
  return () => {
    const at = rowOf(app, held);
    if (at !== null) editOnSheet(app, { selection: { type: "table", id }, row: at, col });
  };
}

function editTable(app: AppContext, id: string, row?: number, col?: number): boolean {
  const table = findTable(app.store.doc, id);
  if (!table) return false;
  if (table.kind === "title") return editTitleBlock(app, table, col ?? 0);
  if (row === undefined || col === undefined) return false;

  if (row === TYPE_ROW) {
    void assignConnectorType(app, id);
    return true;
  }

  const cells = cellView();
  cells?.goTo(id, row, col);
  if (cells && row === TITLE_ROW) return editConnectorName(app, table);
  // a table that is folded on the sheet, or shows its picture alone, has no such cell there
  const rect = cellRect(table, row, col) ?? (cells?.rectOf(id, row, col) ? NOWHERE : null);
  if (!rect) return false;

  // quantity and where-used are worked out from the cavity tables, never typed
  if (row >= 0 && isCatalog(table) && isDerivedColumn(table.kind, col)) return false;

  // a cavity's termination is picked from the termination table, not typed
  if (row >= 0 && isCavityTable(table) && col === tableColumns(table).termination) {
    void assignTermination(app, id, row);
    return true;
  }

  // the colour column is picked from the palette, not typed
  const colorCol = tableColumns(table).color;
  if (row >= 0 && col === colorCol) {
    openColorPickerOnSheet(app, table, row, col);
    return true;
  }

  // the section is picked from the sizes there are, with a way out for the
  // odd one that is not on the list
  const columns = tableColumns(table);
  if (row >= 0 && col === columns.section) {
    openSizeMenu(app, table, row, col, rect);
    return true;
  }
  // the net is picked from the drawing's own list; with no list, what is written
  // in a column called that is text like any other
  const ownNet = !app.doc.nets && !isBlankCell(readCell(table, row, col));
  if (row >= 0 && col === columns.net && isCavityTable(table) && !ownNet) {
    openNetMenu(app, table, row, col, rect);
    return true;
  }
  // the cable belongs to the wire, so a cavity with none has nothing to put in one
  const ownCable = !app.doc.cables && !isBlankCell(readCell(table, row, col));
  if (row >= 0 && col === columns.cable && isCavityTable(table) && !ownCable) {
    const ends = wireOfRow(app, table, row);
    if (!ends) {
      app.toast.show(app.t("toast.cableNoWire"));
      return true;
    }
    const below = underCell(app, id, row, col, rect);
    openCableMenu(app, below, ends, readCell(table, row, col));
    return true;
  }

  // where the wire goes is picked: the connector, and then its pin
  if (row >= 0 && isCavityTable(table) && (col === columns.dest || col === columns.destPin)) {
    const held = holdCell(app, id, row, col);
    const type = (): void => typeInstead(app, held, rect);
    const at = { tableId: id, row, at: underCell(app, id, row, col, rect), type };
    const to = col === columns.destPin ? connectorOfRow(app.doc, id, row) : "";
    if ((to && openWirePinMenu(app, at, to)) || openWireToMenu(app, at)) return true;
  }

  return editCellText(app, table, row, col, rect);
}

const NOWHERE: Rect = { x: 0, y: 0, w: 0, h: 0 };

/** The point on screen a list opened from a cell hangs from. */
function underCell(app: AppContext, id: string, row: number, col: number, rect: Rect): Point {
  const box = cellView()?.rectOf(id, row, col);
  return box ? { x: box.left, y: box.bottom } : app.renderer.worldToScreen({ x: rect.x, y: rect.y + rect.h });
}

/**
 * The name of a connector, from the title of its table. On the sheet the
 * connector is there to be renamed; among the tables the title is all there is
 * of it, so writing in it renames the connector, and every cell that names it.
 */
function editConnectorName(app: AppContext, table: Table): boolean {
  const { id } = table;
  const node = nodeForTable(app.store.doc, table);
  const held = node ? holdName(app, node) : holdCell(app, id, TITLE_ROW, 0);
  openInlineEditor({
    rect: NOWHERE,
    place: () => cellView()?.rectOf(id, TITLE_ROW, 0) ?? null,
    value: held.was,
    onCommit: (value, next) => {
      const write = (): boolean => {
        if (!node) return commitTitle(app, id, value);
        // the title is all there is of the connector here, so it is not left without one
        return !value.trim() || commitName(app, node.id, value);
      };
      if (!writeHeld(app, held, value, write, true)) return false;
      if (next !== "none") cellView()?.goTo(id, 0, 0);
    },
  });
  return true;
}

const holdName = (app: AppContext, node: HNode): HeldText =>
  holdText(() => findNode(app.store.doc, node.id)?.name);

function commitName(app: AppContext, id: string, name: string): boolean {
  renameFromInput(app, id, name);
  return !app.store.refused;
}

/** Empties a cell, the way its own list would: a net or a wire goes from everywhere it is written. */
export function clearCell(app: AppContext, id: string, row: number, col: number): void {
  const table = findTable(app.store.doc, id);
  if (!table || !isCavityTable(table) || isBlankCell(readCell(table, row, col))) return;
  const cols = tableColumns(table);
  // the pins are the connector's
  if (col === cols.cavity) {
    if (fixedType(table)) tellFixed(app, table, "pins");
    return;
  }
  if (col === cols.dest || col === cols.destPin) unwireRow(app, { tableId: id, row });
  else if (col === cols.net && app.doc.nets) assignNetTo(app, id, row, "");
  else if (col === cols.cable && app.doc.cables) {
    const ends = wireOfRow(app, table, row);
    if (ends) assignCable(app, ends, "");
    else commitCell(app, id, row, col, "");
  } else commitCell(app, id, row, col, "");
}

function editCellText(app: AppContext, table: Table, row: number, col: number, rect: Rect): boolean {
  const id = table.id;
  const cells = cellView();
  const held = holdCell(app, id, row, col);
  /** what a box of the cell is where it is now */
  const at = <T>(box: (row: number) => T | null): T | null => {
    const now = held.row();
    return typeof now === "number" ? box(now) : null;
  };
  openInlineEditor({
    rect,
    follow: () =>
      at((now) => {
        const fresh = findTable(app.doc, id);
        return fresh ? cellRect(fresh, now, col) : null;
      }),
    ...(cells ? { place: () => at((now) => cells.rectOf(id, now, col)) } : {}),
    value: held.was,
    fontSize: row === TITLE_ROW ? 12 : 11,
    align: row === TITLE_ROW ? "center" : "left",
    onCommit: (value, next) => {
      if (!commitHeld(app, held, value, true)) return false;
      return () => {
        const step = at((now) => nextCell(app.store.doc, id, now, col, next));
        if (!step) return;
        // on the sheet the next cell opens by itself; among the tables the keyboard goes on from it
        if (cells) cells.goTo(id, step.row, step.col);
        else editTable(app, id, step.row, step.col);
      };
    },
  });
  return true;
}

/** Opens the cell a list was opened from to be typed in, where it is by now. */
function typeInstead(app: AppContext, held: HeldCell, rect: Rect): void {
  const row = rowOf(app, held);
  const table = findTable(app.store.doc, held.tableId);
  if (row === null || !table) return;
  const box = app.store.shared ? (cellRect(table, row, held.col) ?? rect) : rect;
  editCellText(app, table, row, held.col, box);
}

/** Writes a cell that was opened a while ago, in a field (`typed`) or by picking. False when it was not written. */
const commitHeld = (app: AppContext, held: HeldCell, value: string, typed: boolean): boolean =>
  writeHeld(
    app,
    held,
    value,
    () => {
      const row = held.row();
      return typeof row === "number" && commitCell(app, held.tableId, row, held.col, value);
    },
    typed,
  );

/** The row, the heading or the title is the one that was meant: whoever kept it has found it again. */
const ANCHORED: EditOptions = { anchored: true };

/** Writes a cell of the drawing as it is now. False when a shared project refused it. */
function commitCell(app: AppContext, id: string, row: number, col: number, value: string): boolean {
  if (row === TITLE_ROW) return commitTitle(app, id, value);
  if (row === HEAD_ROW) {
    let heading: CellWrite = {};
    app.store.edit(
      (doc) => {
        heading = writeHeading(doc, id, col, value);
      },
      "cell",
      ANCHORED,
    );
    if (app.store.refused) return false;
    const table = findTable(app.store.doc, id);
    if (heading.refused && table) tellFixed(app, table, "columns");
    if (heading.unmeasured) app.toast.show(app.t("toast.lengthsCleared"));
    return true;
  }

  let written: CellWrite = {};
  const changed = app.store.edit(
    (doc) => {
      written = writeCell(doc, id, row, col, value);
    },
    "cell",
    ANCHORED,
  );
  if (app.store.refused) return false;
  if (written.refused === "pins") {
    const table = findTable(app.store.doc, id);
    if (table) tellFixed(app, table, "pins");
    return true;
  }
  if (written.refused) {
    const key = written.refused === "taken" ? "catalog.nameTaken" : "catalog.nameRequired";
    app.toast.error(app.t(key, { name: value.trim() }));
    return true;
  }
  if (!changed) return true;
  if (written.unmeasured) {
    const table = findTable(app.store.doc, id);
    const out = !table?.rows[row] || isFreeRow(table.rows[row], tableColumns(table));
    app.toast.show(app.t(out ? "toast.lengthWireOut" : "toast.lengthDropped"));
  }
  if (written.link) tellLinked(app, written.link);
  warnIfNetsJoined(app, id, row);
  return true;
}

/** Says why the pins of a connector, or the columns that hold them, were left as they are: its type fixes them. */
export function tellFixed(app: AppContext, table: Table, what: "pins" | "columns"): void {
  const type = fixedType(table);
  if (!type) return;
  const key = what === "pins" ? "toast.pinsFixed" : "toast.pinColumnsFixed";
  app.toast.error(app.t(key, { type: typeLabel(type, app.t) }));
}

/** Two tables never share a name, and a connector's table keeps the connector's. */
function commitTitle(app: AppContext, id: string, value: string): boolean {
  const table = findTable(app.store.doc, id);
  if (!table || value === (table.title ?? "")) return true;
  const refused = titleProblem(app.store.doc, table, value);
  if (refused) {
    const name = nodeForTable(app.store.doc, table)?.name ?? "";
    app.toast.error(app.t(refused === "taken" ? "toast.titleTaken" : "toast.titleUnlinked", { name }));
    return true;
  }
  app.store.edit(
    (doc) => {
      const target = findTable(doc, id);
      if (target) target.title = value;
    },
    "cell",
    ANCHORED,
  );
  return !app.store.refused;
}

/** The two ends of the wire a row holds, as the tables write them, or null when it holds none. */
function wireOfRow(app: AppContext, table: Table, row: number): [string, string] | null {
  const cells = table.rows[row];
  const cols = tableColumns(table);
  if (!cells || isFreeRow(cells, cols)) return null;
  const cavity = cell(cells, cols.cavity);
  const dest = resolveDest(cells, cols);
  const to = dest ? `${dest.connector}.${dest.cavity}` : cell(cells, cols.dest);
  return cavity ? [`${ownerName(app.store.doc, table)}.${cavity}`, to] : null;
}

/** A wire just written may join two nets: said at once, and not only when the drawing is checked. */
function warnIfNetsJoined(app: AppContext, tableId: string, row: number): void {
  const table = findTable(app.store.doc, tableId);
  const cells = table?.rows[row];
  if (!table || !cells) return;
  const cols = tableColumns(table);
  if (!rowNet(cells, cols.net) || cols.cavity === undefined) return;
  const names = netsAt(
    app.store.doc,
    `${ownerName(app.store.doc, table)}.${(cells[cols.cavity] ?? "").trim()}`,
  );
  if (names.length > 1) app.toast.error(app.t("toast.netsJoined", { list: names.join(" + ") }));
}

/** Says what mutual linking did at the other end of the wire. */
function tellLinked(app: AppContext, link: AutoLinkResult): void {
  const { t } = app;
  const target = link.to ?? "";
  if (link.status === "linked") app.toast.show(t("toast.autoLinked", { target }));
  else if (link.status === "updated") {
    const fields = (link.updatedFields ?? []).map((f) => t(`table.head.${f}`));
    app.toast.show(t("toast.autoLinkUpdated", { target, fields: fields.join(", ") }));
  } else if (link.status === "conflict") {
    app.toast.error(t("toast.autoLinkConflict", { target, other: link.conflictWith ?? "" }));
  } else if (link.status === "no-target-pin") {
    app.toast.error(t("toast.autoLinkNoPin", { target }));
  }
}

/** The next cell for the key pressed, which is what makes a pin-out fillable. */
function nextCell(
  doc: HarnessDoc,
  id: string,
  row: number,
  col: number,
  step: NextField,
): { row: number; col: number } | null {
  if (step === "none") return null;
  const table = findTable(doc, id);
  if (!table || table.kind === "title") return null;
  const columns = Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length), 1);
  const lastRow = table.rows.length - 1;

  if (step === "up") return row > 0 ? { row: row - 1, col } : null;
  if (step === "down") return row < lastRow ? { row: row + 1, col } : null;

  if (step === "forward") {
    if (col < columns - 1) return { row, col: col + 1 };
    return row < lastRow ? { row: row + 1, col: 0 } : null;
  }
  if (col > 0) return { row, col: col - 1 };
  return row > 0 ? { row: row - 1, col: columns - 1 } : null;
}

/** One entry of a list picked from under a cell. */
interface Choice {
  value: string;
  label: string;
  /** what it comes to elsewhere, shown at the right of the entry */
  note?: string;
}

/**
 * A list of values under the cell, with a way out for the one that is not on
 * it and a way to empty the cell. The one the cell already holds says so, because
 * a list with no mark on it makes you pick one to find out which you had.
 */
function openChoiceMenu(
  app: AppContext,
  table: Table,
  row: number,
  col: number,
  rect: Rect,
  options: {
    header: string;
    choices: readonly Choice[];
    other: string;
    clear: string;
    /** what picking does, when it is more than writing the cell */
    pick?: (value: string) => void;
    /** and the same for the entry that is not on the list */
    pickOther?: () => void;
    /** whether the cell already holds this choice, when spelling it differently is still the same */
    holds?: (choice: Choice, written: string) => boolean;
    /** a box to search the choices with, for a list too long to look through */
    search?: MenuSearch;
  },
): void {
  const held = holdCell(app, table.id, row, col);
  const now = held.was.trim();
  const holds = options.holds ?? ((choice: Choice, written: string): boolean => written === choice.value);
  const pick = options.pick ?? ((value: string): void => void commitHeld(app, held, value, false));
  const items: MenuItem[] = [{ header: options.header }];
  for (const choice of options.choices) {
    items.push({
      label: `${holds(choice, now) ? "● " : "○ "}${choice.label}`,
      ...(choice.note ? { shortcut: choice.note } : {}),
      ...(options.search ? { find: choice.label } : {}),
      run: () => pick(choice.value),
    });
  }
  items.push({ separator: true });
  items.push({
    label: options.other,
    run: () => {
      if (options.pickOther) {
        options.pickOther();
        return;
      }
      typeInstead(app, held, rect);
    },
  });
  items.push({
    label: options.clear,
    disabled: now === "",
    run: () => pick(""),
  });

  const below = underCell(app, table.id, row, col, rect);
  openMenu(below.x, below.y, items, options.search);
}

/**
 * The sizes of the drawing's unit, each written the way the column writes its
 * sizes: bare under a heading that names the unit, with it under a plain one.
 */
function openSizeMenu(app: AppContext, table: Table, row: number, col: number, rect: Rect): void {
  const { t } = app;
  const unit = wireUnitOf(app.store.doc);
  const heading = table.head?.[col];
  const own = columnUnit(heading, unit);
  openChoiceMenu(app, table, row, col, rect, {
    header: t("menu.sizeHeader"),
    choices: sizeChoices(unit, heading),
    other: t("menu.sizeOther"),
    clear: t("menu.sizeClear"),
    // "2.5 mm²", "0,75" and "18 AWG" are the sizes they say, however they are spelled
    holds: (choice, written) => !!parseSize(written, own) && sameSize(written, own, choice.value, own),
  });
}

/** What was last searched for among the nets, whichever pin it was for: the next pin is often on one beside it. */
const netSearch: MenuSearch = { query: "" };

/** The nets of the drawing, each with its colour, and a way to make another. */
function openNetMenu(app: AppContext, table: Table, row: number, col: number, rect: Rect): void {
  const { t } = app;
  const still = holdRows(app, table.id);
  openChoiceMenu(app, table, row, col, rect, {
    header: t("menu.netPick"),
    choices: netsByName(app.doc).map((net) => ({
      value: net.name,
      label: net.name,
      ...(net.color ? { note: net.color } : {}),
    })),
    other: t("menu.netNew"),
    clear: t("menu.netClear"),
    pick: (name) => void (still() && assignNetTo(app, table.id, row, name)),
    pickOther: () => void (still() && assignNewNet(app, table.id, row)),
    holds: (choice, written) => netKey(choice.value) === netKey(written),
    search: netSearch,
  });
}

function openColorPickerOnSheet(app: AppContext, table: Table, row: number, col: number): void {
  const held = holdCell(app, table.id, row, col);
  openColorPicker({
    value: held.was,
    onPick: (value) => {
      if (!commitHeld(app, held, value, false)) closeColorPicker();
    },
  });
}

/* ---------------- title block ---------------- */

/** The title block fields, in the order they appear in the box. */
const TITLE_FIELDS = ["title", "description", "partNumber", "revision", "drawnBy", "company"] as const;
type TitleField = (typeof TITLE_FIELDS)[number];

/**
 * The title block field under the given point: the box is split into three
 * columns, with the middle one split into three stacked cells.
 */
function titleFieldAt(app: AppContext, table: Table, point: Point): number {
  const layout = titleBlockLayout(app.store.doc.meta, app.t);
  const x = point.x - table.x;
  const y = point.y - table.y;
  if (x > layout.X2) return TITLE_FIELDS.indexOf("company");
  if (x > layout.X1) {
    const third = Math.floor((y / layout.H) * 3);
    if (third <= 0) return TITLE_FIELDS.indexOf("partNumber");
    if (third === 1) return TITLE_FIELDS.indexOf("revision");
    return TITLE_FIELDS.indexOf("drawnBy");
  }
  return y < ROW_H * 2 ? TITLE_FIELDS.indexOf("title") : TITLE_FIELDS.indexOf("description");
}

/** Where the fields of a title block are on the sheet. */
function titleRects(app: AppContext, table: Table): Record<TitleField, Rect> {
  const layout = titleBlockLayout(app.store.doc.meta, app.t);
  return {
    title: { x: table.x + 2, y: table.y + 10, w: layout.X1 - 4, h: ROW_H },
    description: { x: table.x + 2, y: table.y + ROW_H * 2 + 10, w: layout.X1 - 4, h: ROW_H },
    partNumber: { x: table.x + layout.X1 + 2, y: table.y + 8, w: layout.X2 - layout.X1 - 4, h: ROW_H },
    revision: {
      x: table.x + layout.X1 + 2,
      y: table.y + layout.H / 3 + 8,
      w: layout.X2 - layout.X1 - 4,
      h: ROW_H,
    },
    drawnBy: {
      x: table.x + layout.X1 + 2,
      y: table.y + (layout.H / 3) * 2 + 8,
      w: layout.X2 - layout.X1 - 4,
      h: ROW_H,
    },
    company: {
      x: table.x + layout.X2 + 2,
      y: table.y + layout.H / 2 - 8,
      w: layout.W - layout.X2 - 4,
      h: ROW_H,
    },
  };
}

function editTitleBlock(app: AppContext, table: Table, index: number): boolean {
  const field = TITLE_FIELDS[Math.max(0, Math.min(TITLE_FIELDS.length - 1, index))] ?? "title";
  const held = holdText(() => app.store.doc.meta[field]);

  openInlineEditor({
    rect: titleRects(app, table)[field],
    follow: () => {
      const fresh = findTable(app.store.doc, table.id);
      return fresh ? titleRects(app, fresh)[field] : null;
    },
    value: held.was,
    fontSize: field === "title" || field === "company" ? 13 : 11,
    onCommit: (value, next) => {
      const write = (): boolean => {
        app.store.edit((doc) => {
          doc.meta[field] = value;
        }, "meta");
        return !app.store.refused;
      };
      if (!writeHeld(app, held, value, write, true)) return false;
      const i = TITLE_FIELDS.indexOf(field);
      if ((next === "forward" || next === "down") && i < TITLE_FIELDS.length - 1)
        return () => void editTitleBlock(app, table, i + 1);
      if ((next === "back" || next === "up") && i > 0) return () => void editTitleBlock(app, table, i - 1);
    },
  });
  return true;
}

/* ---------------- labels, branches, nodes ---------------- */

function editInline(app: AppContext, id: string): boolean {
  const { store } = app;
  const box = (): Rect | null => {
    const inline = findInline(store.doc, id);
    const segment = inline && findSegment(store.doc, inline.seg);
    const ends = segment ? segmentEnds(store.doc, segment) : null;
    if (!inline || !ends) return null;
    const point = lerpPoint(ends[0], ends[1], inline.t);
    const width = Math.max(60, textWidth(inline.text, 11, true) + 24);
    return { x: point.x - width / 2, y: point.y - 9, w: width, h: 18 };
  };
  const rect = box();
  if (!rect) return false;

  const held = holdText(() => findInline(store.doc, id)?.text);
  const write = (value: string): void => {
    store.beginLive();
    store.live((d) => {
      const it = findInline(d, id);
      if (it) it.text = value;
    }, "live");
  };
  openInlineEditor({
    rect,
    follow: box,
    value: held.was,
    align: "center",
    // the label follows the keys, and all the typing is one undo step. Among several people it is
    // written at the end: half a word is nobody else's business, and meanwhile they write too
    ...(store.shared ? {} : { onInput: write }),
    onCommit: (value) => {
      const end = (): boolean => {
        write(value);
        store.endLive("inline");
        return !store.refused;
      };
      if (!writeHeld(app, held, value, end, true)) return false;
    },
    onCancel: () => store.cancelLive(),
  });
  return true;
}

function editSegment(app: AppContext, id: string): boolean {
  const box = (): Rect | null => {
    const segment = findSegment(app.store.doc, id);
    const ends = segment ? segmentEnds(app.store.doc, segment) : null;
    if (!ends) return null;
    const middle = lerpPoint(ends[0], ends[1], 0.5);
    return { x: middle.x - 45, y: middle.y - 22, w: 90, h: 16 };
  };
  const rect = box();
  if (!rect) return false;

  const held = holdText(() => findSegment(app.store.doc, id)?.len);
  openInlineEditor({
    rect,
    follow: box,
    value: held.was,
    align: "center",
    fontSize: 12,
    onCommit: (value) => {
      const write = (): boolean => {
        app.store.edit((d) => {
          const s = findSegment(d, id);
          if (s) s.len = value.trim();
        }, "segment");
        return !app.store.refused;
      };
      if (!writeHeld(app, held, value, write, true)) return false;
    },
  });
  return true;
}

function editNode(app: AppContext, id: string): boolean {
  const node = findNode(app.store.doc, id);
  if (!node) return false;

  const box = (it: HNode): Rect => {
    const width = Math.max(70, textWidth(it.name, 12.5, true) + 30);
    return { x: it.x - width / 2, y: it.y - 34, w: width, h: 18 };
  };
  const held = holdName(app, node);
  openInlineEditor({
    rect: box(node),
    follow: () => {
      const fresh = findNode(app.store.doc, id);
      return fresh ? box(fresh) : null;
    },
    value: held.was,
    align: "center",
    fontSize: 12.5,
    onCommit: (value) => {
      if (!writeHeld(app, held, value, () => commitName(app, id, value), true)) return false;
    },
  });
  return true;
}
