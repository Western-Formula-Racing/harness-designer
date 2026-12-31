/**
 * Picking what connector a cavity table is the pin-out of, and opening the
 * picture of its face.
 */
import type { AppContext } from "@/app/context";
import { isCollapsed } from "@/core/collapse";
import { isPictureOnly, pinsLost, renamedPins, setConnectorType } from "@/core/connectorpins";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType, Half } from "@/core/connectortypes";
import { findTable, nodeForTable } from "@/core/doc";
import { cell, isCavityTable, ownerName, tableColumns } from "@/core/cavity";
import { rowNet } from "@/core/nets";
import type { HarnessDoc, Table } from "@/core/types";
import { typeLabel } from "@/render/connectorface";
import { pickFrom } from "./catalog";
import type { Pickable } from "./catalog";
import type { MenuItem } from "./menu";
import { growTable } from "./separate";
import type { Moved } from "./separate";

const nameOf = (app: AppContext, table: Table): string =>
  ownerName(app.doc, table) || (table.title ?? "").trim() || app.t("validate.nodeUnnamed");

/** What opening a picture moved, to be put back when it is closed: a look at a connector is not a change of layout. */
const madeRoom = new Map<string, Moved[]>();

/** Changes a table that may come out taller, making room for it in the same undo step. */
function resizing(
  app: AppContext,
  tableId: string,
  change: (doc: HarnessDoc) => void,
  reason: string,
): Moved[] {
  let moved: Moved[] = [];
  app.store.edit((doc) => {
    moved = growTable(doc, app.renderer, app.store.snapEnabled, tableId, () => change(doc));
  }, reason);
  if (app.store.refused) return [];
  if (moved.length) {
    const names = moved.map(({ id }) => findTable(app.doc, id)?.title || app.t("props.table.title"));
    app.toast.show(app.t("toast.connectorMoved", { names: names.join(", ") }));
  }
  app.refreshProps();
  return moved;
}

/** Words a half may be looked for by, in whichever language and whichever way of putting it. */
const HALF_WORDS: Readonly<Record<Half, string>> = {
  plug: "plug sockets female spina femmina",
  receptacle: "receptacle pins male presa maschio",
  female: "female sockets femmina",
  male: "male pins maschio",
  sockets: "sockets female femmina",
  pins: "pins male maschio",
};

/** A type as the list to pick from shows it and finds it. */
export const pickable = (app: AppContext, type: ConnectorType): Pickable => ({
  key: type.id,
  name: typeLabel(type, app.t),
  detail: [app.t("connector.pins", { n: type.labels.length }), type.part, type.also]
    .filter(Boolean)
    .join(" · "),
  words: `${type.half ? HALF_WORDS[type.half] : ""} ${type.key ? "key" : ""} ${/ 1x\d/.test(type.name) ? "single row una fila" : ""}`,
});

/**
 * Asks before pins in use are renamed or taken away. Null is no; otherwise
 * whether they are to be renamed.
 */
async function askAboutPins(app: AppContext, table: Table, type: ConnectorType): Promise<boolean | null> {
  const t = app.t;
  const lost = pinsLost(app.doc, table, type);
  if (!lost.length) return false;
  const name = nameOf(app, table);
  const names = renamedPins(table, type);
  const cols = tableColumns(table);
  const ok = await app.dialogs.confirm(
    names
      ? {
          title: t("dialog.connectorRename.title", { name }),
          body: t("dialog.connectorRename.body", {
            type: type.name,
            // with its net, which is what tells whether this is the right pin for it
            pins: lost
              .map((pin) => {
                const row = table.rows.find((r) => cell(r, cols.cavity) === pin);
                const what = cell(row, cols.net) || cell(row, cols.color);
                return `${pin}${what ? ` (${what})` : ""} → ${names.get(pin) ?? "?"}`;
              })
              .join(", "),
          }),
          confirmLabel: t("dialog.connectorRename.ok"),
          cautious: true,
        }
      : {
          title: t("dialog.connectorType.title", { name, type: type.name }),
          body: t("dialog.connectorType.body", { type: type.name, pins: lost.join(", ") }),
          confirmLabel: t("dialog.connectorType.ok"),
          danger: true,
          cautious: true,
        },
  );
  return ok ? !!names : null;
}

/**
 * Asks which connector it is and gives the table its pins. When that would take
 * away pins somebody has used, it says which and asks first.
 */
