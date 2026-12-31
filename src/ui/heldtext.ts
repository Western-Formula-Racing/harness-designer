/**
 * What a field, a list or the palette was opened on, kept so that it can be
 * found again.
 *
 * In a shared project somebody else may add a row above the one that is being
 * written in, rename the pin or take the row away while the field is open. Row
 * 5 is then another pin, so what is typed goes to the row itself, wherever it
 * is by then, or nowhere. Working alone nothing changes under an open field,
 * and a row is its number.
 */
import type { AppContext } from "@/app/context";
import { cell, tableColumns } from "@/core/cavity";
import { findTable } from "@/core/doc";
import type { HarnessDoc, Table } from "@/core/types";
import { HEAD_ROW, TITLE_ROW } from "@/render/tables";
import type { MenuItem } from "./menu";

/** Why something cannot be written in any more: it is gone, its columns have changed, or its row is another pin. */
export type Lost = "gone" | "columns" | "pin";

/** A text of the drawing that is being written. */
export interface HeldText {
  /** what it said when it was opened, or when the person was last told what it says */
  was: string;
  now(): string | { lost: Lost };
}

/** A cell, or the title or a heading of a table. */
export interface HeldCell extends HeldText {
  readonly tableId: string;
  readonly col: number;
  /** the number of its row in the drawing as it is now, which for a title or a heading is that of its line */
  row(): number | { lost: Lost };
}

export const readCell = (table: Table | undefined, row: number, col: number): string => {
  if (row === TITLE_ROW) return table?.title ?? "";
  if (row === HEAD_ROW) return table?.head?.[col] ?? "";
  return table?.rows[row]?.[col] ?? "";
};

/** Keeps a text by the thing it is said of, which is found by its id: undefined once it is gone. */
export function holdText(read: () => string | undefined): HeldText {
  return { was: read() ?? "", now: () => read() ?? { lost: "gone" } };
}

const headOf = (table: Table | undefined): string => JSON.stringify(table?.head ?? []);

/** Keeps a cell by its row and its heading. A row of a shared drawing is the same object for as long as it is in it. */
export function holdCell(app: AppContext, tableId: string, row: number, col: number): HeldCell {
  const read = (doc: HarnessDoc): Table | undefined => findTable(doc, tableId);
  const table = read(app.doc);
  const cells = table?.rows[row];
  const head = headOf(table);
  const cavity = table && cell(cells, tableColumns(table).cavity);

  const find = (): number | { lost: Lost } => {
    if (!app.store.shared) return row;
    const now = read(app.doc);
    if (!now) return { lost: "gone" };
    if (row === TITLE_ROW) return row;
    if (headOf(now) !== head) return { lost: "columns" };
    if (row === HEAD_ROW) return row;
    const at = cells ? now.rows.indexOf(cells) : -1;
    if (at < 0) return { lost: "gone" };
    return cell(cells, tableColumns(now).cavity) === cavity ? at : { lost: "pin" };
  };
  return {
    tableId,
    col,
    row: find,
    was: readCell(table, row, col),
    now: () => {
      const at = find();
      return typeof at === "number" ? readCell(read(app.doc), at, col) : at;
    },
  };
}

/**
 * For a list whose entries go by the number of a row: whether the rows of the
 * table are still those it was opened on, one for one. Says so when they are
 * not, since a number may then be another pin.
 */
export function holdRows(app: AppContext, tableId: string): () => boolean {
  const pinsOf = (table: Table | undefined): string =>
    JSON.stringify([table?.head, table?.rows.map((row) => cell(row, tableColumns(table).cavity))]);
  const table = findTable(app.doc, tableId);
  const rows = [...(table?.rows ?? [])];
  const pins = pinsOf(table);
  return () => {
    if (!app.store.shared) return true;
    const now = findTable(app.doc, tableId);
    if (now && rows.every((row, i) => now.rows[i] === row) && pinsOf(now) === pins) return true;
    app.toast.error(app.t("toast.drawingMoved"));
    return false;
  };
}

/** The same entries, each of which is only done while `still` says so. */
export const onlyWhile = (still: () => boolean, items: readonly MenuItem[]): MenuItem[] =>
  items.map((item) => ("run" in item ? { ...item, run: () => void (still() && item.run()) } : item));

/** Where a held cell is now, for a menu entry that opens it. Says so when it is nowhere. */
export function rowOf(app: AppContext, held: HeldCell): number | null {
  const at = held.row();
  if (typeof at === "number") return at;
  app.toast.error([app.t(`edit.lost.${at.lost}`), app.t("edit.nothing")].join(" "));
  return null;
}

/**
 * Writes a text where it was meant for. `write` says whether the drawing took
 * it. False when nothing was written, which has been said: a field (`typed`)
 * then keeps what is in it, and what somebody else wrote meanwhile gives way
 * only to a second try, made knowing what it is.
 */
export function writeHeld(
  app: AppContext,
  held: HeldText,
  value: string,
  write: () => boolean,
  typed: boolean,
): boolean {
  const { store, t, toast } = app;
  if (!store.shared) {
    write();
    return true;
  }
  if (value === held.was) return true;
  const refuse = (why: string, next: "edit.kept" | "edit.again"): false => {
    toast.error([why, t(typed ? next : "edit.nothing")].join(" "));
    return false;
  };
  const now = held.now();
  if (typeof now !== "string") return refuse(t(`edit.lost.${now.lost}`), "edit.kept");
  if (now === value) return true;
  if (now !== held.was) {
    held.was = now;
    return refuse(now.trim() ? t("edit.changed", { text: now }) : t("edit.emptied"), "edit.again");
  }
  if (!write()) {
    if (typed) toast.show(t("edit.again"));
    return false;
  }
  // what is written next in the same palette is written over this
  const after = held.now();
  if (typeof after === "string") held.was = after;
  return true;
}
