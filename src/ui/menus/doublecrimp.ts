/** "Add double crimp", in the menu of a pin: where a second wire goes, picked from the list the first one is. */
import type { AppContext } from "@/app/context";
import { tableColumns } from "@/core/cavity";
import { findTable } from "@/core/doc";
import { onlyWireRow } from "@/core/doublecrimp";
import type { Point } from "@/core/types";
import { cellRect } from "@/render/tables";
import { cellView } from "../cellview";
import type { MenuItem } from "../menu";
import { openWireToMenu } from "../wireto";

/** Under the To cell of the pin, or under the table when it shows no rows. */
function underWire(app: AppContext, id: string, row: number): Point {
  const table = findTable(app.doc, id);
  const col = (table && tableColumns(table).dest) ?? 0;
  const box = cellView()?.rectOf(id, row, col);
  if (box) return { x: box.left, y: box.bottom };
  const rect = (table && cellRect(table, row, col)) ?? app.renderer.entityBBox({ type: "table", id });
  return rect ? app.renderer.worldToScreen({ x: rect.x, y: rect.y + rect.h }) : { x: 0, y: 0 };
}

/** Only for a pin with one wire: with none it is the To cell that is filled in, and two is all it takes. */
export function doubleCrimpItems(app: AppContext, id: string, row: number): MenuItem[] {
  const wired = onlyWireRow(app.doc, id, row);
  if (wired === null) return [];
  return [
    {
      label: app.t("menu.doubleCrimp"),
      run: () =>
        void openWireToMenu(app, { tableId: id, row: wired, at: underWire(app, id, wired), second: true }),
    },
  ];
}
