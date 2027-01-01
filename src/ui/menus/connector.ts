/**
 * Menus of a node on the sheet: connector, splice and junction, mating, and
 * what is shared with the other menus that act on a connector.
 */
import { connectorType } from "@/core/connectortypes";
import {
  findNode,
  findTable,
  isLineSplice,
  isTerminalNode,
  mateOf,
  nextName,
  unmateConnector,
  nodeForTable,
  tableForNode,
} from "@/core/doc";
import { mateConnectors, mergeNodes, spliceNode } from "@/core/graphedit";
import { isAutoLinkEnabled, isCavityTable } from "@/core/cavity";
import { isCollapsed } from "@/core/collapse";
import { renameConnector } from "@/core/renameconnector";
import { catalogOf, isMultiPin, CONTACT_STYLES, namesATermination } from "@/core/catalog";
import { pluggedInto, unplug } from "@/core/modules";
import { canMate, checkMateOf, mateChoices } from "@/core/mates";
import { connectionCount, deleteConnector, type Removed } from "@/core/rewire";
import { changeTables } from "@/core/lengthrule";
import { cavityTableFor } from "@/core/factories";
import { snapTo } from "@/core/geometry";
import { visibleConnectorSymbols } from "@/render/connectors";
import { TITLE_ROW } from "@/render/tables";
import { canBusItems } from "../canbus";
import { connectSpliceFlow, tellRemoved } from "../cansplice";
import { assignHousing, pickFreeTable } from "../catalog";
import { collapse, expand } from "../collapse";
import { assignConnectorType, connectorTypeItems } from "../connectortype";
import { openMenu } from "../menu";
import type { MenuItem } from "../menu";
import { addMate, placeTable, tellPlacedFar } from "../insert";
import { cellView } from "../cellview";
import { showsTables } from "../viewmode";
import { openModule } from "../moduleWindow";
import { renameFromInput } from "../rename";
import { editDoc, removeEntity, textFlow } from "./edit";
import type { AppContext } from "@/app/context";
import type { Table } from "@/core/types";

/* ============================ mates ============================ */

/** Mating a connector, or taking it apart from the one it is mated with. */
export function mateItems(app: AppContext, id: string): MenuItem[] {
  const { t } = app;
  const joined = mateOf(app.doc, id);
  if (joined) {
    return [
      {
        label: t("menu.unmateConnector", { name: joined.name || t("validate.nodeUnnamed") }),
        run: () => editDoc(app, (doc) => void unmateConnector(doc, id), "unmate"),
      },
    ];
  }
  if (!canMate(app.doc, id)) return [];
  const items: MenuItem[] = [{ label: t("menu.addMate"), run: () => addMateFlow(app, id) }];
  if (mateChoices(app.doc, id).length)
    items.push({ label: t("menu.mateWith"), run: () => openMateMenu(app, id) });
  return items;
}

function addMateFlow(app: AppContext, id: string): void {
  const own = findNode(app.doc, id)?.name || app.t("validate.nodeUnnamed");
  const made = addMate(app, id);
  if (app.store.refused) return;
  if (!made) {
    app.toast.error(app.t("toast.mateRefused"));
    return;
  }
  if (showsTables() && made.table) cellView()?.goTo(made.table, 0, 0);
  else app.store.select({ type: "node", id: made.node });
  const name = findNode(app.doc, made.node)?.name ?? "";
  app.toast.show(app.t("toast.mateAdded", { name, own, n: made.pins }));
}

/** The connectors this one can be mated with, the ones of the right type first. */
function openMateMenu(app: AppContext, id: string): void {
  const { t } = app;
  const node = findNode(app.doc, id);
  if (!node) return;
  const table = tableForNode(app.doc, id);
  const box = table && cellView()?.rectOf(table.id, TITLE_ROW, 0);
  const at = box ? { x: box.left, y: box.bottom } : app.renderer.worldToScreen(node);
  const choices = mateChoices(app.doc, id);
  const entry = ({ node: other, taken }: (typeof choices)[number]): MenuItem => ({
    label: other.name,
    find: other.name,
    // already plugged into another: taking it from there is done there, on purpose
    disabled: taken !== undefined,
    ...(taken === undefined ? {} : { shortcut: t("mate.taken", { name: taken }) }),
    run: () => mateFlow(app, id, other.id),
  });
  const fits = choices.filter((c) => c.fits);
  const others = choices.filter((c) => !c.fits);
  const items: MenuItem[] = [];
  if (fits.length) items.push({ header: t("mate.fits") }, ...fits.map(entry));
  if (fits.length && others.length) items.push({ separator: true });
  if (others.length)
    items.push({ header: t(fits.length ? "mate.others" : "mate.all") }, ...others.map(entry));
  openMenu(at.x, at.y, items, { query: "" });
}

