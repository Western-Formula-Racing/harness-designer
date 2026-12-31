import type { AppContext } from "@/app/context";
import { collapseTable, isCollapsed } from "@/core/collapse";
import { findNode, nodeForTable, segmentsOf, tableForNode } from "@/core/doc";
import { mateConnectors } from "@/core/graphedit";
import { copyPins, facingTowards, mateName, noseOf } from "@/core/mates";
import { cavityTableFor } from "@/core/factories";
import { uid } from "@/core/ids";
import { GRID, snapTo } from "@/core/geometry";
import { connectorSymbol } from "@/render/connectors";
import type { HarnessDoc, HNode, Point, Table } from "@/core/types";
import { tableSize } from "@/render/tables";
import { settleNewMate, settleNewNode, settleNewTable } from "./separate";

/** Centre of the drawing area in document coordinates: new items are born there. */
export function viewCenter(app: AppContext): Point {
  const canvas = document.querySelector(".canvas");
  const box = canvas?.getBoundingClientRect();
  const cx = box && box.width > 0 ? box.left + box.width / 2 : window.innerWidth / 2;
  const cy = box && box.height > 0 ? box.top + box.height / 2 : window.innerHeight / 2;
  return app.renderer.screenToWorld({ clientX: cx, clientY: cy });
}

/**
 * Adds a table to the sheet, at the nearest place where it lies on nothing.
 * Inside a store edit. Returns true when that place was farther than a nudge
 * from where the table was put, for the caller to say so with `tellPlacedFar`
 * once the edit is done.
 */
export function placeTable(
  app: Pick<AppContext, "renderer" | "store">,
  doc: HarnessDoc,
  table: Table,
): boolean {
  doc.tables.push(table);
  return settleNewTable(doc, app.renderer, app.store.snapEnabled, table.id) === "far";
}

/**
 * Says that a new table went some way off to find room, and with `reveal`
 * brings it into view: put where the view was, it would otherwise seem not to
 * have appeared at all.
 */
export function tellPlacedFar(app: AppContext, tableId: string, reveal = true): void {
  app.toast.show(app.t("toast.placedFar"));
  if (!reveal) return;
  requestAnimationFrame(() => {
    const box = app.renderer.entityBBox({ type: "table", id: tableId });
    if (box) app.renderer.centerOn(box);
  });
}

/** Inserts a table centred on the view, or at the nearest free place, and selects it. */
export function insertTable(app: AppContext, table: Table): void {
  const center = viewCenter(app);
  const size = tableSize(table, app.doc.meta, app.t);
  table.x = snapTo(center.x - size.w / 2, app.store.snapEnabled);
  table.y = snapTo(center.y - size.h / 2, app.store.snapEnabled);
  let far = false;
  app.store.edit((doc) => {
    far = placeTable(app, doc, table);
  }, "insert");
  if (app.store.refused) return;
  app.store.select({ type: "table", id: table.id });
  if (far) tellPlacedFar(app, table.id);
}

/** Clear space between connectors waiting on the sheet, and how wide a row of them gets. */
const WAITING_GAP = 60;
const WAITING_ROW = 2000;

/** Where the next connector made away from the sheet waits: beside the last one that has no branch yet, or under the drawing. */
function waitingSpot(app: AppContext, doc: HarnessDoc): Point {
  if (!doc.nodes.length && !doc.tables.length) return { x: 0, y: 0 };
  const all = app.renderer.contentBBox();
  const under = { x: all.x + WAITING_GAP, y: all.y + all.h + WAITING_GAP };
  const last = doc.tables.at(-1);
  const node = last && nodeForTable(doc, last);
  if (!last || !node || segmentsOf(doc, node.id).length) return under;
  const right = Math.max(node.x, last.x + tableSize(last, doc.meta, app.t).w) + WAITING_GAP;
  return right > all.x + WAITING_ROW ? under : { x: right, y: node.y };
}

/**
 * Makes a connector with its pin table, joined to nothing: written first and
 * laid out later. Returns the id of the table, or null when it was not taken.
 */
export function addConnector(app: AppContext): string | null {
  let id = "";
  app.store.edit((doc) => {
    const snap = app.store.snapEnabled;
    const spot = waitingSpot(app, doc);
    const taken = new Set([...doc.nodes.map((n) => n.name), ...doc.tables.map((tb) => tb.title ?? "")]);
    let n = 1;
    while (taken.has(`C${n}`)) n++;
    const node: HNode = {
      id: uid("n"),
      x: snapTo(spot.x, snap),
      y: snapTo(spot.y, snap),
      kind: "connector",
      name: `C${n}`,
      style: "plug",
      refs: "",
    };
    doc.nodes.push(node);
    settleNewNode(doc, app.renderer, snap, node.id);
    const table = cavityTableFor(app.t, node, doc.wireUnit);
    table.x = snapTo(node.x, snap);
    table.y = snapTo(node.y + 40, snap);
    placeTable(app, doc, table);
    id = table.id;
  }, "add-connector");
  return app.store.refused ? null : id;
}

/**
 * Makes the other half of a connector: plugged into it nose to nose, with its
 * pins on the same nets, and of the type that goes into it when that is known.
 * One undo takes it all back.
 */
export function addMate(
  app: AppContext,
  nodeId: string,
): { node: string; table: string; pins: number } | null {
  let made: { node: string; table: string; pins: number } | null = null;
  app.store.edit((doc) => {
    const own = findNode(doc, nodeId);
    if (!own) return;
    const snap = app.store.snapEnabled;
    const nose = noseOf(doc, own);
    // nose to nose, in whole steps so that it is on the grid when the first one is
    const tip = connectorSymbol(own.style)?.tip ?? 40;
    const reach = Math.ceil((tip * 2) / GRID) * GRID;
    const node: HNode = {
      id: uid("n"),
      x: Math.round(own.x + nose.x * reach),
      y: Math.round(own.y + nose.y * reach),
      kind: "connector",
      name: mateName(doc, own.name),
      style: own.style,
      refs: "",
      facing: facingTowards({ x: -nose.x, y: -nose.y }),
    };
    doc.nodes.push(node);
    if (!mateConnectors(doc, own.id, node.id)) {
      doc.nodes.pop();
      return;
    }
    settleNewMate(doc, app.renderer, snap, node.id);
    made = { node: node.id, table: "", pins: 0 };

    const from = tableForNode(doc, own.id);
    if (!from) return;
    const table = cavityTableFor(app.t, node, doc.wireUnit);
    const pins = copyPins(from, table);
    table.x = snapTo(node.x, snap);
    table.y = snapTo(node.y + 40, snap);
    placeTable(app, doc, table);
    if (isCollapsed(from)) collapseTable(doc, table);
    made = { node: node.id, table: table.id, pins };
  }, "add-mate");
  return made;
}
