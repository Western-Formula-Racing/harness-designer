/**
 * Where the sheet and the schematic use the overlap rules.
 *
 * `core/overlap.ts` knows rectangles. This knows which things on each view are
 * objects, how big they are, and what moving one of them means in the document:
 * a table has an origin, a connector is a node on the bundle, and a box in the
 * schematic is a place remembered by name.
 *
 * The sheet's objects are the tables and the connectors. A junction is a point
 * where the branches meet, and a branch is a line: neither is something that
 * can lie on top of something else in the way a table lying on a connector is.
 */
import { syncDefaults } from "@/core/filldefaults";
import type { AppContext, RendererApi } from "@/app/context";
import { expandTable, isCollapsed } from "@/core/collapse";
import { findNode, findTable, mateOf, nodeForTable } from "@/core/doc";
import { moveNode } from "@/core/graphedit";
import { segmentPath } from "@/core/branchpath";
import { GRID } from "@/core/geometry";
import { moveModule, pluggedInto } from "@/core/modules";
import { OVERLAP_GAP, freeSpot, overlaps, overlapsAny, separate } from "@/core/overlap";
import type { Item } from "@/core/overlap";
import { buildSchematic } from "@/core/schematic";
import type { Store, Widener } from "@/core/store";
import type { HarnessDoc, Point, Rect } from "@/core/types";
import { suggestAll } from "@/render/tables";
import { showsBoard, showsSchematic } from "./viewmode";

/** Clear space left round a box in the schematic: the wires run in it. */
const BOX_GAP = 24;

const gridFor = (snap: boolean): number | null => (snap ? GRID : null);

/**
 * How far a drop on the sheet may be moved. A connector dropped on the middle
 * of a long table would otherwise jump to its nearest edge, a long way off and
 * dragging its branches with it; past this it stays where it was dropped.
 */
export const MAX_NUDGE = 240;

/** What came of a drop on the sheet: nothing to do, moved clear, or no free place near enough. */
export type SettleResult = "clear" | "moved" | "far";

/**
 * How far a table that got wider may be moved to clear what it now lies on.
 * Shorter than a drop's, since nothing was dragged: a table that has to travel
 * more than this has probably run into the bundle, which the search cannot see,
 * and is better left than put somewhere the drawing did not have it.
 */
export const MAX_WIDEN_NUDGE = 100;

/** What kind of object a drop on the sheet was. */
export type SheetObject = "node" | "table" | "module";

interface SheetItem extends Item {
  kind: SheetObject;
  /** id in the document */
  ref: string;
  /** where the object's origin is from the corner of its rectangle */
  anchor: Point;
  /** a connector taken together with the one it is mated with, in one rectangle */
  paired?: boolean;
}

const keyOf = (kind: SheetObject, ref: string): string => `${kind}:${ref}`;

/** Every connector and every table on the sheet, with the room it takes; `withNotes`, that of the notes under tables too. */
function sheetItems(doc: HarnessDoc, renderer: RendererApi, snap: boolean, withNotes = false): SheetItem[] {
  const items: SheetItem[] = [];
  const add = (kind: SheetObject, ref: string, origin: Point, rect: Rect | null): void => {
    if (!rect) return;
    const anchor = { x: origin.x - rect.x, y: origin.y - rect.y };
    items.push({
      id: keyOf(kind, ref),
      kind,
      ref,
      rect,
      anchor,
      options: { grid: gridFor(snap), anchor },
    });
  };
  for (const node of doc.nodes) {
    // plugged into a module, a connector is part of it
    if (node.kind === "connector" && !pluggedInto(doc, node.id))
      add("node", node.id, node, renderer.entityBBox({ type: "node", id: node.id }));
  }
  for (const table of doc.tables) {
    // the tag of a folded table is part of its connector
    if (isCollapsed(table) && nodeForTable(doc, table)) continue;
    add("table", table.id, table, renderer.entityBBox({ type: "table", id: table.id }, withNotes));
  }
  for (const module of doc.modules ?? [])
    add("module", module.id, module, renderer.entityBBox({ type: "module", id: module.id }));
  return items;
}

