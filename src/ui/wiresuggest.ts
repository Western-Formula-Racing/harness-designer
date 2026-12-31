/** What pressing a suggested wire does, on the sheet and in the table view alike. */
import type { AppContext } from "@/app/context";
import { tableColumns } from "@/core/cavity";
import { findTable } from "@/core/doc";
import { suggestedWires, takeSuggestions } from "@/core/wiresuggest";
import { editOnSheet } from "./sheet-edit";
import { wireRow } from "./wireto";

/** The suggestion under an element: of a row, or all those of its table. */
export function suggestionAt(target: EventTarget | null): { table: string; row?: number } | null {
  const el = target instanceof Element ? target.closest<HTMLElement | SVGElement>("[data-suggest]") : null;
  const table = el?.dataset["id"];
  if (!el || !table) return null;
  return el.dataset["suggest"] === "all" ? { table } : { table, row: Number(el.dataset["row"]) };
}

export function pickSuggestion(app: AppContext, { table: id, row }: { table: string; row?: number }): void {
  if (row === undefined) {
    let done = { made: 0, differ: 0 };
    app.store.edit((doc) => {
      done = takeSuggestions(doc, id);
    }, "rewire");
    if (app.store.refused) return;
    if (done.made) app.toast.show(app.t("toast.suggest.made", { n: done.made }));
    if (done.differ) app.toast.show(app.t("toast.suggest.differ", { n: done.differ }));
    return;
  }
  const offer = suggestedWires(app.doc).get(id)?.get(row);
  if (offer?.to) {
    void wireRow(app, { tableId: id, row }, offer.to);
    return;
  }
  const table = findTable(app.doc, id);
  const col = table && tableColumns(table).dest;
  if (offer && col !== undefined) editOnSheet(app, { selection: { type: "table", id }, row, col });
}
