/**
 * The table view: every connector with its pin-out, one under the other.
 *
 * It is a third reading of the harness, next to the sheet and the schematic,
 * and keeps nothing of its own: it shows the cavity tables of the drawing, and
 * a cell is edited by the same code as on the sheet. That is what keeps the two
 * the same. A connector made here is on the sheet too, waiting to be placed.
 */
import type { AppContext } from "@/app/context";
import { pinStates } from "@/core/connectorpins";
import { connectorType } from "@/core/connectortypes";
import { colorsOf } from "@/core/colors";
import { findTable } from "@/core/doc";
import {
  cavityTables,
  cell,
  isAutoLinkEnabled,
  isCavityTable,
  isOrphanTable,
  tableColumns,
  type TableColumns,
} from "@/core/cavity";
import { findNet, rowNet } from "@/core/nets";
import type { Table } from "@/core/types";
import { drawFace, faceHeight, typeLabel } from "@/render/connectorface";
import { tableDiagnostics } from "@/render/tableDiagnostics";
import {
  beyondText,
  foundRows,
  HEAD_ROW,
  needText,
  suggestedText,
  TITLE_ROW,
  TYPE_ROW,
} from "@/render/tables";
import type { TableMarks } from "@/render/tables";
import { trackingTexts } from "@/render/trackingnote";
import { setCellView } from "./cellview";
import { swatch } from "./colorpicker";
import { assignConnectorType } from "./connectortype";
import { tableViewItems } from "./menus/table";
import { isDialogOpen } from "./dialogs";
import { holdCell } from "./heldtext";
import type { HeldCell } from "./heldtext";
import { closeInlineEditor, isInlineEditing, repositionInlineEditor } from "./inline-edit";
import { addConnector } from "./insert";
import { isMenuOpen, openMenu } from "./menu";
import { attachPinDrag, tablePin } from "./pindrag";
import { clearCell, editOnSheet } from "./sheet-edit";
import { showsTables } from "./viewmode";
import { suggestionCount } from "@/core/wiresuggest";
import type { RowSuggestions } from "@/core/wiresuggest";
import { pickSuggestion, suggestionAt } from "./wiresuggest";

/** The cell the keyboard acts on. */
interface Cursor {
  table: string;
  row: number;
  col: number;
}

/** Width the picture of a connector is worked out for, in the units it is drawn in. */
const FACE_W = 300;
const FONT_PX = 13;
const MIN_FONT_PX = 9;
const MAX_FONT_PX = 22;

/**
 * How wide each kind of column is, against the others. The same in every table,
 * so that one under another they line up as the rows of one sheet do.
 */
const widthOf = (col: number, cols: TableColumns): number => {
  if (col === cols.cavity) return 6;
  if (col === cols.net) return 18;
  if (col === cols.color) return 8;
  if (col === cols.section) return 7;
  if (col === cols.length) return 8;
  if (col === cols.dest) return 26;
  if (col === cols.destPin) return 8;
  return 10;
};

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const at = (node: HTMLElement, table: string, row: number, col = 0): void => {
  node.dataset["ent"] = "table";
  node.dataset["id"] = table;
  node.dataset["row"] = String(row);
  node.dataset["col"] = String(col);
};

const columnsOf = (table: Table): number =>
  Math.max(table.head?.length ?? 0, ...table.rows.map((row) => row.length), 1);

export interface TableView {
  requestRedraw(): void;
  goTo(tableId: string, row: number, col: number): void;
  zoomBy(factor: number): void;
  zoomReset(): void;
}

let current: TableView | null = null;
/** The table view of the application, once it has started. */
export const tableView = (): TableView | null => current;