/** Puts an object of the sheet where its rectangle's corner has been moved to. */
function moveSheetObject(doc: HarnessDoc, item: SheetItem, corner: Point): void {
  const to = { x: corner.x + item.anchor.x, y: corner.y + item.anchor.y };
  if (item.kind === "module") {
    moveModule(doc, item.ref, to);
    return;
  }
  const target = item.kind === "node" ? findNode(doc, item.ref) : findTable(doc, item.ref);
  if (!target) return;
  if (item.kind === "node" && item.paired) moveNode(doc, item.ref, to);
  else Object.assign(target, to);
}

/** Clear space round a branch, as the selection draws it: the line has a width and a label. */
const BRANCH_MARGIN = 10;

/** How far beside a slanting branch the pieces it is cut into still reach. */
const SLANT_STEP = 5;

/** A rectangle of the bundle, with the id of the node or branch it is part of. */
interface BundlePiece {
  id: string;
  rect: Rect;
}

/**
 * The bundle as rectangles: every node that is not a connector, and every
 * straight piece of every branch with a margin round it, cut into shorter ones
 * where it slants more than `step`.
 */
function bundlePieces(
  doc: HarnessDoc,
  renderer: RendererApi,
  margin: number,
  step = Infinity,
): BundlePiece[] {
  const pieces: BundlePiece[] = [];
  for (const node of doc.nodes) {
    if (node.kind === "connector") continue;
    const rect = renderer.entityBBox({ type: "node", id: node.id });
    if (rect) pieces.push({ id: node.id, rect });
  }
  for (const seg of doc.segments) {
    const path = segmentPath(doc, seg) ?? [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const cuts = Math.max(1, Math.ceil(Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / step));
      const [w, h] = [(b.x - a.x) / cuts, (b.y - a.y) / cuts];
      for (let n = 0; n < cuts; n++) {
        const rect = {
          x: a.x + w * n + Math.min(w, 0) - margin,
          y: a.y + h * n + Math.min(h, 0) - margin,
          w: Math.abs(w) + margin * 2,
          h: Math.abs(h) + margin * 2,
        };
        pieces.push({ id: seg.id, rect });
      }
    }
  }
  return pieces;
}

/**
 * The bundle for something the application puts down. A drop may land on a
 * branch, since it is where the person put it; a table nobody placed must not.
 */
const bundleRects = (doc: HarnessDoc, renderer: RendererApi): Rect[] =>
  bundlePieces(doc, renderer, BRANCH_MARGIN).map((piece) => piece.rect);

/** Two mated connectors as the one object they are dropped as. */
function joined(item: SheetItem, half: SheetItem): SheetItem {
  const x = Math.min(item.rect.x, half.rect.x);
  const y = Math.min(item.rect.y, half.rect.y);
  const w = Math.max(item.rect.x + item.rect.w, half.rect.x + half.rect.w) - x;
  const h = Math.max(item.rect.y + item.rect.h, half.rect.y + half.rect.h) - y;
  const anchor = { x: item.anchor.x + item.rect.x - x, y: item.anchor.y + item.rect.y - y };
  return { ...item, rect: { x, y, w, h }, anchor, options: { ...item.options, anchor }, paired: true };
}

/**
 * Where an object of the sheet goes not to lie on a table or a connector: the
 * nearest free place, unless that is farther than `MAX_NUDGE`. With `anywhere`
 * the bundle is avoided too and there is no limit: the free place is taken
 * however far it is, and the result says when it was farther than a nudge.
 */
function placeOnSheet(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  kind: SheetObject,
  ref: string,
  anywhere = false,
  alone = false,
  keepClear: readonly Rect[] = [],
): { result: "clear" | "far" } | { result: "moved" | "far"; item: SheetItem; spot: Point } {
  if (kind === "node" && findNode(doc, ref)?.kind !== "connector") return { result: "clear" };
  const items = sheetItems(doc, renderer, snap);
  const key = keyOf(kind, ref);
  let item = items.find((i) => i.id === key);
  if (!item) return { result: "clear" };
  const mate = kind === "node" && !alone ? mateOf(doc, ref) : undefined;
  const mateKey = mate && keyOf("node", mate.id);
  const half = items.find((i) => i.id === mateKey);
  if (half) item = joined(item, half);
  const others = items.filter((i) => i.id !== key && i.id !== mateKey).map((i) => i.rect);
  if (anywhere) others.push(...bundleRects(doc, renderer), ...keepClear);
  const spot = freeSpot(item.rect, others, item.options);
  if (spot.x === item.rect.x && spot.y === item.rect.y) return { result: "clear" };
  const far = Math.hypot(spot.x - item.rect.x, spot.y - item.rect.y) > MAX_NUDGE;
  if (far && !anywhere) return { result: "far" };
  return { result: far ? "far" : "moved", item, spot };
}