/* ============================ node ============================ */

export function nodeItems(app: AppContext, id: string): MenuItem[] {
  const t = app.t;
  const items: MenuItem[] = [];

  // The action the group was gathered for comes first, and only while there is
  // a group: an entry that is greyed out nine times out of ten teaches nothing
  // about how to reach the tenth.
  const group = selectedNodes(app, id);
  if (group.length > 1) {
    items.push({
      label: t("menu.mergeNodes", { n: group.length }),
      run: () => mergeSelectedNodes(app, group, id),
    });
  }
  if (group.length === 2) {
    const [a, b] = group as [string, string];
    items.push({ label: t("menu.mateConnectors"), run: () => mateFlow(app, a, b) });
  }
  items.push(...mateItems(app, id));
  const plugged = pluggedInto(app.doc, id);
  if (plugged) {
    const { module } = plugged;
    items.push(
      { label: t("module.openNamed", { name: module.name }), run: () => void openModule(app, module.id) },
      {
        label: t("module.unplug", { name: module.name }),
        run: () => editDoc(app, (doc) => void unplug(doc, id, true), "unplug"),
      },
    );
  }
  items.push(...canBusItems(app, id));
  if (items.length) items.push({ separator: true });

  items.push({ label: t("menu.branchFrom"), shortcut: "B", run: () => startBranchFrom(app, id) });
  items.push({ separator: true });

  const self = findNode(app.doc, id);
  if (isLineSplice(self)) items.push(...lineSpliceItems(app, id));
  else if (isTerminalNode(app.doc, id)) {
    const what = self?.kind !== "connector" ? "junction" : self.style === "splice" ? "splice" : "connector";
    // the one it is now says so, as the list of colours does
    const mark = (here: boolean): string => (here ? "● " : "○ ");

    items.push({ header: t("menu.terminalHeader") });
    items.push({
      label: mark(what === "junction") + t("menu.junction"),
      run: () => void makeJunction(app, id),
    });
    items.push({ label: mark(what === "splice") + t("menu.splice"), run: () => void makeSplice(app, id) });
    items.push({
      label: mark(what === "connector") + t("menu.connector"),
      run: () => void makeConnector(app, id),
    });
    items.push({ separator: true });

    // Where nothing says what the end is made of, how it is drawn is still a
    // choice to make: a drawing with no housing or termination table (every
    // file made before them) and a connector whose table names neither.
    const linkedTable = what === "connector" ? tableForNode(app.doc, id) : undefined;
    const named =
      !!linkedTable?.housing ||
      (linkedTable ? !isMultiPin(linkedTable) && namesATermination(linkedTable) : false);
    const catalogs = !!(catalogOf(app.doc, "housings") || catalogOf(app.doc, "terminations"));
    if (what !== "splice" && (!catalogs || (what === "connector" && !named))) {
      items.push({ header: t("menu.drawnAs") });
      for (const symbol of visibleConnectorSymbols()) {
        if (symbol.id === "splice") continue;
        const here = self?.kind === "connector" && self.style === symbol.id;
        items.push({
          label: mark(here) + t(symbol.labelKey),
          // many pins are not one contact
          disabled:
            CONTACT_STYLES.has(symbol.id) &&
            !!linkedTable &&
            isMultiPin(linkedTable) &&
            !!connectorType(linkedTable.connector?.type),
          run: () => setConnectorStyle(app, id, symbol.id),
        });
      }
      items.push({ separator: true });
    }

    // a plain junction has no name; the others are known by theirs
    if (what !== "junction") items.push({ label: t("menu.rename"), run: () => void renameFlow(app, id) });
    items.push(noteRefsItem(app, id));

    // only a connector has a cavity table; a splice and a junction take none
    if (what === "connector") {
      const linked = tableForNode(app.doc, id);
      if (linked) {
        items.push(...connectorTypeItems(app, linked));
        items.push({ label: t("menu.housing"), run: () => void assignHousing(app, linked.id) });
        items.push(collapseItem(app, linked));
        if (!isCollapsed(linked)) {
          items.push({
            label: t("menu.selectLinkedTable"),
            run: () => app.store.select({ type: "table", id: linked.id }),
          });
        } else items.push(trackingItem(app, linked));
      } else {
        items.push({ label: t("menu.createCavityTable"), run: () => createCavityTable(app, id) });
      }
    }
    items.push({ separator: true });
  }

  items.push({ label: t("menu.coordinates"), run: () => void coordinatesFlow(app, id) });
  items.push({ label: t("menu.deleteNode"), danger: true, run: () => removeEntity(app, "node", id) });
  return items;
}

