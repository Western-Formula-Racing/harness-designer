/**
 * Menus of a table, on the sheet and in the table view. The menu of a pin, which
 * is a row of a cavity table, is built in `tableItems`; the housing and
 * termination lists have their own in `catalogItems`.
 */
import { findTable, isCanSplice, isLineSplice, isSpliceNode, nodeForTable } from "@/core/doc";
import { destLabel, tableColumns, isCavityTable } from "@/core/cavity";
import { isCatalog, isDerivedColumn } from "@/core/catalog";
import { fixedType, sharesPin, wiredRowsOfPin } from "@/core/fixedpins";
import { clearRow } from "@/core/rewire";
import {
  addTableRow,
  canDeleteColumn,
  canDeleteRow,
  deleteTableColumn,
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  linkTable,
  moveTableRow,
} from "@/core/tableops";
import type { ImportRefusal, Imported } from "@/core/tableops";
import type { Table } from "@/core/types";
import { isPictureOnly } from "@/core/connectorpins";
import { parseCsv } from "@/core/wirelist";
import { typeLabel } from "@/render/connectorface";
import { TITLE_ROW, TYPE_ROW } from "@/render/tables";
import {
  assignHousing,
  assignTermination,
  createEntry,
  deleteCatalogFlow,
  deleteEntryFlow,
} from "../catalog";
import { connectorTypeItems } from "../connectortype";
import { holdRows, onlyWhile } from "../heldtext";
import { openMenu } from "../menu";
import type { MenuItem } from "../menu";
import { canBusItems } from "../canbus";
import { netMenuItems } from "../nets";
import { editCellItem, editOnSheet, tellFixed } from "../sheet-edit";
import { collapseItem, deleteConnectorFlow, mateItems, trackingItem } from "./connector";
import { doubleCrimpItems } from "./doublecrimp";
import { editDoc, removeEntity } from "./edit";
import type { AppContext } from "@/app/context";

/**
 * The housing and termination tables are lists of things, not grids: a row is
 * an entry, added through the form and deleted with a question when anything
 * uses it; there are no columns to add and no connector to tie them to.
 */
function catalogItems(app: AppContext, id: string, row?: number, col?: number): MenuItem[] {
  const t = app.t;
  const table = findTable(app.doc, id);
  if (!table || !isCatalog(table)) return [];
  const items: MenuItem[] = [];
  const kind = table.kind;

  if (row !== undefined && col !== undefined) {
    if (row < 0 || !isDerivedColumn(kind, col)) {
      items.push({
        label: t("menu.editCell"),
        run: editCellItem(app, id, row, col),
      });
    }
    if (row >= 0) {
      items.push({ header: t("props.table.rowMenu", { n: row + 1 }) });
      items.push({
        label: t("props.table.moveUp"),
        disabled: row === 0,
        run: () => moveRow(app, id, row, -1),
      });
      items.push({
        label: t("props.table.moveDown"),
        disabled: row >= table.rows.length - 1,
        run: () => moveRow(app, id, row, 1),
      });
      items.push({
        label: t("props.table.deleteRow"),
        danger: true,
        run: () => void deleteEntryFlow(app, id, row),
      });
    }
    items.push({ separator: true });
  }
  items.push({
    label: t(kind === "housings" ? "catalog.new.housing" : "catalog.new.termination"),
    run: () => void createEntry(app, kind),
  });
  items.push({
    label: t("menu.renameTitle"),
    run: () => editOnSheet(app, { selection: { type: "table", id }, row: TITLE_ROW, col: 0 }),
  });
  items.push({ separator: true });
  items.push({ label: t("menu.deleteTable"), danger: true, run: () => void deleteCatalogFlow(app, id) });
  return items;
}

/**
 * The entries that take a wire out of a pin, before and after the one that adds a
 * second. With more than one row in the pin they say where the wire goes. A pin
 * hit in the picture (`whole`) stands for all its rows, so each wire has its own.
 */
function wireOutItems(
  app: AppContext,
  table: Table,
  row: number,
  whole: boolean,
): { clear: MenuItem[]; remove: MenuItem[] } {
  const { t } = app;
  const { id } = table;
  const cols = tableColumns(table);
  const shared = sharesPin(table, row);
  const wired = whole ? wiredRowsOfPin(table, row) : [];
  const rows = (wired.length ? wired : [row]).map((at) => ({ at, to: destLabel(table.rows[at], cols) }));
  return {
    clear: rows.map(({ at, to }) => ({
      label: !shared ? t("menu.clearPin") : to ? t("menu.clearWireTo", { to }) : t("menu.clearPinWire"),
      disabled: !table.rows[at]?.some((value, col) => col !== cols.cavity && value.trim() !== ""),
      run: () => editDoc(app, (doc) => clearRow(doc, id, at), "clear-row"),
    })),
    remove: shared
      ? rows.map(({ at, to }) => ({
          label: to ? t("menu.removeWireTo", { to }) : t("menu.removeSecondWire"),
          run: () => deleteRow(app, id, at),
        }))
      : [],
  };
}