/**
 * Called when a drop on the sheet is about to be committed: if what was dropped
 * lies on a table or a connector, it is moved to the nearest place that does
 * not, inside the same edit, so the drop and the nudge are one undo step.
 * A free place farther than `MAX_NUDGE` is not taken: it stays where it was
 * dropped and the result says so, for the caller to tell the person. A mated
 * connector is dropped with its other half, unless it was dragged `alone`.
 */
export function settleSheetDrop(
  app: Pick<AppContext, "store" | "renderer">,
  kind: SheetObject,
  ref: string,
  alone = false,
): SettleResult {
  const { store, renderer } = app;
  const place = placeOnSheet(store.doc, renderer, store.snapEnabled, kind, ref, false, alone);
  if ("spot" in place) store.live((doc) => moveSheetObject(doc, place.item, place.spot), "move");
  return place.result;
}

/**
 * A table just put on the sheet goes to the nearest place where it lies on
 * nothing, the bundle included: nobody chose where it lands, so it is never
 * left on top of the drawing. A tall one, such as the wire list, may have to
 * go a long way; then the result is "far", for the caller to say so and bring
 * it into view. Called inside the edit that adds it, so adding and moving are
 * one undo step. `keepClear` is anything else it must not cover.
 */
export function settleNewTable(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  tableId: string,
  keepClear: readonly Rect[] = [],
): SettleResult {
  const place = placeOnSheet(doc, renderer, snap, "table", tableId, true, false, keepClear);
  if ("spot" in place) moveSheetObject(doc, place.item, place.spot);
  return place.result;
}

/** The same for a connector nobody has put anywhere yet. */
export function settleNewNode(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  nodeId: string,
): SettleResult {
  const place = placeOnSheet(doc, renderer, snap, "node", nodeId, true);
  if ("spot" in place) moveSheetObject(doc, place.item, place.spot);
  return place.result;
}

/**
 * Room for a connector put in front of the one it mates with. A table it lies
 * on gives way, and it stays plugged in; on another connector or a module it
 * goes to the nearest free place itself, and the joint is drawn as an arrow.
 */
export function settleNewMate(doc: HarnessDoc, renderer: RendererApi, snap: boolean, nodeId: string): void {
  const items = sheetItems(doc, renderer, snap);
  const own = items.find((i) => i.kind === "node" && i.ref === nodeId);
  if (!own) return;
  const mate = mateOf(doc, nodeId)?.id;
  const under = items.filter((i) => i !== own && i.ref !== mate && overlaps(own.rect, i.rect));
  if (under.some((i) => i.kind !== "table")) {
    const place = placeOnSheet(doc, renderer, snap, "node", nodeId, true, true);
    if ("spot" in place) moveSheetObject(doc, place.item, place.spot);
    return;
  }
  for (const table of under) settleNewTable(doc, renderer, snap, table.ref);
}

/** The same for a module that has just been put on the sheet. */
export function settleNewModule(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  moduleId: string,
): SettleResult {
  const place = placeOnSheet(doc, renderer, snap, "module", moduleId, true);
  if ("spot" in place) moveSheetObject(doc, place.item, place.spot);
  return place.result;
}

/** Opens every folded pin table, each at the nearest place where it lies on nothing. */
export function openTables(doc: HarnessDoc, renderer: RendererApi, snap: boolean): void {
  for (const table of doc.tables) {
    if (!isCollapsed(table)) continue;
    expandTable(doc, table);
    settleNewTable(doc, renderer, snap, table.id);
  }
}

/**
 * Moves apart whatever on the sheet lies on something else. Tables give way to
 * connectors, which sit on the bundle, and a connector only moves for another
 * connector. Returns how many objects moved.
 */
function separateSheet(doc: HarnessDoc, renderer: RendererApi, snap: boolean): number {
  const items = sheetItems(doc, renderer, snap, true);
  const movable = new Set<string>();
  const connectors = items
    .filter((i) => i.kind === "node")
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  connectors.forEach((c, n) => {
    if (connectors.slice(0, n).some((earlier) => overlaps(c.rect, earlier.rect))) movable.add(c.id);
  });
  for (const item of items) if (item.kind === "table") movable.add(item.id);
  return moveApart(doc, items, movable).length;
}