const noteRefsItem = (app: AppContext, id: string): MenuItem => ({
  label: app.t("menu.noteRefs"),
  run: () =>
    void textFlow(
      app,
      "dialog.refs",
      () => findNode(app.doc, id)?.refs ?? "",
      (doc, value) => {
        const node = findNode(doc, id);
        if (node) node.refs = value.trim();
      },
    ),
});

/** A splice put into a line is not one of the things an end can be turned into: it is made by cutting the line. */
function lineSpliceItems(app: AppContext, id: string): MenuItem[] {
  const table = tableForNode(app.doc, id);
  return [
    { label: app.t("menu.connectSplice"), run: () => void connectSpliceFlow(app, id) },
    { label: app.t("menu.rename"), run: () => void renameFlow(app, id) },
    noteRefsItem(app, id),
    ...(table ? [collapseItem(app, table)] : []),
    ...(table && isCollapsed(table) ? [trackingItem(app, table)] : []),
    { separator: true },
  ];
}

/**
 * The nodes the menu should act on: those selected, provided the one clicked is
 * among them. Right-clicking outside the group has already replaced it, so this
 * only ever falls back when a menu outlives the selection it was built from.
 */
function selectedNodes(app: AppContext, id: string): string[] {
  const ids = app.store
    .selected()
    .filter((s) => s.type === "node" && findNode(app.doc, s.id))
    .map((s) => s.id);
  return ids.includes(id) ? ids : [id];
}

/**
 * Mates two connectors. It refuses on a node the bundle runs through, because a
 * joint is between two ends, and says so rather than doing nothing.
 */
function mateFlow(app: AppContext, a: string, b: string): void {
  const mated = editDoc(app, (doc) => void mateConnectors(doc, a, b), "mate");
  if (app.store.refused) return;
  if (!mated) {
    app.toast.error(app.t("toast.mateRefused"));
    return;
  }
  const name = (id: string): string => findNode(app.doc, id)?.name || app.t("validate.nodeUnnamed");
  const wrong = checkMateOf(app.doc, a)?.wrong.length ?? 0;
  if (wrong) {
    app.toast.error(
      app.t(wrong === 1 ? "mate.warn.one" : "mate.warn.many", { n: wrong, a: name(a), b: name(b) }),
    );
  } else app.toast.show(app.t("toast.mated", { a: name(a), b: name(b) }));
}

function mergeSelectedNodes(app: AppContext, ids: readonly string[], intoId: string): void {
  let merged = 0;
  let unmeasured = false;
  editDoc(
    app,
    (doc) => {
      // the table of a node that goes may become that of the one that stays
      unmeasured = changeTables(doc, doc.tables, () => (merged = mergeNodes(doc, ids, intoId)));
    },
    "merge-nodes",
  );
  if (!merged || app.store.refused) return;
  // the group is gone, and what is left is the one node it became
  app.store.select({ type: "node", id: intoId });
  app.toast.show(app.t("toast.nodesMerged", { n: merged + 1 }));
  if (unmeasured) app.toast.show(app.t("toast.lengthsRelinked"));
}