export async function assignConnectorType(app: AppContext, tableId: string): Promise<void> {
  const t = app.t;
  const table = findTable(app.doc, tableId);
  if (!table || !isCavityTable(table)) return;
  const current = table.connector?.type ?? "";
  const choice = await pickFrom(app, {
    title: t("connector.pick", { name: nameOf(app, table) }),
    items: connectorTypes().map((type) => pickable(app, type)),
    current,
    clearable: current !== "",
  });
  if (!choice || choice.type === "new") return;
  if (choice.type === "none") {
    resizing(app, tableId, (doc) => void setConnectorType(doc, tableId, ""), "connector-type");
    return;
  }

  const type = connectorType(choice.key);
  const now = findTable(app.doc, tableId);
  if (!type || !now) return;
  const asked = JSON.stringify(now);
  const rename = await askAboutPins(app, now, type);
  // what was agreed to is what the question said, and nothing that has changed since
  if (rename === null) return;
  if (JSON.stringify(findTable(app.doc, tableId)) !== asked) {
    app.toast.error(t("toast.drawingChanged"));
    return;
  }
  resizing(app, tableId, (doc) => void setConnectorType(doc, tableId, type.id, rename), "connector-type");
  if (app.store.refused) return;
  app.toast.show(
    t("toast.connectorType", { name: nameOf(app, now), type: typeLabel(type, t), n: type.labels.length }),
  );
}

/** Opens the picture of the connector in its table, or closes it. */
export function toggleFace(app: AppContext, tableId: string): void {
  const opening = !findTable(app.doc, tableId)?.connector?.open;
  const back = opening ? [] : (madeRoom.get(tableId) ?? []);
  madeRoom.delete(tableId);
  const moved = resizing(
    app,
    tableId,
    (doc) => {
      const connector = findTable(doc, tableId)?.connector;
      if (!connector) return;
      if (opening) connector.open = true;
      else delete connector.open;
      for (const { id, from, to } of back) {
        const table = findTable(doc, id);
        // one that has been put somewhere since is where it is wanted
        if (table && table.x === to.x && table.y === to.y) Object.assign(table, from);
      }
    },
    "connector-face",
  );
  if (opening && moved.length) madeRoom.set(tableId, moved);
}

/**
 * Shows a table as its connector alone, or with its rows again. The two are of
 * very different sizes, so the edge nearest the connector on the bundle is the
 * one that stays: the picture is then where the table was from it, and the table
 * comes back to where it had been.
 */
export function togglePictureOnly(app: AppContext, tableId: string): void {
  resizing(
    app,
    tableId,
    (doc) => {
      const table = findTable(doc, tableId);
      if (!table?.connector) return;
      const before = app.renderer.entityBBox({ type: "table", id: tableId });
      if (table.connector.only) delete table.connector.only;
      else table.connector.only = true;
      const after = app.renderer.entityBBox({ type: "table", id: tableId });
      const node = nodeForTable(doc, table);
      if (!before || !after || !node) return;
      if (before.x + before.w <= node.x) table.x += before.w - after.w;
      if (before.y + before.h <= node.y) table.y += before.h - after.h;
    },
    "connector-view",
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
  if (type && !isCollapsed(table)) {
    items.push({
      label: t(isPictureOnly(table) ? "connector.viewTable" : "connector.viewPicture"),
      run: () => togglePictureOnly(app, table.id),
    });
  }
  // with nothing but the picture there is none to open or close
  if (type && !isPictureOnly(table)) {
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
 * what a menu opened on the pin finds the others from, and its net.
 */
export function pinAt(
  table: Table | undefined,
  hit: { pin?: string; row?: number },
): { cavity: string; row: number; net: string } | undefined {
  if (!table) return undefined;
  const cols = tableColumns(table);
  if (cols.cavity === undefined || !connectorType(table.connector?.type)) return undefined;
  const cavity = hit.pin ?? cell(table.rows[hit.row ?? -1], cols.cavity);
  const rows = table.rows.filter((row) => cell(row, cols.cavity) === cavity);
  const first = rows[0];
  if (!cavity || !first) return undefined;
  return {
    cavity,
    row: table.rows.indexOf(first),
    net: rows.map((row) => rowNet(row, cols.net)).find(Boolean) ?? "",
  };
}