/** Moves the movable items off whatever they lie on, in the document. Returns the ids that moved. */
function moveApart(doc: HarnessDoc, items: readonly SheetItem[], movable: ReadonlySet<string>): string[] {
  const moved = separate(items, movable);
  for (const [id, spot] of moved) {
    const item = items.find((i) => i.id === id);
    if (item) moveSheetObject(doc, item, spot);
  }
  return [...moved.keys()];
}

/**
 * Moves aside the given tables if they lie on something. For a table that has
 * just got wider or taller: the one that changed is the one that gives way, and
 * everything else stays where it was put. Returns how many moved.
 */
export function separateTables(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  tableIds: readonly string[],
): number {
  const items = sheetItems(doc, renderer, snap);
  return moveApart(doc, items, new Set(tableIds.map((id) => keyOf("table", id)))).length;
}

/**
 * Lets tables get wider without them lying on their neighbours: `widen` changes
 * the document and returns the ids of the tables it made wider.
 *
 * What the wider table now lies on is pushed to the right, just far enough to
 * clear it (and onto the grid), and pushes in turn whatever it now lies on, so
 * the layout stays what it was and a table that was clear of the widened one
 * does not move. Where that would put a table on the bundle or a long way off,
 * the wider one gives way instead, to a place no farther than `MAX_WIDEN_NUDGE`
 * that is clear of everything. With no such place they are pushed all the same:
 * a table is hidden more by another table than by a branch.
 *
 * What still lies on a table or a connector afterwards gives way as in
 * `separateTables`, but not farther than `MAX_WIDEN_NUDGE` either. The tables
 * that end up on something, or on a branch they were not on before, are in
 * `stuck`, for the person to be told. Returns the tables that were widened and
 * how many moved as well.
 */
export function widenTables(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  widen: () => string[],
): { widened: string[]; moved: number; stuck: string[] } {
  const tablesNow = (): Map<string, SheetItem> =>
    new Map(
      sheetItems(doc, renderer, snap)
        .filter((i) => i.kind === "table")
        .map((i) => [i.ref, i]),
    );
  const before = tablesNow();
  const widened = widen();
  if (!widened.length) return { widened, moved: 0, stuck: [] };
  const tables = tablesNow();
  const rects = new Map([...tables].map(([id, i]) => [id, i.rect]));
  const things = sheetItems(doc, renderer, snap)
    .filter((i) => i.kind !== "table")
    .map((i) => i.rect);
  // the lines themselves: a table beside a branch is not on it, and a new place is given a gap anyway
  const bundle = bundlePieces(doc, renderer, 0, SLANT_STEP);
  const bundles = new Map<string, Rect[]>();
  /** The bundle for one table: without the branches it was on all along, which are nothing new. */
  const bundleFor = (id: string): Rect[] => {
    const known = bundles.get(id);
    if (known) return known;
    const was = before.get(id)?.rect;
    const on = new Set(bundle.filter((p) => was && overlaps(was, p.rect)).map((p) => p.id));
    const rest = bundle.filter((p) => !on.has(p.id)).map((p) => p.rect);
    bundles.set(id, rest);
    return rest;
  };

  /** Where the tables to the right of one go to make room for it, each pushing the next. */
  const push = (from: string): Map<string, Rect> => {
    const to = new Map<string, Rect>();
    const rectOf = (id: string): Rect => to.get(id) ?? rects.get(id)!;
    const pending = [from];
    while (pending.length) {
      pending.sort((p, q) => rectOf(p).x - rectOf(q).x);
      const id = pending.shift()!;
      const wide = rectOf(id);
      for (const other of rects.keys()) {
        const rect = rectOf(other);
        if (other === id || rect.x < wide.x || !overlaps(wide, rect)) continue;
        let by = wide.x + wide.w + OVERLAP_GAP - rect.x;
        if (snap) by = Math.ceil(by / GRID) * GRID;
        to.set(other, { ...rect, x: rect.x + by });
        if (!pending.includes(other)) pending.push(other);
      }
    }
    return to;
  };

  const leftFirst = widened.filter((id) => rects.has(id)).sort((p, q) => rects.get(p)!.x - rects.get(q)!.x);
  for (const id of leftFirst) {
    const rect = rects.get(id)!;
    const others = [...rects].filter(([other]) => other !== id);
    const inPlace = [...things, ...bundleFor(id)];
    const blocked = [...others.map(([, r]) => r), ...inPlace];
    if (!overlapsAny(rect, blocked)) continue;
    const pushed = push(id);
    const fits =
      !overlapsAny(rect, [...others.map(([other, r]) => pushed.get(other) ?? r), ...inPlace]) &&
      [...pushed].every(
        ([other, to]) =>
          to.x - (before.get(other)?.rect ?? to).x <= MAX_NUDGE &&
          !overlapsAny(to, [...things, ...bundleFor(other)]),
      );
    const spot = fits ? null : spotNear(rect, blocked, tables.get(id)!.options);
    if (spot) rects.set(id, { ...rect, ...spot });
    else for (const [other, to] of pushed) rects.set(other, to);
  }

  const changed = new Set(widened);
  for (const [id, item] of tables) {
    const rect = rects.get(id)!;
    if (rect === item.rect) continue;
    moveSheetObject(doc, item, rect);
    changed.add(id);
  }
  const movable = new Set([...changed].map((id) => keyOf("table", id)));
  const { stuck } = moveApartNear(doc, sheetItems(doc, renderer, snap), movable);

  const still = new Set(stuck.map((id) => id.slice("table:".length)));
  let moved = 0;
  for (const [id, { rect }] of tablesNow()) {
    const was = before.get(id)?.rect;
    if (was && (rect.x !== was.x || rect.y !== was.y)) moved++;
    if (changed.has(id) && overlapsAny(rect, bundleFor(id))) still.add(id);
  }
  return { widened, moved, stuck: [...still] };
}

