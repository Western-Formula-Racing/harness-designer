/** Putting a Length column in the tables of a drawing made before there was one. */
import type { AppContext } from "@/app/context";
import { addLengthColumn } from "@/core/wirelengths";
import { widenTables } from "./separate";

/** Gives every cavity table a Length column, moving over the tables the wider ones would lie on. */
export function addLengthColumns(app: AppContext): void {
  const { t } = app;
  let n = 0;
  app.store.edit((doc) => {
    n = widenTables(doc, app.renderer, app.store.snapEnabled, () =>
      addLengthColumn(doc, () => t("table.head.wireLength")),
    ).widened.length;
  }, "length-column");
  app.toast.show(t(n ? "toast.lengthColumnAdded" : "toast.lengthColumnNone", { n }));
}
