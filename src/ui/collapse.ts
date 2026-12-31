/** Folding cavity tables into the name tags of their connectors, and opening them again. */
import type { AppContext } from "@/app/context";
import { collapseTable, expandTable, isCollapsed } from "@/core/collapse";
import { findTable, nodeForTable } from "@/core/doc";
import { isCavityTable } from "@/core/cavity";
import { openCanSplice } from "./cansplice";
import { tellPlacedFar } from "./insert";
import { openTables, settleNewTable } from "./separate";

export function collapse(app: AppContext, tableId: string): void {
  app.store.edit((doc) => {
    const table = findTable(doc, tableId);
    if (table) collapseTable(doc, table);
  }, "collapse");
  // what is selected has to be something to be seen
  app.store.select(null);
}

/**
 * Opens a folded table where it belongs from its connector, or at the nearest
 * free place if something has been put there in the meantime. That of a CAN
 * splice is not one to be read: the card of the splice opens instead.
 */
export function expand(app: AppContext, tableId: string): void {
  const tagged = findTable(app.doc, tableId);
  const splice = tagged?.tag === undefined ? undefined : nodeForTable(app.doc, tagged);
  if (splice) {
    openCanSplice(app, splice.id);
    return;
  }
  let far = false;
  app.store.edit((doc) => {
    const table = findTable(doc, tableId);
    if (!table || !isCollapsed(table)) return;
    expandTable(doc, table);
    far = settleNewTable(doc, app.renderer, app.store.snapEnabled, tableId) === "far";
  }, "collapse");
  app.store.select({ type: "table", id: tableId });
  if (far) tellPlacedFar(app, tableId);
}

/** Folds or opens every cavity table, in one undo step. */
export function setAllCollapsed(app: AppContext, folded: boolean): void {
  const changed = app.store.edit((doc) => {
    if (folded) for (const table of doc.tables) collapseTable(doc, table);
    else openTables(doc, app.renderer, app.store.snapEnabled);
  }, "collapse");
  if (changed) app.store.select(null);
}

export const anyTable = (app: AppContext, folded: boolean): boolean =>
  app.doc.tables.some(
    (table) => isCavityTable(table) && table.tag === undefined && isCollapsed(table) === folded,
  );