/** The nearest free place for a rectangle, if there is one no farther than `MAX_WIDEN_NUDGE`. */
function spotNear(rect: Rect, obstacles: readonly Rect[], options: Item["options"]): Point | null {
  // what is out of reach has no say, and there may be a lot of it
  const reach = MAX_WIDEN_NUDGE + OVERLAP_GAP + GRID;
  const around = { x: rect.x - reach, y: rect.y - reach, w: rect.w + reach * 2, h: rect.h + reach * 2 };
  const spot = freeSpot(
    rect,
    obstacles.filter((o) => overlaps(around, o)),
    options,
  );
  return Math.hypot(spot.x - rect.x, spot.y - rect.y) > MAX_WIDEN_NUDGE ? null : spot;
}

/** `widenTables` for a change of which it is not known what tables it makes wider. */
export function widenAfter(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  change: () => void,
): ReturnType<typeof widenTables> {
  const widthOf = (id: string): number => renderer.entityBBox({ type: "table", id })?.w ?? 0;
  const before = new Map(doc.tables.map((table) => [table.id, widthOf(table.id)]));
  return widenTables(doc, renderer, snap, () => {
    change();
    return doc.tables.filter((t) => widthOf(t.id) > (before.get(t.id) ?? Infinity)).map((t) => t.id);
  });
}

/** What `Store` makes room with as it converts a drawing that has just been read. */
export const widenerFor =
  (renderer: RendererApi, store: Store): Widener =>
  (doc, change) => {
    suggestAll(doc);
    return widenAfter(doc, renderer, store.snapEnabled, change).stuck.length;
  };

/** A table that was moved to make room, and where it was. */
export interface Moved {
  id: string;
  from: Point;
  to: Point;
}

/**
 * Lets one table get taller or wider without it ending up on something. What it
 * would now lie on gives way when it is a table; when it is a connector or the
 * bundle, which stay where they are, the table itself does. Whatever moves goes
 * to the nearest place that is clear of everything, the bundle included, and a
 * table that already lay on something is not what this is about.
 */
export function growTable(
  doc: HarnessDoc,
  renderer: RendererApi,
  snap: boolean,
  tableId: string,
  change: () => void,
): Moved[] {
  const boxOf = (id: string): Rect | null => renderer.entityBBox({ type: "table", id });
  const before = boxOf(tableId);
  change();
  const after = boxOf(tableId);
  if (!before || !after || (after.h <= before.h && after.w <= before.w)) return [];
  const newlyOn = (rect: Rect): boolean => overlaps(after, rect) && !overlaps(before, rect);

  const items = sheetItems(doc, renderer, snap);
  const fixed = [
    ...items.filter((i) => i.kind !== "table").map((i) => i.rect),
    ...bundleRects(doc, renderer),
  ];
  const givingWay = fixed.some(newlyOn)
    ? [tableId]
    : items
        .filter((i) => i.kind === "table" && i.ref !== tableId && newlyOn(i.rect))
        .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
        .map((i) => i.ref);

  const moved: Moved[] = [];
  for (const id of givingWay) {
    const table = findTable(doc, id);
    if (!table) continue;
    const from = { x: table.x, y: table.y };
    settleNewTable(doc, renderer, snap, id);
    if (table.x !== from.x || table.y !== from.y) moved.push({ id, from, to: { x: table.x, y: table.y } });
  }
  return moved;
}

