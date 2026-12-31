/**
 * Interaction on the drawing sheet.
 *
 * Everything goes through Pointer Events, so mouse, finger and pen follow the
 * same code path, and a two-finger pinch can be handled without a second set of
 * touch handlers. Drags use the store's beginLive/live/endLive so the whole
 * movement counts as one undo step, and redrawing is always deferred by the
 * renderer: never a synchronous draw per event.
 */
import type { RendererApi } from "@/app/context";
import { findInline, findNode, findSegment, FACINGS, findTable, isLineSplice, nodeDegree } from "@/core/doc";
import { connectNodes, createJunction, deleteEntity, moveNode } from "@/core/graphedit";
import { faceNode, segmentPath } from "@/core/branchpath";
import { clamp, projectPolyline, snapTo } from "@/core/geometry";
import { findModule, moveModule, plugIn, pluggedInto, socketNear, unplug } from "@/core/modules";
import { swingNode } from "@/core/scale";
import type { Store } from "@/core/store";
import type { Facing } from "@/core/doc";
import type { EntityType, Point, Selection } from "@/core/types";
import { onLocaleChange } from "@/i18n";
import type { Translate } from "@/i18n";
import { notePointer } from "./pointer";
import { settleSheetDrop } from "./separate";

/** Node snap radius, in screen pixels, converted through the zoom. */
const SNAP_RADIUS_PX = 14;
/** Below this threshold the movement counts as a click, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** How far a node has to be dragged before its corners take the direction from it. */
const TURN_AFTER = 12;
/** Wheel lines and pages converted to pixels, for an even zoom step. */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 400;

const ENTITY_TYPES: readonly string[] = ["node", "segment", "inline", "table", "module"];

type DragKind = "node" | "table" | "inline" | "bend" | "module" | "join";

interface DragState {
  pointerId: number;
  kind: DragKind;
  id: string;
  /** which bend of the branch, when the thing being dragged is one */
  bend?: number;
  /** offset between pointer and element origin, in document coordinates */
  ox: number;
  oy: number;
  /** where the element started, so the direction of the drag can be read off it */
  fx: number;
  fy: number;
  /** starting position on screen, for the drag threshold */
  sx: number;
  sy: number;
  /** true once the continuous edit has been started on the store */
  live: boolean;
}

interface PanState {
  pointerId: number;
  sx: number;
  sy: number;
  vx: number;
  vy: number;
}

interface PinchState {
  distance: number;
  mid: Point;
}

