import type { AppContext } from "@/app/context";
import { renameConnector } from "@/core/renameconnector";

/** Renames a connector as one undo step and says what came of it. True when the drawing changed. */
export function renameFromInput(app: AppContext, nodeId: string, typed: string): boolean {
  let outcome = { name: "", taken: false, updated: 0 };
  const changed = app.store.edit((doc) => {
    outcome = renameConnector(doc, nodeId, typed);
  }, "rename");
  if (app.store.refused) return false;
  if (outcome.taken) app.toast.error(app.t("tables.nameTaken", { name: outcome.name }));
  else if (outcome.updated > 0) app.toast.show(app.t("toast.renamedRefs", { n: outcome.updated }));
  return changed;
}