/** Exact coordinates: dragging is almost always enough, but not for dimensioning. */
async function coordinatesFlow(app: AppContext, id: string): Promise<void> {
  const node = findNode(app.doc, id);
  if (!node) return;
  const value = await app.dialogs.prompt({
    title: app.t("dialog.coordinates.title"),
    label: app.t("dialog.coordinates.label"),
    value: `${node.x}, ${node.y}`,
  });
  if (value === null) return;
  const parts = value
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map(Number);
  const [x, y] = parts;
  if (parts.length < 2 || !Number.isFinite(x) || !Number.isFinite(y)) return;
  editDoc(app, (doc) => {
    const target = findNode(doc, id);
    if (target) {
      target.x = x as number;
      target.y = y as number;
    }
  });
}

/**
 * Draws an end as one of the symbols, for an end that no housing or termination
 * says anything about. It is auto-named only when it has no name yet: a
 * draughtsman who named the node must not see that name overwritten.
 */
function setConnectorStyle(app: AppContext, id: string, style: string): void {
  editDoc(
    app,
    (doc) => {
      const node = findNode(doc, id);
      if (!node) return;
      node.kind = "connector";
      node.style = style;
      if (!node.name && style !== "none") node.name = nextName(doc, "C");
    },
    "connector-style",
  );
}

/** A plain junction: a point the bundle ends at, with no name and no table. */
function makeJunction(app: AppContext, id: string): void {
  editDoc(
    app,
    (doc) => {
      const node = findNode(doc, id);
      if (node) node.kind = "junction";
    },
    "junction",
  );
}

/**
 * A splice has a name and joins the wires that reach it, and takes no cavity
 * table. A connector that had one stops owning it: the table stays on the
 * sheet, as a table of its own, and the splice is named afresh, because the old
 * name is what the table and the wires to it go by.
 */
async function makeSplice(app: AppContext, id: string): Promise<void> {
  const node = findNode(app.doc, id);
  if (!node) return;
  const table = node.kind === "connector" && node.style !== "splice" ? tableForNode(app.doc, id) : undefined;
  if (table) {
    const ok = await app.dialogs.confirm({
      title: app.t("dialog.makeSplice.title", { name: node.name }),
      body: app.t("dialog.makeSplice.body", { name: node.name }),
      confirmLabel: app.t("dialog.confirm"),
    });
    if (!ok) return;
  }
  editDoc(app, (doc) => void spliceNode(doc, id), "splice");
}

/**
 * A connector is what its cavity table says it is: the table gives it its name
 * and, through the housing and terminations it names, the way it is drawn. So
 * making one means picking the table it is to have, from those that belong to
 * nothing yet, or starting a new one. A new one asks for its type straight
 * away, because that is what gives it its pins.
 */
async function makeConnector(app: AppContext, id: string): Promise<void> {
  const node = findNode(app.doc, id);
  if (!node) return;
  if (node.kind === "connector" && node.style !== "splice" && tableForNode(app.doc, id)) return;

  const free = app.doc.tables.filter((tb) => isCavityTable(tb) && !nodeForTable(app.doc, tb));
  const choice = free.length ? await pickFreeTable(app, free) : ({ type: "new" } as const);
  if (!choice) return;

  if (choice.type === "pick") {
    let refused = "";
    let unmeasured = false;
    editDoc(
      app,
      (doc) => {
        const target = findNode(doc, id);
        const table = findTable(doc, choice.key);
        if (!target || !table) return;
        target.kind = "connector";
        if (target.style === "splice" || target.style === "none") target.style = "plug";
        const name = /^([A-Za-z0-9_+-]+)/.exec(table.title ?? "")?.[1] ?? "";
        unmeasured = changeTables(doc, [table], () => {
          table.node = target.id;
          if (name && renameConnector(doc, id, name).taken) refused = name;
        });
      },
      "connector",
    );
    if (refused) app.toast.error(app.t("toast.connectorNameTaken", { name: refused }));
    if (unmeasured) app.toast.show(app.t("toast.lengthsRelinked"));
    return;
  }

  let created = "";
  let far = false;
  const changed = editDoc(
    app,
    (doc) => {
      const target = findNode(doc, id);
      if (!target) return;
      target.kind = "connector";
      if (target.style === "splice" || target.style === "none") target.style = "plug";
      if (!target.name) target.name = nextName(doc, "C");
      const table = cavityTableFor(app.t, target, app.doc.wireUnit);
      table.x = snapTo(table.x, app.store.snapEnabled);
      table.y = snapTo(table.y, app.store.snapEnabled);
      far = placeTable(app, doc, table);
      created = table.id;
    },
    "connector",
  );
  if (!changed || !created) return;
  app.store.select({ type: "table", id: created });
  if (far) tellPlacedFar(app, created);
  await assignConnectorType(app, created);
}

