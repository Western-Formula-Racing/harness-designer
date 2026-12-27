/**
 * Picking what connector a cavity table is the pin-out of, and opening the
 * picture of its face.
 */
import type { AppContext } from "@/app/context";
import { pinsLost, setConnectorType } from "@/core/connectorpins";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType } from "@/core/connectortypes";
import { cell, findTable, isCavityTable, ownerName, tableColumns } from "@/core/doc";
import { rowNet } from "@/core/nets";
import type { HarnessDoc, Table } from "@/core/types";
import { typeLabel } from "@/render/connectorface";
import { pickFrom } from "./catalog";
import type { MenuItem } from "./menu";
import { widenTables } from "./separate";

const nameOf = (app: AppContext, table: Table): string =>
  ownerName(app.doc, table) || (table.title ?? "").trim() || app.t("validate.nodeUnnamed");

/** Changes a table that comes out taller or shorter, moving what is under it out of the way in the same undo step. */
function resizing(app: AppContext, tableId: string, change: (doc: HarnessDoc) => void, reason: string): void {
  let stuck: string[] = [];
  app.store.edit((doc) => {
    const grown = (): string[] => {
      change(doc);
      return [tableId];
    };
    stuck = widenTables(doc, app.renderer, app.store.snapEnabled, grown, "y").stuck.map(
      (id) => findTable(doc, id)?.title ?? "",
    );
  }, reason);
  if (stuck.length) app.toast.show(app.t("toast.connectorStuck", { names: stuck.join(", ") }));
  app.refreshProps();
}

const detailOf = (app: AppContext, type: ConnectorType): string =>
  [app.t("connector.pins", { n: type.labels.length }), type.part, type.also].filter(Boolean).join(" · ");

/**
 * Asks which connector it is and gives the table its pins. When that would take
 * away pins somebody has used, it says which and asks first.
 */
export async function assignConnectorType(app: AppContext, tableId: string): Promise<void> {
  const t = app.t;
  const table = findTable(app.doc, tableId);
  if (!table || !isCavityTable(table)) return;
  const current = table.connector?.type ?? "";
  const name = nameOf(app, table);
  const choice = await pickFrom(app, {
    title: t("connector.pick", { name }),
    items: connectorTypes().map((type) => ({
      key: type.id,
      name: typeLabel(type, t),
      detail: detailOf(app, type),
    })),
    current,
    clearable: current !== "",
  });
  if (!choice || choice.type === "new") return;
  if (choice.type === "none") {
    resizing(app, tableId, (doc) => void setConnectorType(doc, tableId, ""), "connector-type");
    return;
  }

  const type = connectorType(choice.key);
  // the drawing may have changed while the list was open
  const now = findTable(app.doc, tableId);
  if (!type || !now) return;
  const lost = pinsLost(app.doc, now, type);
  if (lost.length) {
    const ok = await app.dialogs.confirm({
      title: t("dialog.connectorType.title", { name, type: type.name }),
      body: t("dialog.connectorType.body", { type: type.name, pins: lost.join(", ") }),
      confirmLabel: t("dialog.connectorType.ok"),
      danger: true,
    });
    if (!ok) return;
  }
  resizing(app, tableId, (doc) => void setConnectorType(doc, tableId, type.id), "connector-type");
  app.toast.show(t("toast.connectorType", { name, type: typeLabel(type, t), n: type.labels.length }));
}

/** Opens the picture of the connector in its table, or closes it. */
export function toggleFace(app: AppContext, tableId: string): void {
  resizing(
    app,
    tableId,
    (doc) => {
      const connector = findTable(doc, tableId)?.connector;
      if (!connector) return;
      if (connector.open) delete connector.open;
      else connector.open = true;
    },
    "connector-face",
  );
}

/** The menu entries of a cavity table about its connector type. */
export function connectorTypeItems(app: AppContext, table: Table): MenuItem[] {
  const t = app.t;
  const type = connectorType(table.connector?.type);
  const items: MenuItem[] = [
    {
      label: type ? t("menu.connectorTypeIs", { name: typeLabel(type, t) }) : t("menu.connectorType"),
      run: () => void assignConnectorType(app, table.id),
    },
  ];
  if (type) {
    items.push({
      label: t(table.connector?.open ? "connector.hide" : "connector.show"),
      run: () => toggleFace(app, table.id),
    });
  }
  return items;
}

/**
 * The pin a click was about: one in the picture, or the one of the row that was
 * clicked in a table that has a type. With it the first of its rows, which is
 * what a menu opened on the pin acts on, and its net.
 */
export function pinAt(
  table: Table,
  hit: { pin?: string; row?: number },
): { cavity: string; row: number; col: number; net: string } | undefined {
  const cols = tableColumns(table);
  if (cols.cavity === undefined || !connectorType(table.connector?.type)) return undefined;
  const cavity = hit.pin ?? cell(table.rows[hit.row ?? -1], cols.cavity);
  const rows = table.rows.filter((row) => cell(row, cols.cavity) === cavity);
  const first = rows[0];
  if (!cavity || !first) return undefined;
  return {
    cavity,
    row: table.rows.indexOf(first),
    col: cols.cavity,
    net: rows.map((row) => rowNet(row, cols.net)).find(Boolean) ?? "",
  };
}