/**
 * `moveApart`, except that an item whose free place is farther than
 * `MAX_WIDEN_NUDGE` stays where it is. It then counts as something the others must
 * go round, so the search runs again without it until nothing new is left.
 */
function moveApartNear(
  doc: HarnessDoc,
  items: readonly SheetItem[],
  movable: ReadonlySet<string>,
): { moved: string[]; stuck: string[] } {
  const free = new Set(movable);
  const stuck: string[] = [];
  for (;;) {
    const spots = separate(items, free);
    const far = [...spots].filter(([id, spot]) => {
      const rect = items.find((i) => i.id === id)?.rect;
      return !!rect && Math.hypot(spot.x - rect.x, spot.y - rect.y) > MAX_WIDEN_NUDGE;
    });
    if (!far.length) {
      for (const [id, spot] of spots) {
        const item = items.find((i) => i.id === id);
        if (item) moveSheetObject(doc, item, spot);
      }
      return { moved: [...spots.keys()], stuck };
    }
    for (const [id] of far) {
      free.delete(id);
      stuck.push(id);
    }
  }
}

/**
 * Called when a box dropped in the schematic is about to be committed: if it
 * lies on another box it goes to the nearest place that does not.
 */
export function settleSchematicDrop(app: Pick<AppContext, "store">, name: string): boolean {
  const { store } = app;
  const model = buildSchematic(store.doc);
  const box = model.byName.get(name);
  if (!box) return false;
  const others = model.boxes.filter((b) => b.id !== name).map(boxRect);
  const rect = boxRect(box);
  const spot = freeSpot(rect, others, { gap: BOX_GAP, grid: gridFor(store.snapEnabled) });
  if (spot.x === rect.x && spot.y === rect.y) return false;
  store.live((doc) => {
    const placed: Record<string, Point> = doc.schematic ?? (doc.schematic = {});
    placed[name] = { x: spot.x, y: spot.y };
  }, "schematic");
  return true;
}

const boxRect = (b: { x: number; y: number; w: number; h: number }): Rect => ({
  x: b.x,
  y: b.y,
  w: b.w,
  h: b.h,
});

/**
 * Moves apart the boxes of the schematic that lie on each other. Only a box
 * somebody put where it is can move: the others are laid out so that they do
 * not touch, and move on their own when the drawing changes.
 */
function separateSchematic(doc: HarnessDoc, snap: boolean): number {
  const model = buildSchematic(doc);
  const items: Item[] = model.boxes.map((b) => ({ id: b.id, rect: boxRect(b) }));
  const movable = new Set(model.boxes.filter((b) => b.placed).map((b) => b.id));
  const moved = separate(items, movable, { gap: BOX_GAP, grid: gridFor(snap) });
  if (!moved.size) return 0;
  const placed: Record<string, Point> = doc.schematic ?? (doc.schematic = {});
  for (const [name, spot] of moved) placed[name] = { x: spot.x, y: spot.y };
  return moved.size;
}

/**
 * The command: clears up the views on screen, and only those, so nothing moves
 * that the person cannot see. Returns how many objects moved.
 */
export function separateOverlaps(app: AppContext): number {
  let moved = 0;
  app.store.edit((doc) => {
    if (showsBoard()) moved += separateSheet(doc, app.renderer, app.store.snapEnabled);
    if (showsSchematic()) moved += separateSchematic(doc, app.store.snapEnabled);
  }, "separate");
  return moved;
}

/**
 * Makes a change to the defaults, or to the size of a net, which can write in
 * every table. Tables that come out wider are moved clear in the same undo step.
 */
export function editDefaults(app: AppContext, change: (doc: HarnessDoc) => void, reason: string): void {
  app.store.edit((doc) => {
    widenAfter(doc, app.renderer, app.store.snapEnabled, () => {
      change(doc);
      syncDefaults(doc);
    });
  }, reason);
}