export function attachTableView(app: AppContext, host: HTMLElement): TableView {
  const { t } = app;
  let cursor: Cursor | null = null;
  /** the cell under the cursor, by its row and not by a number that somebody else may make another row's */
  let underCursor: HeldCell | null = null;
  let frame = 0;
  let offers: ReadonlyMap<string, RowSuggestions> = new Map();
  let pictures = false;
  let fontPx = FONT_PX;
  host.tabIndex = 0;

  const shownTables = (): Table[] => app.doc.tables.filter(isCavityTable);
  const cellAt = (id: string, row: number, col: number): HTMLElement | null =>
    host.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"][data-row="${row}"][data-col="${col}"]`);

  /* ---------------- drawing ---------------- */

  const draw = (): void => {
    frame = 0;
    if (!showsTables()) return;
    const { doc } = app;
    const tables = shownTables();
    pictures = tables.some((table) => !!connectorType(table.connector?.type));
    host.setAttribute("aria-label", t("view.mode.tables"));
    host.style.fontSize = `${fontPx}px`;

    const { wireErrors, offers: found, marksFor } = tableDiagnostics(doc);
    offers = found;

    const nav = make("nav", "tv__nav");
    nav.setAttribute("aria-label", t("tables.connectors"));
    nav.append(make("div", "tv__navtitle", t("tables.connectors")));
    const list = make("div", "tv__list");
    tables.forEach((table, i) => {
      const jump = make("button", "tv__jump");
      jump.type = "button";
      jump.append(make("b", "", String(i + 1)), make("span", "", nameOf(table)));
      jump.addEventListener("click", () => {
        cellAt(table.id, TITLE_ROW, 0)?.scrollIntoView({ block: "start" });
        setCursor({ table: table.id, row: 0, col: 0 }, false);
        host.focus({ preventScroll: true });
      });
      nav.append(jump);
      list.append(
        section(table, i + 1, wireErrors.get(table.id), {
          ...marksFor(table.id),
          lit: app.renderer.net?.rows.get(table.id),
        }),
      );
    });
    if (!tables.length) list.append(make("p", "tv__empty", t("tables.empty")));
    const add = make("button", "tv__add", t("tables.add", { n: tables.length + 1 }));
    add.type = "button";
    add.addEventListener("click", () => create());
    list.append(add);

    const top = host.scrollTop;
    host.replaceChildren(nav, list);
    host.scrollTop = top;
    markCursor();
    repositionInlineEditor();
  };

  const nameOf = (table: Table): string => (table.title ?? "").trim() || t("validate.nodeUnnamed");

  const section = (
    table: Table,
    number: number,
    errorRows: ReadonlySet<number> | undefined,
    marks: TableMarks,
  ): HTMLElement => {
    const found = app.renderer.found;
    const keys = found?.tables.get(table.id);
    const mark = (node: HTMLElement, key: string): void => {
      if (!keys?.has(key)) return;
      node.classList.add(found?.current === `${table.id}|${key}` ? "is-current" : "is-found");
    };

    const box = make("section", "tv__conn");
    box.dataset["table"] = table.id;
    box.setAttribute("aria-label", `${number}, ${nameOf(table)}`);

    const title = make("div", "tv__title");
    const name = make("div", "tv__name", nameOf(table));
    at(name, table.id, TITLE_ROW);
    mark(name, "t");
    if (isOrphanTable(app.doc, table)) {
      name.classList.add("is-orphan");
      name.dataset["tip"] = t("table.noConnector");
    }
    title.append(make("div", "tv__num", String(number)), name);

    const type = connectorType(table.connector?.type);
    const states = [...pinStates(table).values()];
    const used = states.filter((pin) => pin.wires.length).length;
    const count = suggestionCount(offers.get(table.id));
    if (count) {
      const all = make("button", "tv__takeall", t("suggest.takeAll", { n: count }));
      all.type = "button";
      all.dataset["id"] = table.id;
      all.dataset["suggest"] = "all";
      title.append(all);
    }
    title.append(make("span", "tv__used", t("tables.pinsUsed", { used, total: states.length })));
    const pick = make(
      "button",
      "tv__type",
      type ? typeLabel(type, t) : table.connector?.type || t("tables.pickType"),
    );
    pick.type = "button";
    pick.dataset["tip"] = t("menu.connectorType");
    at(pick, table.id, TYPE_ROW);
    mark(pick, "y");
    pick.addEventListener("click", () => void assignConnectorType(app, table.id));
    title.append(pick);

    const body = make("div", "tv__body");
    const scroller = make("div", "tv__scroll");
    scroller.append(grid(table, errorRows, marks, mark));
    body.append(scroller);
    // with a picture anywhere there is room for one everywhere, so that the columns stay in line
    if (type) body.append(face(table, marks, found?.tables.get(table.id)));
    else if (pictures) body.append(make("div", "tv__facebox"));
    box.append(title);
    if (!isAutoLinkEnabled(table)) {
      const { status, about } = trackingTexts();
      const off = make("p", "tv__off");
      // part of the title, so that a right click on it has the entry it names
      at(off, table.id, TITLE_ROW);
      off.append(make("b", "", `${status}.`), ` ${about}`);
      box.append(off);
    }
    box.append(body);
    return box;
  };

  const grid = (
    table: Table,
    errorRows: ReadonlySet<number> | undefined,
    marks: TableMarks,
    mark: (node: HTMLElement, key: string) => void,
  ): HTMLElement => {
    const cols = tableColumns(table);
    const count = columnsOf(table);
    const widths = Array.from({ length: count }, (_, c) => widthOf(c, cols));
    const total = widths.reduce((sum, w) => sum + w, 0);

    const el = make("table", "tv__grid");
    el.style.minWidth = `${total * 0.62}em`;
    const head = make("tr");
    for (let c = 0; c < count; c++) {
      const th = make("th", "", table.head?.[c] ?? "");
      th.scope = "col";
      th.style.width = `${(widths[c]! / total) * 100}%`;
      at(th, table.id, HEAD_ROW, c);
      mark(th, `h:${c}`);
      head.append(th);
    }
    const thead = make("thead");
    thead.append(head);
    const tbody = make("tbody");
    table.rows.forEach((row, r) => {
      const tr = make("tr");
      const need = marks.needs?.get(r);
      if (errorRows?.has(r)) tr.classList.add("is-error");
      if (need !== undefined) tr.classList.add("is-needed");
      if (marks.lit?.has(r)) tr.classList.add("is-lit");
      if (need !== undefined) tr.dataset["tip"] = needText(need, t);
      for (let c = 0; c < count; c++) {
        const td = make("td");
        at(td, table.id, r, c);
        mark(td, `r:${r}:${c}`);
        const value = row[c] ?? "";
        if (c === cols.color && colorsOf(value)) {
          const band = swatch(value);
          band.style.width = "100%";
          band.style.height = "1.15em";
          td.append(band);
          td.setAttribute("aria-label", value);
          if (marks.overrides?.has(r)) td.classList.add("is-other");
        } else {
          td.append(value);
          if (c === cols.section && marks.otherSizes?.has(r)) td.classList.add("is-other");
          const beyond = beyondText(table, r, c, cols);
          if (beyond) td.append(make("span", "tv__beyond", beyond));
          const offer = value.trim() ? "" : suggestedText(offers.get(table.id), r, c, cols, t);
          if (offer) {
            td.append(make("span", "tv__offer", offer));
            if (c === cols.dest) td.append(takeButton(table.id, r, c, offers.get(table.id)?.get(r)?.to));
          }
        }
        tr.append(td);
      }
      tbody.append(tr);
    });
    el.append(thead, tbody);
    return el;
  };

  /** The button of a suggested wire: it takes it, or opens the list when there are several. */
  const takeButton = (id: string, row: number, col: number, to: string | undefined): HTMLElement => {
    const button = make("button", "tv__take", to ? "✓" : "▾");
    button.type = "button";
    button.tabIndex = -1;
    button.dataset["id"] = id;
    button.dataset["suggest"] = "one";
    button.dataset["row"] = String(row);
    button.dataset["col"] = String(col);
    button.dataset["tip"] = to ? t("suggest.take", { to }) : t("suggest.choose");
    button.setAttribute("aria-label", button.dataset["tip"]);
    return button;
  };

  const face = (table: Table, marks: TableMarks, keys: ReadonlySet<string> | undefined): HTMLElement => {
    // the picture is always there to be seen here, whatever is open on the sheet
    const open: Table = { ...table, connector: { type: table.connector!.type, open: true } };
    const height = faceHeight(open, FACE_W);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${FACE_W} ${height}`);
    svg.setAttribute("class", "tv__face");
    drawFace(open, FACE_W, 0, t, svg, { ...marks, found: foundRows(keys) });
    const wrap = make("div", "tv__facebox");
    wrap.append(svg);
    return wrap;
  };

  const requestRedraw = (): void => {
    if (!frame && showsTables()) frame = requestAnimationFrame(draw);
  };

  /* ---------------- the current cell ---------------- */

  const markCursor = (): void => {
    for (const old of host.querySelectorAll(".is-cursor")) old.classList.remove("is-cursor");
    if (cursor) cellAt(cursor.table, cursor.row, cursor.col)?.classList.add("is-cursor");
  };

  const setCursor = (next: Cursor | null, reveal = true): void => {
    cursor = next;
    underCursor = next && holdCell(app, next.table, next.row, next.col);
    markCursor();
    if (next && reveal)
      cellAt(next.table, next.row, next.col)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  /** The cursor, if the cell it is on is still there. */
  const liveCursor = (): { at: Cursor; table: Table } | null => {
    const table = cursor ? findTable(app.doc, cursor.table) : undefined;
    if (!cursor || !table || !isCavityTable(table)) return null;
    if (cursor.row >= table.rows.length || cursor.col >= columnsOf(table)) return null;
    return { at: cursor, table };
  };

  /** One row up or down; past the end of a table is the connector next to it. */
  const moveRow = (by: 1 | -1): void => {
    const live = liveCursor();
    if (!live) return;
    const { at: from, table } = live;
    const row = from.row + by;
    if (row >= 0 && row < table.rows.length) {
      setCursor({ ...from, row });
      return;
    }
    const tables = shownTables().filter((tb) => tb.rows.length);
    const next = tables[tables.indexOf(table) + by];
    if (!next) return;
    setCursor({
      table: next.id,
      row: by > 0 ? 0 : next.rows.length - 1,
      col: Math.min(from.col, columnsOf(next) - 1),
    });
  };

  const moveCol = (by: 1 | -1, wrap: boolean): void => {
    const live = liveCursor();
    if (!live) return;
    const { at: from, table } = live;
    const col = from.col + by;
    if (col >= 0 && col < columnsOf(table)) {
      setCursor({ ...from, col });
      return;
    }
    if (!wrap) return;
    const before = cursor;
    moveRow(by);
    const moved = liveCursor();
    if (moved && cursor !== before) setCursor({ ...moved.at, col: by > 0 ? 0 : columnsOf(moved.table) - 1 });
  };

  const edit = (cell_: Cursor): boolean =>
    editOnSheet(app, {
      selection: { type: "table", id: cell_.table },
      row: cell_.row,
      col: cell_.col,
    });

  /** Starts editing with a key that was typed: it goes in the field, or in the search of the list. */
  const editWith = (cell_: Cursor, key: string): void => {
    if (!edit(cell_)) return;
    const input = isInlineEditing()
      ? document.querySelector<HTMLInputElement>(".inline-edit")
      : isMenuOpen()
        ? document.querySelector<HTMLInputElement>(".menu__search input")
        : null;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.value = key;
    input.setSelectionRange(key.length, key.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const create = (): void => {
    const id = addConnector(app);
    if (!id) return;
    draw();
    // its name is the first thing to say about it
    edit({ table: id, row: TITLE_ROW, col: 0 });
  };

  /* ---------------- pointer ---------------- */

  const cellFrom = (target: EventTarget | null): Cursor | null => {
    const node = target instanceof Element ? target.closest<HTMLElement>("[data-row]") : null;
    if (!node || !host.contains(node)) return null;
    return { table: node.dataset["id"]!, row: Number(node.dataset["row"]), col: Number(node.dataset["col"]) };
  };

  /** The first row of the pin that was hit in a picture. */
  const pinFrom = (target: EventTarget | null): Cursor | null => {
    const node = target instanceof Element ? target.closest<SVGElement>("[data-pin]") : null;
    const table = node && findTable(app.doc, node.dataset["id"] ?? "");
    if (!table) return null;
    const { cavity } = tableColumns(table);
    const row = table.rows.findIndex((r) => cell(r, cavity) === node.dataset["pin"]);
    return row < 0 ? null : { table: table.id, row, col: cavity ?? 0 };
  };

  host.addEventListener("click", (ev) => {
    const offer = suggestionAt(ev.target);
    if (offer) {
      host.focus({ preventScroll: true });
      pickSuggestion(app, offer);
      return;
    }
    const pin = pinFrom(ev.target);
    const hit = pin ?? cellFrom(ev.target);
    if (!hit || hit.row === TYPE_ROW) return;
    host.focus({ preventScroll: true });
    setCursor(hit, !!pin);
    // as on the sheet: the name of a net, or a pin on one, lights the net
    const table = findTable(app.doc, hit.table);
    const cols = table && tableColumns(table);
    const net =
      table && hit.row >= 0 && (pin || hit.col === cols?.net) ? rowNet(table.rows[hit.row], cols?.net) : "";
    const known = net && findNet(app.doc, net) ? net : null;
    if (known !== app.focusedNet) app.focusNet(known);
  });
  host.addEventListener("dblclick", (ev) => {
    if (suggestionAt(ev.target)) return;
    const hit = cellFrom(ev.target);
    if (hit && hit.row !== TYPE_ROW) edit(hit);
  });
  host.addEventListener("contextmenu", (ev) => {
    const pin = pinFrom(ev.target);
    const hit = pin ?? cellFrom(ev.target);
    if (!hit) return;
    ev.preventDefault();
    if (hit.row !== TYPE_ROW) setCursor(hit, false);
    openMenu(ev.clientX, ev.clientY, tableViewItems(app, hit.table, pin ? { row: pin.row } : hit));
  });
  attachPinDrag(app, host, {
    spotOf: (el) => tablePin(app, el),
    scrolls: true,
    onMoved: (id, pin) => {
      const table = findTable(app.doc, id);
      const cavity = table && tableColumns(table).cavity;
      const row = table?.rows.findIndex((r) => cell(r, cavity) === pin) ?? -1;
      if (row >= 0)
        setCursor({ table: id, row, col: cursor?.table === id ? cursor.col : (cavity ?? 0) }, false);
    },
  });
  host.addEventListener("scroll", () => repositionInlineEditor(), { passive: true });

  /* ---------------- keyboard ---------------- */

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!showsTables() || isDialogOpen() || isMenuOpen() || ev.isComposing) return;
    const target = ev.target;
    // a button or a field that has the keyboard keeps it
    if (target instanceof Element && target !== document.body && target !== host) return;
    const mine = (): void => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    if (ev.ctrlKey || ev.metaKey || ev.altKey) {
      // what was copied on the sheet would be put down on a sheet that is not there to be seen
      if (ev.key.toLowerCase() === "v") mine();
      return;
    }
    const live = liveCursor();
    if (!live) return;
    // on a title or a heading there is only something to edit, and the way out of it
    const inRows = live.at.row >= 0;
    switch (ev.key) {
      case "ArrowDown":
      case "ArrowUp":
        mine();
        moveRow(ev.key === "ArrowDown" ? 1 : -1);
        return;
      case "ArrowRight":
      case "ArrowLeft":
        mine();
        moveCol(ev.key === "ArrowRight" ? 1 : -1, false);
        return;
      case "Tab":
        mine();
        moveCol(ev.shiftKey ? -1 : 1, true);
        return;
      case "Home":
      case "End":
        mine();
        setCursor({ ...live.at, col: ev.key === "Home" ? 0 : columnsOf(live.table) - 1 });
        return;
      case "Enter":
      case "F2":
        mine();
        edit(live.at);
        return;
      case "Delete":
      case "Backspace":
        mine();
        if (inRows) clearCell(app, live.at.table, live.at.row, live.at.col);
        return;
      case "Escape":
        if (app.focusedNet) return;
        mine();
        setCursor(null);
        host.blur();
        return;
      default:
        if (ev.key.length !== 1 || ev.key === " ") return;
        mine();
        if (inRows) editWith(live.at, ev.key);
    }
  };
  // before the shortcuts of the application: here a letter is something being written
  window.addEventListener("keydown", onKeyDown, true);

  /* ---------------- */

  app.store.on("doc", ({ reason }) => {
    if (!app.store.shared) return;
    if (reason !== "outside") {
      if (cursor) underCursor = holdCell(app, cursor.table, cursor.row, cursor.col);
      return;
    }
    const row = underCursor?.row();
    cursor = cursor && typeof row === "number" ? { ...cursor, row } : null;
    // at once: a press meanwhile would be on a row that is another one by now
    cancelAnimationFrame(frame);
    draw();
  });

  setCellView({
    shown: showsTables,
    rectOf: (id, row, col) => cellAt(id, row, col)?.getBoundingClientRect() ?? null,
    goTo: (table, row, col) => setCursor({ table, row, col }),
  });

  const zoomTo = (px: number): void => {
    closeInlineEditor();
    fontPx = Math.max(MIN_FONT_PX, Math.min(MAX_FONT_PX, px));
    requestRedraw();
  };
  current = {
    requestRedraw,
    goTo: (table, row, col) => {
      if (frame) {
        cancelAnimationFrame(frame);
        draw();
      }
      setCursor({ table, row, col });
    },
    zoomBy: (factor) => zoomTo(fontPx * factor),
    zoomReset: () => zoomTo(FONT_PX),
  };
  return current;
}

/** Whether the table view has this table: a pin-out, and not a list or a note. */
export const inTableView = (app: AppContext, id: string): boolean =>
  cavityTables(app.doc).some((ct) => ct.table.id === id);