/**
 * The same menu in the table view. What is about the sheet (folding, showing the
 * picture alone, picking the connector there) is left out, and it is the
 * connector that is deleted: a table alone would leave it on the sheet unseen.
 */
export function tableViewItems(app: AppContext, id: string, hit: { row: number; col?: number }): MenuItem[] {
  return hit.row === TYPE_ROW
    ? tableItems(app, id, undefined, undefined, true)
    : tableItems(app, id, hit.row, hit.col, true);
}

/** A `row` with no `col` is a pin of the picture, by its first row. */
export function tableItems(
  app: AppContext,
  id: string,
  row?: number,
  col?: number,
  alone = false,
): MenuItem[] {
  const t = app.t;
  const table = findTable(app.doc, id);
  const items: MenuItem[] = [];
  if (table && isCatalog(table)) return catalogItems(app, id, row, col);
  // the pins of a connector with a type are the type's: none is added, renamed or deleted here
  const fixed = !!table && !!fixedType(table);

  if (table && table.kind !== "title") {
    // these may write at the far end of a wire alone, where nothing would tell that the row is another pin by now
    const still = holdRows(app, id);
    if (row !== undefined && row >= 0) items.push(...onlyWhile(still, netMenuItems(app, id, row)));
    if (row !== undefined && row >= 0 && isCavityTable(table)) {
      const { clear, remove } = wireOutItems(app, table, row, col === undefined);
      items.push(...onlyWhile(still, [...clear, ...doubleCrimpItems(app, id, row), ...remove]));
    }
    // actions on the cell that was hit: these used to live in the side grid.
    // A pin of a connector shown alone has a row, but not one to be seen moving
    if (row !== undefined && (alone || !isPictureOnly(table))) {
      // of a fixed connector only a row that is none of its pins, left by an older drawing, may be renamed or go
      const stray = canDeleteRow(table, row) && !sharesPin(table, row);
      const isPin = fixed && !stray && row >= 0 && col === tableColumns(table).cavity;
      if (col !== undefined && !isPin) {
        items.push({
          label: t("menu.editCell"),
          run: editCellItem(app, id, row, col),
        });
      }
      if (row >= 0) {
        items.push({ header: t("props.table.rowMenu", { n: row + 1 }) });
        if (!fixed) {
          items.push({ label: t("props.table.insertAbove"), run: () => insertRow(app, id, row) });
          items.push({ label: t("props.table.insertBelow"), run: () => insertRow(app, id, row + 1) });
        }
        items.push({
          label: t("props.table.moveUp"),
          disabled: row === 0,
          run: () => moveRow(app, id, row, -1),
        });
        items.push({
          label: t("props.table.moveDown"),
          disabled: row >= (table.rows.length ?? 1) - 1,
          run: () => moveRow(app, id, row, 1),
        });
        if (!fixed || stray)
          items.push({
            label: t("props.table.deleteRow"),
            danger: true,
            disabled: !canDeleteRow(table, row),
            run: () => deleteRow(app, id, row),
          });
      }
      if (col !== undefined) {
        items.push({ header: t("menu.columnHeader", { n: col + 1 }) });
        items.push({ label: t("menu.insertColumn"), run: () => insertColumn(app, id, col + 1) });
        if (!fixed || canDeleteColumn(table, col))
          items.push({
            label: t("props.table.deleteColumn", { n: col + 1 }),
            danger: true,
            run: () => deleteColumn(app, id, col),
          });
      }
      items.push({ separator: true });
    }

    const owner = nodeForTable(app.doc, table);
    const lineSplice = isLineSplice(owner);
    if (owner && isCanSplice(owner)) items.push(...canBusItems(app, owner.id));
    if (isCavityTable(table)) {
      if (alone && !lineSplice) items.push(...connectorTypeItems(app, table).slice(0, 1));
      else items.push(collapseItem(app, table), ...(lineSplice ? [] : connectorTypeItems(app, table)));
    }
    // what a connector is made of is picked from the catalogues, not typed
    if (isCavityTable(table) && !lineSplice) {
      items.push({
        label: table.housing ? t("menu.housingIs", { name: table.housing }) : t("menu.housing"),
        run: () => void assignHousing(app, id),
      });
      const termination = tableColumns(table).termination;
      if (termination !== undefined && row !== undefined && row >= 0 && col === termination) {
        items.push({ label: t("menu.termination"), run: () => void assignTermination(app, id, row) });
      }
      items.push({ separator: true });
    }

    if (!fixed && (alone || !isPictureOnly(table)))
      items.push({ label: t("menu.addRow"), run: () => addRow(app, id) });
    items.push({
      label: t("menu.renameTitle"),
      run: () => editOnSheet(app, { selection: { type: "table", id }, row: TITLE_ROW, col: 0 }),
    });
    items.push({ label: t("props.table.importCsv"), run: () => void importCsvFlow(app, id) });
    const linked = nodeForTable(app.doc, table);
    if (linked && !alone) {
      items.push({
        label: t("menu.selectLinkedNode"),
        run: () => app.store.select({ type: "node", id: linked.id }),
      });
    }
    items.push({ label: t("menu.linkToConnector"), run: () => linkTableMenu(app, id) });
    items.push(trackingItem(app, table));
    items.push({ separator: true });
  }

  const node = alone && table ? nodeForTable(app.doc, table) : undefined;
  if (node) items.push(...mateItems(app, node.id), { separator: true });
  items.push(
    node
      ? {
          label: t("menu.deleteConnector"),
          danger: true,
          run: () => void deleteConnectorFlow(app, node.name, node.id, false, true),
        }
      : { label: t("menu.deleteTable"), danger: true, run: () => void deleteTableFlow(app, id) },
  );
  return items;
}

