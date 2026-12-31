/** How menu entries change the document, the same way from every menu. */
import { deleteFromSheet, type Removed } from "@/core/rewire";
import { tellRemoved } from "../cansplice";
import type { AppContext } from "@/app/context";
import type { EntityType, HarnessDoc } from "@/core/types";

/**
 * Edits the document and refreshes the panels: the redraw comes from the store,
 * the panel fields do not.
 */
export function editDoc(app: AppContext, mutate: (doc: HarnessDoc) => void, reason = "menu"): boolean {
  const changed = app.store.edit(mutate, reason);
  // the open panels, check and plugins, may depend on the document
  if (changed) app.refreshProps();
  return changed;
}

/**
 * Text dialog on a property: `prefix` is the root of the i18n keys
 * (`<prefix>.title` e `<prefix>.label`).
 */
export async function textFlow(
  app: AppContext,
  prefix: string,
  read: () => string,
  write: (doc: HarnessDoc, value: string) => void,
): Promise<void> {
  const value = await app.dialogs.prompt({
    title: app.t(`${prefix}.title`),
    label: app.t(`${prefix}.label`),
    value: read(),
  });
  if (value === null) return;
  editDoc(app, (doc) => write(doc, value), "edit-field");
}

export function removeEntity(app: AppContext, type: EntityType, id: string): void {
  let removed: Removed = { wires: 0 };
  const changed = editDoc(app, (doc) => void (removed = deleteFromSheet(doc, type, id)), "delete");
  if (app.store.refused) return;
  const selection = app.store.selection;
  if (changed && selection && selection.type === type && selection.id === id) app.store.select(null);
  tellRemoved(app, removed);
}