export function attachInteraction(opts: {
  store: Store;
  renderer: RendererApi;
  svg: SVGSVGElement;
  hint: HTMLElement;
  t: Translate;
  onContextMenu: (target: Selection | null, world: Point, ev: MouseEvent) => void;
  /** double click on the sheet: opens in-place editing for the element hit */
  onEdit?: (ev: MouseEvent) => void;
  /**
   * Something was clicked, or the empty sheet was: `null`. Only for a press that
   * did not turn into a drag, with the event of the press, which still knows the
   * very element that was under the pointer.
   */
  onPick?: (target: Selection | null, ev: PointerEvent) => void;
  /** whether a press here picks up what is on a pin of a table, and not the table */
  picksUpPin?: (target: EventTarget | null) => boolean;
  /** the handle of a CAN splice was let go of over something */
  onJoin?: (spliceId: string, over: Selection) => void;
  /** a short message for the person: a drop that could not be nudged clear */
  notify?: (message: string) => void;
}): () => void {
  const { store, renderer, svg, hint, t } = opts;

  /** Active pointers in screen coordinates, used to recognize a pinch. */
  const pointers = new Map<number, Point>();
  /** The last click, so a double click can be spotted without relying on the DOM. */
  let lastClick = { time: 0, x: 0, y: 0 };
  let drag: DragState | null = null;
  let pan: PanState | null = null;
  let pinch: PinchState | null = null;
  /** a press that is a click until the pointer moves */
  let click: { target: Selection | null; ev: PointerEvent } | null = null;

  /** Node the branch being drawn carries on from. */
  let branchPrev: string | null = null;
  /** Node born during this drawing session: if it stays isolated it goes on exit. */
  let branchNew: string | null = null;

  /* ---------------- utilità ---------------- */

  const snapRadius = (): number => SNAP_RADIUS_PX / (store.view.k || 1);
  const snap = (v: number): number => snapTo(v, store.snapEnabled);

  const selectionFromTarget = (target: EventTarget | null): Selection | null => {
    const el = target instanceof Element ? target.closest("[data-ent]") : null;
    const type = el?.getAttribute("data-ent") ?? "";
    const id = el?.getAttribute("data-id") ?? "";
    if (!id || !ENTITY_TYPES.includes(type)) return null;
    return { type: type as EntityType, id };
  };

  /**
   * One of the buttons that point a connector. Pressing it is an edit and not a
   * pick, so it is looked for before anything else and changes no selection:
   * the connector stays selected and the buttons stay where they are, which is
   * what lets the four be tried one after another.
   */
  const facingFromTarget = (target: EventTarget | null): { id: string; facing: Facing } | null => {
    const el = target instanceof Element ? target.closest('[data-ent="facing"]') : null;
    const id = el?.getAttribute("data-id") ?? "";
    const facing = el?.getAttribute("data-facing") ?? "";
    return id && (FACINGS as readonly string[]).includes(facing) ? { id, facing: facing as Facing } : null;
  };

  /** The bend handle under the pointer, if the pointer is on one. */
  const bendFromTarget = (target: EventTarget | null): { seg: string; index: number } | null => {
    const el = target instanceof Element ? target.closest('[data-ent="bend"]') : null;
    const seg = el?.getAttribute("data-id") ?? "";
    const index = Number(el?.getAttribute("data-bend"));
    return seg && Number.isInteger(index) ? { seg, index } : null;
  };

  const setHover = (id: string | null): void => {
    if (renderer.hoverNodeId === id) return;
    renderer.hoverNodeId = id;
    renderer.requestRedraw();
  };

  const releaseCapture = (pointerId: number): void => {
    try {
      if (svg.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
    } catch {
      // some browsers throw if the pointer was already released, which is harmless
    }
  };

  /** A node just placed and still unconnected: removing it loses nothing. */
  const isDisposableJunction = (id: string): boolean => {
    const n = findNode(store.doc, id);
    return !!n && n.kind === "junction" && !n.name && nodeDegree(store.doc, id) === 0;
  };

  /* ---------------- branch tool ---------------- */

  /**
   * Entering the branch tool resumes from the selected node, which is how the
   * right-click menu starts drawing ("start a branch here") without needing an
   * API of its own. An isolated, unnamed node is almost always the one the menu
   * just created, so it counts as removable.
   */
  const startBranch = (): void => {
    const sel = store.selection;
    branchPrev = sel && sel.type === "node" && findNode(store.doc, sel.id) ? sel.id : null;
    branchNew = branchPrev && isDisposableJunction(branchPrev) ? branchPrev : null;
    renderer.branchPreviewTo = null;
  };

  const finishBranch = (): void => {
    const orphan = branchPrev;
    branchPrev = null;
    renderer.branchPreviewTo = null;
    if (orphan && orphan === branchNew && isDisposableJunction(orphan)) {
      const sel = store.selection;
      if (sel && sel.type === "node" && sel.id === orphan) store.select(null);
      store.edit((doc) => deleteEntity(doc, "node", orphan), "branch-cancel");
    }
    branchNew = null;
  };

  /** One click of the branch tool: snaps to or creates a node and links it to the previous one. */
  const branchStep = (world: Point): void => {
    const nearId = renderer.nodeNear(world, snapRadius());
    let targetId = nearId;
    store.edit((doc) => {
      if (!targetId) {
        const created = createJunction(doc, snap(world.x), snap(world.y));
        targetId = created.id;
        branchNew = created.id;
      } else if (targetId !== branchPrev) {
        branchNew = null;
      }
      if (branchPrev && branchPrev !== targetId) connectNodes(doc, branchPrev, targetId);
    }, "branch");
    if (!targetId) return;
    branchPrev = targetId;
    renderer.branchPreviewTo = world;
    store.select({ type: "node", id: targetId });
    renderer.requestRedraw();
  };

  /* ---------------- gesti ---------------- */

  const endJoin = (): void => {
    renderer.joinFrom = null;
    renderer.branchPreviewTo = null;
    setHover(null);
    renderer.requestRedraw();
  };

  const cancelGestures = (): void => {
    click = null;
    renderer.plugTarget = null;
    if (renderer.joinFrom) endJoin();
    if (drag) {
      if (drag.live) store.cancelLive();
      releaseCapture(drag.pointerId);
      drag = null;
    }
    if (pan) {
      releaseCapture(pan.pointerId);
      pan = null;
    }
    pinch = null;
    pointers.clear();
  };

  const pinchGeometry = (): PinchState | null => {
    const [a, b] = Array.from(pointers.values());
    if (!a || !b) return null;
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    };
  };

  /** A second finger cancels the gesture in progress and switches to zoom plus pan. */
  const beginPinch = (): void => {
    click = null;
    renderer.plugTarget = null;
    if (renderer.joinFrom) endJoin();
    if (drag) {
      if (drag.live) store.endLive("moved");
      releaseCapture(drag.pointerId);
      drag = null;
    }
    if (pan) {
      releaseCapture(pan.pointerId);
      pan = null;
    }
    pinch = pinchGeometry();
  };

  const updatePinch = (): void => {
    const next = pinchGeometry();
    if (!pinch || !next) return;
    if (pinch.distance > 0 && next.distance > 0) {
      renderer.zoomBy(next.distance / pinch.distance, next.mid);
    }
    const view = store.view;
    store.setView({
      x: view.x + (next.mid.x - pinch.mid.x),
      y: view.y + (next.mid.y - pinch.mid.y),
      k: view.k,
    });
    pinch = next;
  };

  /* ---------------- gestori ---------------- */

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button === 2) return; // il tasto destro è servito dall'evento contextmenu

    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size >= 2) {
      beginPinch();
      return;
    }

    // an edit in progress is closed before acting on the sheet
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();

    // The double click is recognized here rather than through the browser's
    // `dblclick`: the sheet is redrawn between the two clicks, so `dblclick`
    // bubbles to the SVG and loses the element that was hit. The first
    // `pointerdown`, by contrast, still has the real element under it.
    const now = ev.timeStamp;
    const isSecondClick =
      ev.button === 0 &&
      now - lastClick.time < 400 &&
      Math.abs(ev.clientX - lastClick.x) < 6 &&
      Math.abs(ev.clientY - lastClick.y) < 6;
    lastClick = { time: now, x: ev.clientX, y: ev.clientY };
    if (isSecondClick && store.tool === "select") {
      lastClick.time = 0; // un terzo clic non riapre l'editor
      opts.onEdit?.(ev);
      return;
    }

    const world = renderer.screenToWorld(ev);
    const middleOrAlt = ev.button === 1 || (ev.button === 0 && ev.altKey);
    if (middleOrAlt) {
      ev.preventDefault(); // sopprime lo scorrimento automatico del tasto centrale
      pan = { pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY, vx: store.view.x, vy: store.view.y };
      svg.setPointerCapture(ev.pointerId);
      return;
    }
    if (ev.button !== 0) return;

    if (store.tool === "branch") {
      branchStep(world);
      return;
    }

    // Pressing one of the buttons that point a connector: an edit, taken before
    // anything else and leaving the selection alone. Choosing the way it is
    // already pointing puts it back to following its branch, so the same button
    // both sets and clears.
    const face = facingFromTarget(ev.target);
    if (face) {
      store.edit((doc) => {
        const node = findNode(doc, face.id);
        if (!node) return;
        if (node.facing === face.facing) delete node.facing;
        else node.facing = face.facing;
      }, "facing");
      return;
    }

    // A bend handle sits on top of the branch it belongs to and is only there
    // while that branch is selected, so it is looked for first and does not
    // change the selection: dragging one is an edit to the branch already in
    // hand, not the picking of something else.
    const handle = bendFromTarget(ev.target);
    if (handle) {
      const bend = findSegment(store.doc, handle.seg)?.points?.[handle.index];
      drag = {
        pointerId: ev.pointerId,
        kind: "bend",
        id: handle.seg,
        bend: handle.index,
        ox: 0,
        oy: 0,
        fx: bend?.x ?? world.x,
        fy: bend?.y ?? world.y,
        sx: ev.clientX,
        sy: ev.clientY,
        live: false,
      };
      svg.setPointerCapture(ev.pointerId);
      return;
    }

    // the handle of a CAN splice: a stub is pulled out of it, to be let go of over a connector
    const join = ev.target instanceof Element ? ev.target.closest('[data-ent="join"]') : null;
    if (join) {
      const id = join.getAttribute("data-id") ?? "";
      drag = {
        ...{ pointerId: ev.pointerId, kind: "join", id, ox: 0, oy: 0, fx: world.x, fy: world.y },
        ...{ sx: ev.clientX, sy: ev.clientY, live: false },
      };
      svg.setPointerCapture(ev.pointerId);
      return;
    }

    const target = selectionFromTarget(ev.target);
    if (!target) {
      store.select(null);
      click = { target: null, ev };
      pan = { pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY, vx: store.view.x, vy: store.view.y };
      svg.setPointerCapture(ev.pointerId);
      return;
    }

    // Ctrl gathers several nodes for the actions that need more than one, and
    // starts no drag: dragging a group would be a different feature, and doing
    // it by accident while collecting the group is worse than not having it.
    if (ev.ctrlKey || ev.metaKey) {
      store.toggle(target);
      return;
    }

    store.select(target);
    click = { target, ev };
    const base = { pointerId: ev.pointerId, id: target.id, sx: ev.clientX, sy: ev.clientY, live: false };
    if (target.type === "node") {
      const n = findNode(store.doc, target.id);
      if (n) drag = { ...base, kind: "node", ox: world.x - n.x, oy: world.y - n.y, fx: n.x, fy: n.y };
    } else if (target.type === "table") {
      const tb = findTable(store.doc, target.id);
      if (tb && !opts.picksUpPin?.(ev.target))
        drag = { ...base, kind: "table", ox: world.x - tb.x, oy: world.y - tb.y, fx: tb.x, fy: tb.y };
    } else if (target.type === "module") {
      const m = findModule(store.doc, target.id);
      if (m) drag = { ...base, kind: "module", ox: world.x - m.x, oy: world.y - m.y, fx: m.x, fy: m.y };
    } else if (target.type === "inline") {
      drag = { ...base, kind: "inline", ox: 0, oy: 0, fx: world.x, fy: world.y };
    }
    if (drag) svg.setPointerCapture(ev.pointerId);
  };

  /** What a stub would be joined to if it were let go of here: a connector, its table or a module. */
  const joinUnder = (ev: PointerEvent, splice: string): Selection | null => {
    // the pointer is captured, so the event itself always says the sheet
    const over = selectionFromTarget(document.elementFromPoint(ev.clientX, ev.clientY));
    if (over && over.id !== splice && over.type !== "segment" && over.type !== "inline") return over;
    const near = renderer.nodeNear(renderer.screenToWorld(ev), snapRadius());
    return near && near !== splice ? { type: "node", id: near } : null;
  };

  const applyDrag = (state: DragState, ev: PointerEvent, world: Point): void => {
    if (state.kind === "join") {
      const over = joinUnder(ev, state.id);
      renderer.joinFrom = state.id;
      renderer.branchPreviewTo = world;
      renderer.hoverNodeId = over?.type === "node" ? over.id : null;
      renderer.requestRedraw();
      return;
    }
    if (!state.live) {
      if (
        Math.abs(ev.clientX - state.sx) < DRAG_THRESHOLD_PX &&
        Math.abs(ev.clientY - state.sy) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      store.beginLive();
      state.live = true;
    }
    store.live((doc) => {
      if (state.kind === "node") {
        const n = findNode(doc, state.id);
        if (!n) return;
        const to = { x: world.x - state.ox, y: world.y - state.oy };
        // to scale, a branch has the length it says: the node swings and does not stretch it
        // a mated pair is dragged as one, and with Shift each half by itself
        const spot = { x: snap(to.x), y: snap(to.y) };
        if (doc.scale?.on) swingNode(doc, n.id, to, ev.shiftKey);
        else if (ev.shiftKey) Object.assign(n, spot);
        else moveNode(doc, n.id, spot);
        // In a square drawing the corner follows the hand: drag a connector
        // sideways and its cable comes out of it sideways. Until the movement
        // has a direction worth reading, nothing is aimed at all.
        const gone = Math.hypot(n.x - state.fx, n.y - state.fy);
        if (doc.square && gone > TURN_AFTER) {
          const sideways = Math.abs(n.x - state.fx) >= Math.abs(n.y - state.fy);
          faceNode(doc, n.id, sideways);
          if (n.mate && !ev.shiftKey) faceNode(doc, n.mate, sideways);
        }
      } else if (state.kind === "module") {
        moveModule(doc, state.id, { x: snap(world.x - state.ox), y: snap(world.y - state.oy) });
      } else if (state.kind === "bend") {
        const bend = findSegment(doc, state.id)?.points?.[state.bend ?? -1];
        if (!bend) return;
        bend.x = snap(world.x);
        bend.y = snap(world.y);
      } else if (state.kind === "table") {
        const tb = findTable(doc, state.id);
        if (!tb) return;
        tb.x = snap(world.x - state.ox);
        tb.y = snap(world.y - state.oy);
      } else {
        const inline = findInline(doc, state.id);
        const seg = inline ? findSegment(doc, inline.seg) : undefined;
        const path = seg ? segmentPath(doc, seg) : null;
        if (!inline || !path) return;
        inline.t = projectPolyline(path, world);
      }
    }, "move");
    if (state.kind === "node") {
      const over = plugUnder(state.id);
      renderer.plugTarget = over ? { place: over.place, fits: over.fit === "yes" } : null;
    }
  };

  /** The socket a connector being dragged is over. Judged by its middle, which is what the hand is on. */
  const plugUnder = (id: string): ReturnType<typeof socketNear> => {
    const node = findNode(store.doc, id);
    return node && !isLineSplice(node) ? socketNear(store.doc, id, node) : undefined;
  };

  /**
   * What a drop means for a module: a connector let go of over a socket goes into
   * it, and one pulled out of its socket is out. True when it went in, and has no
   * place of its own to be found.
   */
  const settlePlug = (id: string): boolean => {
    const over = plugUnder(id);
    const was = pluggedInto(store.doc, id);
    if (over?.fit === "yes") {
      store.live((doc) => void plugIn(doc, id, over.module.id, over.socket.id), "move");
      if (was?.socket !== over.socket) {
        opts.notify?.(t("toast.plugged", { name: nameOf(id), module: over.module.name }));
      }
      return true;
    }
    if (over) opts.notify?.(t("module.wrongType"));
    if (was) {
      store.live((doc) => void unplug(doc, id), "move");
      opts.notify?.(t("toast.unplugged", { name: nameOf(id), module: was.module.name }));
    }
    return false;
  };
  const nameOf = (id: string): string => findNode(store.doc, id)?.name || t("validate.nodeUnnamed");

  const updateHover = (ev: PointerEvent, world: Point): void => {
    if (store.tool === "branch") {
      setHover(renderer.nodeNear(world, snapRadius()));
      if (branchPrev) {
        renderer.branchPreviewTo = world;
        renderer.requestRedraw();
      }
      return;
    }
    const el = ev.target instanceof Element ? ev.target.closest('[data-ent="node"]') : null;
    setHover(el?.getAttribute("data-id") ?? null);
  };

  const onPointerMove = (ev: PointerEvent): void => {
    const tracked = pointers.get(ev.pointerId);
    if (tracked) {
      tracked.x = ev.clientX;
      tracked.y = ev.clientY;
    }
    if (pinch) {
      updatePinch();
      return;
    }
    if (pan) {
      if (ev.pointerId !== pan.pointerId) return;
      store.setView({
        x: pan.vx + (ev.clientX - pan.sx),
        y: pan.vy + (ev.clientY - pan.sy),
        k: store.view.k,
      });
      return;
    }
    const world = renderer.screenToWorld(ev);
    notePointer(world);
    if (drag) {
      if (ev.pointerId !== drag.pointerId) return;
      applyDrag(drag, ev, world);
      return;
    }
    updateHover(ev, world);
  };

  const endPointer = (ev: PointerEvent, aborted: boolean): void => {
    const held = click?.ev.pointerId === ev.pointerId ? click : null;
    if (held) click = null;
    const still =
      !!held &&
      Math.abs(ev.clientX - held.ev.clientX) < DRAG_THRESHOLD_PX &&
      Math.abs(ev.clientY - held.ev.clientY) < DRAG_THRESHOLD_PX;
    if (held && still && !aborted && !pinch) opts.onPick?.(held.target, held.ev);
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pan && pan.pointerId === ev.pointerId) pan = null;
    if (drag?.kind === "join" && drag.pointerId === ev.pointerId) {
      const { id, sx, sy } = drag;
      const moved = Math.hypot(ev.clientX - sx, ev.clientY - sy) >= DRAG_THRESHOLD_PX;
      const own: Selection = { type: "node", id };
      const over = aborted ? null : moved ? joinUnder(ev, id) : own;
      drag = null;
      endJoin();
      if (over) opts.onJoin?.(id, over);
    }
    if (drag && drag.pointerId === ev.pointerId) {
      renderer.plugTarget = null;
      if (drag.live) {
        if (aborted) store.cancelLive();
        else {
          // a drop on top of something is nudged to the nearest free place, in the same undo step
          const pluggedIn = drag.kind === "node" && settlePlug(drag.id);
          if (
            !pluggedIn &&
            // a CAN splice is on the bundle, and stays on it
            !(drag.kind === "node" && isLineSplice(findNode(store.doc, drag.id))) &&
            (drag.kind === "node" || drag.kind === "table" || drag.kind === "module") &&
            settleSheetDrop({ store, renderer }, drag.kind, drag.id, ev.shiftKey) === "far"
          )
            opts.notify?.(t("toast.dropFar"));
          store.endLive("moved");
        }
      }
      drag = null;
    }
    releaseCapture(ev.pointerId);
  };

  const onPointerUp = (ev: PointerEvent): void => endPointer(ev, false);
  const onPointerCancel = (ev: PointerEvent): void => endPointer(ev, true);

  const onPointerLeave = (): void => {
    if (drag || pan || pinch) return;
    notePointer(null);
    setHover(null);
    if (renderer.branchPreviewTo) {
      renderer.branchPreviewTo = null; // niente anteprima appesa fuori dal foglio
      renderer.requestRedraw();
    }
  };

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const unit = ev.deltaMode === 1 ? WHEEL_LINE_PX : ev.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    const factor = clamp(Math.pow(1.0015, -ev.deltaY * unit), 0.2, 5);
    renderer.zoomBy(factor, { x: ev.clientX, y: ev.clientY });
  };

  const onDoubleClick = (ev: MouseEvent): void => {
    if (store.tool === "branch") {
      store.setTool("select");
      return;
    }
    // the double click is how editing happens straight on the sheet
    opts.onEdit?.(ev);
  };

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
    if (store.tool === "branch") {
      store.setTool("select"); // il tasto destro chiude il disegno del ramo
      return;
    }
    const world = renderer.screenToWorld(ev);
    let target = selectionFromTarget(ev.target);
    if (!target || target.type === "segment") {
      // many elements sit along a branch: a nearby node is the one that was meant
      const nearId = renderer.nodeNear(world, snapRadius());
      if (nearId) target = { type: "node", id: nearId };
    }
    // right-clicking inside a group keeps the group: the menu is being opened
    // to act on it, and collapsing it to one element would undo the gathering
    // the user just did
    if (target && !store.isSelected(target)) store.select(target);
    opts.onContextMenu(target, world, ev);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (store.tool === "branch") store.setTool("select");
  };

  /* ---------------- strumento e suggerimento ---------------- */

  const syncTool = (): void => {
    const branching = store.tool === "branch";
    svg.classList.toggle("is-drawing", branching);
    hint.textContent = t(branching ? "hint.branch" : "hint.select");
  };

  const offTool = store.on("tool", ({ tool }) => {
    if (tool === "branch") startBranch();
    else finishBranch();
    syncTool();
    renderer.requestRedraw();
  });

  const offLoad = store.on("load", () => {
    branchPrev = null;
    branchNew = null;
    renderer.branchPreviewTo = null;
    setHover(null);
    cancelGestures();
  });

  const offLocale = onLocaleChange(syncTool);

  /* ---------------- collegamento ---------------- */

  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerCancel);
  svg.addEventListener("pointerleave", onPointerLeave);
  svg.addEventListener("wheel", onWheel, { passive: false });
  svg.addEventListener("dblclick", onDoubleClick);
  svg.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", cancelGestures);
  // capture is released during a pinch, so if a finger lifts outside the sheet
  // the event would never reach the SVG and the gesture would stay open
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerCancel);

  if (store.tool === "branch") startBranch();
  syncTool();

  return () => {
    svg.removeEventListener("pointerdown", onPointerDown);
    svg.removeEventListener("pointermove", onPointerMove);
    svg.removeEventListener("pointerup", onPointerUp);
    svg.removeEventListener("pointercancel", onPointerCancel);
    svg.removeEventListener("pointerleave", onPointerLeave);
    svg.removeEventListener("wheel", onWheel);
    svg.removeEventListener("dblclick", onDoubleClick);
    svg.removeEventListener("contextmenu", onContextMenu);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", cancelGestures);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerCancel);
    offTool();
    offLoad();
    offLocale();
    cancelGestures();
  };
}