/* ---------------- row and column operations ---------------- */

function insertRow(app: AppContext, id: string, at: number): void {
  editDoc(app, (doc) => insertTableRow(doc, id, at));
}

function moveRow(app: AppContext, id: string, from: number, delta: number): void {
  editDoc(app, (doc) => moveTableRow(doc, id, from, delta));
}

function deleteRow(app: AppContext, id: string, at: number): void {
  editDoc(app, (doc) => deleteTableRow(doc, id, at));
}

function insertColumn(app: AppContext, id: string, at: number): void {
  editDoc(app, (doc) => insertTableColumn(doc, id, at, app.t("table.head.column")));
}

function deleteColumn(app: AppContext, id: string, at: number): void {
  let unmeasured = false;
  editDoc(app, (doc) => {
    unmeasured = deleteTableColumn(doc, id, at);
  });
  if (unmeasured && !app.store.refused) app.toast.show(app.t("toast.lengthsCleared"));
}

/** CSV import: replaces the table's headers and rows, or says why it does not fit the connector. */
async function importCsvFlow(app: AppContext, id: string): Promise<void> {
  // the file is chosen for the table as it is now, in a window of the browser's own
  const letGo = app.store.hold();
  const text = await app.pickCsv();
  letGo();
  if (text === null) return;
  const rows = parseCsv(text);
  if (!rows.length) {
    app.toast.error(app.t("toast.csvEmpty"));
    return;
  }
  let done: Imported = {};
  app.store.edit((doc) => {
    done = importTableRows(doc, id, rows);
  }, "table.csv");
  if (app.store.refused) return;
  if (done.refused) {
    tellNotImported(app, id, done.refused);
    return;
  }
  app.toast.show(app.t("toast.csvImported", { n: Math.max(0, rows.length - 1) }));
  if (done.unmeasured) app.toast.show(app.t("toast.lengthsCleared"));
}

function tellNotImported(app: AppContext, id: string, refusal: ImportRefusal): void {
  const table = findTable(app.doc, id);
  const type = table && fixedType(table);
  if (!type) return;
  if (refusal.reason === "columns") tellFixed(app, table, "columns");
  else
    app.toast.error(app.t("toast.csvPins", { type: typeLabel(type, app.t), pins: refusal.pins.join(", ") }));
}

/** Choosing the connector to tie the cavity table to. */
function linkTableMenu(app: AppContext, id: string): void {
  const t = app.t;
  // a splice takes no cavity table
  const connectors = app.doc.nodes.filter((n) => n.kind === "connector" && !isSpliceNode(n));
  const link = (nodeId?: string, name?: string): void => {
    let unmeasured = false;
    editDoc(app, (doc) => {
      unmeasured = linkTable(doc, id, nodeId);
    });
    if (app.store.refused) return;
    if (unmeasured) app.toast.show(t("toast.lengthsRelinked"));
    if (name) app.toast.show(t("toast.tableLinked", { name }));
  };
  const items: MenuItem[] = [
    { header: t("props.field.linkedNode") },
    { label: t("props.linkedNode.none"), run: () => link() },
  ];
  for (const node of connectors) {
    const name = node.name || t("props.linkedNode.unnamed");
    items.push({ label: name, find: name, run: () => link(node.id, name) });
  }
  const box = { x: window.innerWidth / 2 - 110, y: window.innerHeight / 3 };
  openMenu(box.x, box.y, items, connectors.length ? { query: "" } : undefined);
}

function addRow(app: AppContext, id: string): void {
  editDoc(app, (doc) => addTableRow(doc, id), "add-row");
}

/** A table with data in it never disappears without an explicit confirmation. */
async function deleteTableFlow(app: AppContext, id: string): Promise<void> {
  const table = findTable(app.doc, id);
  if (!table) return;
  if (isCatalog(table)) {
    await deleteCatalogFlow(app, id);
    return;
  }
  const filled = table.rows.some((row) => row.some((c) => c.trim() !== ""));
  if (filled) {
    const ok = await app.dialogs.confirm({
      title: app.t("menu.deleteTable"),
      body: app.t("dialog.deleteTable.body", { title: table.title ?? app.t("props.table.title") }),
      confirmLabel: app.t("props.delete"),
      danger: true,
    });
    if (!ok) return;
  }
  removeEntity(app, "table", id);
}