async function renameFlow(app: AppContext, id: string): Promise<void> {
  const node = findNode(app.doc, id);
  if (!node) return;
  const value = await app.dialogs.prompt({
    title: app.t("dialog.rename.title"),
    label: app.t("dialog.rename.label"),
    value: node.name,
  });
  if (value === null) return;

  if (renameFromInput(app, id, value)) app.refreshProps();
}

function createCavityTable(app: AppContext, id: string): void {
  let created = "";
  let far = false;
  const changed = editDoc(
    app,
    (doc) => {
      const node = findNode(doc, id);
      if (!node) return;
      const table = cavityTableFor(app.t, node, app.doc.wireUnit);
      table.x = snapTo(table.x, app.store.snapEnabled);
      table.y = snapTo(table.y, app.store.snapEnabled);
      far = placeTable(app, doc, table);
      created = table.id;
    },
    "add-table",
  );
  if (!changed || !created) return;
  app.store.select({ type: "table", id: created });
  if (far) tellPlacedFar(app, created);
}

/**
 * Deleting a connector disconnects its wires, deletes its table and takes it
 * off the sheet, so it is asked about first. One undo step brings it all back.
 * A splice has no table, and the question does not say it goes with one.
 */
export async function deleteConnectorFlow(
  app: AppContext,
  name: string,
  nodeId: string | undefined,
  splice: boolean,
  hasTable: boolean,
): Promise<void> {
  const wires = connectionCount(app.doc, name);
  const lineSplice = !!nodeId && isLineSplice(findNode(app.doc, nodeId));
  const ok = await app.dialogs.confirm({
    title: app.t(splice ? "dialog.deleteSplice.title" : "dialog.deleteConnector.title", { name }),
    body: app.t(
      lineSplice
        ? "dialog.deleteLineSplice.body"
        : hasTable
          ? wires === 0
            ? "dialog.deleteConnector.body"
            : wires === 1
              ? "dialog.deleteConnector.bodyWire"
              : "dialog.deleteConnector.bodyWires"
          : wires === 0
            ? "dialog.deleteConnector.bodyNoTable"
            : wires === 1
              ? "dialog.deleteConnector.bodyNoTableWire"
              : "dialog.deleteConnector.bodyNoTableWires",
      { name, n: wires },
    ),
    confirmLabel: app.t("props.delete"),
    danger: true,
  });
  if (!ok) return;
  let removed: Removed = { wires: 0 };
  editDoc(app, (doc) => void (removed = deleteConnector(doc, name, nodeId)), "delete-connector");
  if (app.store.refused) return;
  app.store.select(null);
  app.schematic.focusedWire = null;
  app.schematic.requestRedraw();
  tellRemoved(app, removed);
}

/** Folding a cavity table into the tag of its connector, or opening it. */
export const collapseItem = (app: AppContext, table: Table): MenuItem =>
  isCollapsed(table)
    ? { label: app.t("collapse.open"), run: () => expand(app, table.id) }
    : { label: app.t("collapse.close"), run: () => collapse(app, table.id) };

/**
 * Branch drawing starts from the selected node: selection and tool are the only
 * channel into the interaction module, which exposes nothing else.
 */
export function startBranchFrom(app: AppContext, nodeId: string): void {
  app.store.select({ type: "node", id: nodeId });
  app.store.setTool("branch");
}

/** In the menu of a table, and of its connector while the table is folded into it. */
export function trackingItem(app: AppContext, table: Table): MenuItem {
  const tracking = isAutoLinkEnabled(table);
  return {
    label: app.t(tracking ? "menu.autoLinkOff" : "menu.autoLinkOn"),
    run: () => {
      app.store.edit((doc) => {
        const target = findTable(doc, table.id);
        if (!target) return;
        if (tracking) target.autoLink = false;
        else delete target.autoLink;
      }, "table.autolink");
    },
  };
}
