/** Putting a Length column in the tables of a drawing made before there was one. */
import type { AppContext } from "@/app/context";
import { addLengthColumn, type MovedLengths } from "@/core/wirelengths";
import type { Translate } from "@/i18n";
import { widenTables } from "./separate";

/** Gives every cavity table a Length column, moving over the tables the wider ones would lie on. */
export function addLengthColumns(app: AppContext): void {
  const { t } = app;
  let n = 0;
  let stuck = 0;
  app.store.edit((doc) => {
    const made = widenTables(doc, app.renderer, app.store.snapEnabled, () =>
      addLengthColumn(doc, () => t("table.head.wireLength")),
    );
    n = made.widened.length;
    stuck = made.stuck.length;
  }, "length-column");
  if (app.store.refused) return;
  const said = t(n ? "toast.lengthColumnAdded" : "toast.lengthColumnNone", { n });
  if (stuck) app.toast.show(`${said}. ${t("toast.tablesStuck", { n: stuck })}`, { duration: 8000 });
  else app.toast.show(said);
}

/** What is said when a drawing that kept its lengths in Notes has been opened. */
export function movedLengthsMessage(t: Translate, lengths: MovedLengths, stuck = 0): string {
  const { moved, spliced, differ, unclear } = lengths;
  const said: string[] = [];
  if (moved) said.push(t("toast.lengthsMoved", { n: moved }));
  if (spliced) said.push(t("toast.lengthsSpliced", { n: spliced }));
  if (differ) said.push(t("toast.lengthsDiffer", { n: differ }));
  if (unclear) said.push(t("toast.lengthsUnclear", { n: unclear }));
  if (stuck) said.push(t("toast.tablesStuck", { n: stuck }));
  return said.join(" ");
}
