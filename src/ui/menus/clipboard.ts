/** The copy and paste entries every menu ends with. */
import { findTable } from "@/core/doc";
import { isCatalog } from "@/core/catalog";
import { heldClipping, pasteHeldAt } from "../clipboard";
import type { MenuItem } from "../menu";
import type { AppContext } from "@/app/context";
import type { Point, Selection } from "@/core/types";

/** Copy what was clicked, and put down what is held, exactly where the click was. */
export function clipboardItems(app: AppContext, target: Selection | null, world: Point): MenuItem[] {
  const t = app.t;
  const items: MenuItem[] = [];
  // the right click has already put what it hit into the selection, keeping any
  // group that was gathered around it, so the command copies exactly that
  const table = target?.type === "table" ? findTable(app.doc, target.id) : undefined;
  if (target && !(table && (table.kind === "title" || isCatalog(table)))) {
    const group = app.store.selected().length;
    items.push({
      label: group > 1 ? t("menu.copyMany", { n: group }) : t("menu.copy"),
      shortcut: "Ctrl+C",
      run: () => app.commands.run("edit.copy"),
    });
  }
  if (heldClipping()) {
    items.push({ label: t("menu.pasteHere"), shortcut: "Ctrl+V", run: () => pasteHeldAt(app, world) });
  }
  return items;
}
