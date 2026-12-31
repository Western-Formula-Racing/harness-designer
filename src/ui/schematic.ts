/**
 * Interaction in the schematic view.
 *
 * Far less than the sheet allows, on purpose: the schematic is read, not
 * drawn. What can be done here is look (pan, zoom, pick a connector or a wire
 * to see what it is on the formboard) and move a box, which is the one thing
 * about the schematic that is a decision rather than a consequence.
 *
 * Everything picked goes through the ordinary selection, so the sheet lights up
 * without knowing this view exists. A wire is the exception: it is not an
 * element of the document (it is what two cavity tables say between them), so
 * it is held by the schematic renderer and read back by the sheet.
 */
import { cloneDoc } from "@/core/doc";
import { snapTo } from "@/core/geometry";
import { connectEnds, connectViaSplice, detailsConflict, disconnectWire, moveWireEnd } from "@/core/rewire";
import type { DetailsConflict, Prefer, RewireOutcome, WireOp } from "@/core/rewire";
import type { SplicePlacement } from "@/core/spliceplace";
import { findNet, netsAt } from "@/core/nets";
import { netOfPin } from "@/core/netview";
import type { Store } from "@/core/store";
import type { Point, Selection } from "@/core/types";
import { portOffset, targetAt, targetLabel } from "@/core/schematic";
import type { Schematic, SchemBox, SchemTarget, SchemWire } from "@/core/schematic";
import { setWireColor } from "@/core/wirecolor";
import { t } from "@/i18n";
import type { SchematicRenderer, SchemGhost } from "@/render/schematic";
import { openColorPicker } from "./colorpicker";
import { openMenu } from "./menu";
import { splitNotes } from "./splicepreview";
import { settleSchematicDrop } from "./separate";
import type { MenuItem } from "./menu";

/** Below this the movement was a click, not a drag. */
const DRAG_THRESHOLD_PX = 3;
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 400;

interface BoxDrag {
  pointerId: number;
  name: string;
  /** offset between pointer and box corner, in schematic coordinates */
  ox: number;
  oy: number;
  sx: number;
  sy: number;
  live: boolean;
}

/**
 * A wire in hand: picked up by an end that is already on a cavity (it moves),
 * or started from a cavity that has no wire (it is new). Either way the other
 * end is what has to be dropped on a cavity.
 */
interface WireDrag {
  pointerId: number;
  /** the point the line is drawn from: the end that stays, or the cavity it starts at */
  fixed: Point;
  sx: number;
  sy: number;
  live: boolean;
  /** the cavity last asked about and the answer, so the drawing is only asked when the pointer changes cavity */
  asked?: { key: string; ok: boolean };
  /** the cavity that was marked last, as the tables write it */
  over: string | null;
  /** somebody else has changed the drawing since, so that another may have come under the pointer */
  changed: boolean;
  /** what is being done, with the endpoints as the tables write them */
  op:
    | { kind: "move"; wire: SchemWire; moving: 0 | 1 }
    /** `right`: from the side of the box the line is drawn on */
    | { kind: "new"; from: string; right: boolean };
}

interface PanState {
  pointerId: number;
  sx: number;
  sy: number;
  vx: number;
  vy: number;
}

/** What a right click landed on, other than a wire. */
export type SchematicMenuTarget =
  | { kind: "background" }
  /** `hasTable`: the name has a cavity table, which a splice does not */
  | {
      kind: "box";
      name: string;
      nodeId?: string;
      hasTable?: boolean;
      /** net of the cavity that was hit, if it is on one */
      net?: string;
    };

export interface SchematicInteractionOptions {
  store: Store;
  schematic: SchematicRenderer;
  svg: SVGSVGElement;
  /** the wire in hand changed: the sheet has to light up, or stop */
  onFocusChange(): void;
  /** double click on a box: show the same connector on the sheet */
  onReveal?(selection: Selection): void;
  /** the right-click menu for the background and for a box; a wire's is built here */
  menuFor?(target: SchematicMenuTarget): MenuItem[];
  /** the list of cables to put a wire in, opened where its menu was */
  onCable?(wire: SchemWire, at: Point): void;
  /** whether a press here picks up what is on a pin, and not the box */
  picksUpPin?(target: EventTarget | null): boolean;
  /** something to tell the person: what was done, or why it could not be */
  notify?(message: string, kind: "info" | "error"): void;
  /**
   * The wire and the cavity it was dropped on describe it differently: which
   * details it takes, or a splice between them, or null to leave it undone.
   * `splice` is where that splice would go, when one can be put there.
   */
  askDetails?(conflict: DetailsConflict, splice?: SplicePlacement): Promise<Prefer | "splice" | null>;
}

/** The cavity, or the box without any, that the tables write like this. */
function targetNamed(model: Schematic, label: string): SchemTarget | null {
  for (const box of model.boxes) {
    if (!box.pins.length && box.id === label) return { box, pin: -1 };
    const pin = box.pins.findIndex((_, i) => targetLabel({ box, pin: i }) === label);
    if (pin >= 0) return { box, pin };
  }
  return null;
}

/** Where the line of a wire in hand is drawn from, or null when that end is not there any more. */
function fixedEnd(model: Schematic, op: WireDrag["op"]): Point | null {
  if (op.kind === "move") return op.wire.points[op.moving === 0 ? op.wire.points.length - 1 : 0] ?? null;
  const at = targetNamed(model, op.from);
  if (!at) return null;
  return { x: op.right ? at.box.x + at.box.w : at.box.x, y: at.box.y + portOffset(at.box, at.pin) };
}

export function attachSchematicInteraction(opts: SchematicInteractionOptions): () => void {
  const { store, schematic, svg } = opts;
  let drag: BoxDrag | null = null;
  let wireDrag: WireDrag | null = null;
  let pan: PanState | null = null;
  /** what is done with the pointer is about the drawing as it was when it went down */
  let letGo = (): void => {};
  /** somebody else has changed the drawing and the view still shows it as it was */
  let undrawn = false;
  let lastClick = { time: 0, x: 0, y: 0 };
  /** a press that puts out the lit net if it turns out to be a click */
  let putsOut: { pointerId: number; x: number; y: number } | null = null;

  const attrOf = (target: EventTarget | null, kind: string): string | null => {
    const el = target instanceof Element ? target.closest(`[data-sch="${kind}"]`) : null;
    return el?.getAttribute("data-id") ?? null;
  };
  /** Either a box or one of its cavity rows: both stand for the same connector. */
  const boxIdOf = (target: EventTarget | null): string | null =>
    attrOf(target, "pin") ?? attrOf(target, "box");

  /** What picking a box means to the rest of the application. */
  const selectionForBox = (box: SchemBox): Selection | null => {
    if (box.nodeId) return { type: "node", id: box.nodeId };
    return box.tableId ? { type: "table", id: box.tableId } : null;
  };

  const focusWire = (id: string | null): void => {
    // putting nothing in hand also puts out a net that was lit from elsewhere
    if (schematic.focusedWire === id && !(id === null && schematic.net)) return;
    schematic.focusedWire = id;
    schematic.requestRedraw();
    opts.onFocusChange();
  };

  /** Lets go of the wire in hand; a lit net only goes out on a click, so it can be panned along. */
  const putDown = (ev: PointerEvent): void => {
    if (!schematic.net) {
      focusWire(null);
      return;
    }
    putsOut = { pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY };
  };

  const releaseCapture = (pointerId: number): void => {
    try {
      if (svg.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
    } catch {
      // already released: harmless
    }
  };

  /** The two endpoints of a wire as the tables write them, in the order a move names them. */
  const endsOf = (wire: SchemWire): [string, string] => [wire.fromLabel, wire.toLabel];

  /** Does the drawing take this wire? Tried on a copy, so the answer is the real one. */
  const outcomeOf = (op: WireDrag["op"], to: string): RewireOutcome => {
    const copy = cloneDoc(store.doc);
    return op.kind === "move"
      ? moveWireEnd(copy, endsOf(op.wire), op.moving, to)
      : connectEnds(copy, op.from, to);
  };

  const clearGhost = (): void => {
    if (!schematic.ghost) return;
    schematic.ghost = null;
    schematic.requestRedraw();
  };

  /** Picks up a wire by one of its ends, or starts one from a free cavity. */
  const startWireDrag = (ev: PointerEvent): boolean => {
    if (ev.button !== 0 || !(ev.target instanceof Element)) return false;
    const model = schematic.model();

    const endEl = ev.target.closest('[data-sch="end"]');
    if (endEl) {
      const wire = model.wires.find((w) => w.id === endEl.getAttribute("data-wire"));
      const moving = endEl.getAttribute("data-end") === "1" ? 1 : 0;
      if (!wire) return false;
      const op = { kind: "move", wire, moving } as const;
      const fixed = fixedEnd(model, op);
      if (!fixed) return false;
      wireDrag = {
        pointerId: ev.pointerId,
        fixed,
        sx: ev.clientX,
        sy: ev.clientY,
        live: false,
        over: null,
        changed: false,
        op,
      };
      svg.setPointerCapture(ev.pointerId);
      return true;
    }

    const portEl = ev.target.closest('[data-sch="port"]');
    if (portEl) {
      const box = model.byName.get(portEl.getAttribute("data-id") ?? "");
      const pin = Number(portEl.getAttribute("data-pin"));
      const cavity = box?.pins[pin];
      // a cavity, or a box that has none and is joined to as a whole
      if (!box || (pin >= 0 ? !cavity : box.pins.length > 0)) return false;
      const right = portEl.getAttribute("data-x") !== "0";
      wireDrag = {
        pointerId: ev.pointerId,
        fixed: { x: right ? box.x + box.w : box.x, y: box.y + portOffset(box, pin) },
        sx: ev.clientX,
        sy: ev.clientY,
        live: false,
        over: null,
        changed: false,
        op: { kind: "new", from: cavity ? `${box.id}.${cavity.cavity}` : box.id, right },
      };
      svg.setPointerCapture(ev.pointerId);
      return true;
    }
    return false;
  };

  /** The mark on the cavity the wire in hand would go to, and whether that would take it. */
  const markOn = (d: WireDrag, target: SchemTarget | null): SchemGhost["hot"] => {
    d.over = target && targetLabel(target);
    if (!target || d.over === null) return null;
    // asked of the drawing itself, on a copy, so the colour says what a drop would really do;
    // the answer only changes with the cavity, so it is asked once for each one the pointer enters
    if (d.asked?.key !== d.over) d.asked = { key: d.over, ok: outcomeOf(d.op, d.over).ok };
    return { box: target.box.id, pin: target.pin, ok: d.asked.ok };
  };

  /** Follows the wire in hand: the line, and whether the cavity under it would take it. */
  const moveWireDrag = (ev: PointerEvent, d: WireDrag): void => {
    // what is under the pointer is not yet what is on the screen
    if (undrawn) return;
    if (!d.live) {
      if (
        Math.abs(ev.clientX - d.sx) < DRAG_THRESHOLD_PX &&
        Math.abs(ev.clientY - d.sy) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      d.live = true;
      focusWire(d.op.kind === "move" ? d.op.wire.id : null);
    }
    const at = schematic.screenToWorld(ev);
    d.changed = false;
    schematic.ghost = { from: d.fixed, to: at, hot: markOn(d, targetAt(schematic.model(), at)) };
    schematic.requestRedraw();
  };

  /**
   * After somebody else has changed the drawing: the wire in hand still goes
   * between the ends it had and the cavity that was marked, wherever they are
   * drawn by now. False when one of them is not there any more.
   */
  const keepWireDrag = (d: WireDrag): boolean => {
    const model = schematic.model();
    const { op } = d;
    if (op.kind === "move") {
      const wire = model.wires.find((w) => w.id === op.wire.id);
      if (!wire) return false;
      d.op = { ...op, wire };
    }
    const fixed = fixedEnd(model, d.op);
    const target = d.over === null ? null : targetNamed(model, d.over);
    if (!fixed || (d.over !== null && !target)) return false;
    d.fixed = fixed;
    d.changed = true;
    delete d.asked;
    if (schematic.ghost) schematic.ghost = { ...schematic.ghost, from: fixed, hot: markOn(d, target) };
    return true;
  };

  /** Drops the wire: on a cavity it is written into the tables, anywhere else it is let go. */
  const dropWire = (ev: PointerEvent, d: WireDrag): void => {
    clearGhost();
    if (!d.live) {
      // never moved: a click on the end of a wire is a click on the wire
      if (d.op.kind === "move") focusWire(d.op.wire.id);
      return;
    }
    if (!d.changed) {
      const target = targetAt(schematic.model(), schematic.screenToWorld(ev));
      d.over = target && targetLabel(target);
    }
    const to = d.over;
    if (to === null) return;
    // let go on the cavity it started from: nothing was asked, so nothing is said
    if (d.op.kind === "new" && to === d.op.from) return;
    const op: WireOp =
      d.op.kind === "move"
        ? { kind: "move", ends: endsOf(d.op.wire), moving: d.op.moving }
        : { kind: "new", from: d.op.from };

    // the drawing is asked first, on a copy: a drop it would refuse is not worth a question
    const outcome = outcomeOf(d.op, to);
    const inConflict = (): DetailsConflict | null => detailsConflict(store.doc, op, to);
    const conflict = outcome.ok && opts.askDetails ? inConflict() : null;
    if (!conflict) {
      commitWire(op, to);
      return;
    }
    const spliced = (): SplicePlacement | undefined => connectViaSplice(cloneDoc(store.doc), op, to).splice;
    const splice = spliced();
    const asked = JSON.stringify([conflict, splice]);
    void opts.askDetails?.(conflict, splice).then((choice) => {
      if (!choice) return;
      // where the splice would go only counts for who chose the splice
      const now = [inConflict(), choice === "splice" ? spliced() : splice];
      if (JSON.stringify(now) === asked) commitWire(op, to, choice);
      else opts.notify?.(t("toast.drawingChanged"), "error");
    });
  };

  /** Writes the wire into the tables, and says what came of it. */
  const commitWire = (op: WireOp, to: string, choice?: Prefer | "splice"): void => {
    let outcome = { ok: false, reason: "no-end" } as RewireOutcome & { splice?: SplicePlacement };
    const prefer = choice === "splice" ? undefined : choice;
    store.edit((doc) => {
      if (choice === "splice") outcome = connectViaSplice(doc, op, to);
      else if (op.kind === "move") outcome = moveWireEnd(doc, op.ends, op.moving, to, prefer);
      else outcome = connectEnds(doc, op.from, to, prefer);
    }, "rewire");
    if (store.refused) return;

    if (!outcome.ok) {
      if (outcome.reason === "unchanged") return;
      const other = outcome.reason === "occupied" ? outcome.other : "";
      const taken = outcome.reason === "occupied" ? outcome.at : undefined;
      opts.notify?.(t(`toast.rewire.${outcome.reason}`, { to: taken ?? to, other }), "error");
      return;
    }
    if (outcome.unmeasured) opts.notify?.(t("toast.lengthDropped"), "info");
    const kept = op.kind === "move" ? op.ends[op.moving === 0 ? 1 : 0] : op.from;
    if (outcome.splice) {
      focusWire(null);
      const said = [t("toast.rewire.splice", { from: kept, to, splice: outcome.splice.name })];
      said.push(...splitNotes(t, [outcome.splice]));
      opts.notify?.(said.join(". "), "info");
      return;
    }
    const made = schematic
      .model()
      .wires.find(
        (w) => (w.fromLabel === kept && w.toLabel === to) || (w.fromLabel === to && w.toLabel === kept),
      );
    focusWire(made?.id ?? null);
    const joined = netsAt(store.doc, kept);
    if (joined.length > 1) {
      opts.notify?.(t("toast.netsJoined", { list: joined.join(" + ") }), "error");
      return;
    }
    opts.notify?.(
      t(op.kind === "move" ? "toast.rewire.moved" : "toast.rewire.made", { from: kept, to }),
      "info",
    );
  };

  const onPointerDown = (ev: PointerEvent): void => {
    // a press on what was drawn before somebody else's change could be on another pin by now
    if (undrawn || (ev.button !== 0 && ev.button !== 1)) return;
    letGo();
    letGo = store.hold();
    if (startWireDrag(ev)) return;
    const at = schematic.screenToWorld(ev);

    const now = ev.timeStamp;
    const second =
      ev.button === 0 &&
      now - lastClick.time < 400 &&
      Math.abs(ev.clientX - lastClick.x) < 6 &&
      Math.abs(ev.clientY - lastClick.y) < 6;
    lastClick = { time: now, x: ev.clientX, y: ev.clientY };

    const wireId = ev.button === 0 ? attrOf(ev.target, "wire") : null;
    const boxId = boxIdOf(ev.target);
    const box = boxId ? schematic.model().byName.get(boxId) : null;

    if (box && ev.button === 0) {
      const selection = selectionForBox(box);
      store.select(selection);
      putDown(ev);
      if (second) {
        lastClick.time = 0;
        if (selection) opts.onReveal?.(selection);
        return;
      }
      if (opts.picksUpPin?.(ev.target)) return;
      drag = {
        pointerId: ev.pointerId,
        name: box.id,
        ox: at.x - box.x,
        oy: at.y - box.y,
        sx: ev.clientX,
        sy: ev.clientY,
        live: false,
      };
      svg.setPointerCapture(ev.pointerId);
      return;
    }

    if (wireId) {
      // a wire is not an element of the document, so nothing else can be
      // selected while one is in hand: the two picks would light up two
      // different things on the sheet at once
      store.select(null);
      focusWire(schematic.focusedWire === wireId ? null : wireId);
      return;
    }

    if (ev.button === 0) {
      store.select(null);
      putDown(ev);
    }
    pan = { pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ...startPan(schematic) };
    svg.setPointerCapture(ev.pointerId);
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (wireDrag && wireDrag.pointerId === ev.pointerId) {
      moveWireDrag(ev, wireDrag);
      return;
    }
    if (pan && pan.pointerId === ev.pointerId) {
      schematic.setPan(pan.vx + (ev.clientX - pan.sx), pan.vy + (ev.clientY - pan.sy));
      return;
    }
    if (!drag || drag.pointerId !== ev.pointerId) return;

    if (!drag.live) {
      if (
        Math.abs(ev.clientX - drag.sx) < DRAG_THRESHOLD_PX &&
        Math.abs(ev.clientY - drag.sy) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      store.beginLive();
      drag.live = true;
    }

    const at = schematic.screenToWorld(ev);
    const name = drag.name;
    const x = snapTo(at.x - drag.ox, store.snapEnabled);
    const y = snapTo(at.y - drag.oy, store.snapEnabled);
    store.live((doc) => {
      const placed: Record<string, Point> = doc.schematic ?? (doc.schematic = {});
      placed[name] = { x, y };
    }, "schematic");
  };

  const endPointer = (ev: PointerEvent, aborted: boolean): void => {
    if (putsOut?.pointerId === ev.pointerId) {
      const from = putsOut;
      putsOut = null;
      const still =
        Math.abs(ev.clientX - from.x) < DRAG_THRESHOLD_PX &&
        Math.abs(ev.clientY - from.y) < DRAG_THRESHOLD_PX;
      if (still && !aborted) focusWire(null);
    }
    if (wireDrag && wireDrag.pointerId === ev.pointerId) {
      const held = wireDrag;
      wireDrag = null;
      if (aborted) clearGhost();
      else dropWire(ev, held);
    }
    if (pan && pan.pointerId === ev.pointerId) pan = null;
    if (drag && drag.pointerId === ev.pointerId) {
      if (drag.live) {
        if (aborted) store.cancelLive();
        else {
          // dropped on another box: it goes to the nearest place that is free, in the same undo step
          settleSchematicDrop({ store }, drag.name);
          store.endLive("schematic");
        }
      }
      drag = null;
    }
    letGo();
    releaseCapture(ev.pointerId);
  };

  /**
   * Right click on a wire: what can be done to it is the colour, which is the
   * one thing about a wire this view can change. The colour lives in the cavity
   * table at each end, so that is where it is written.
   */
  const setColor = (wire: SchemWire, value: string): void => {
    let cells = 0;
    store.edit((doc) => {
      cells = setWireColor(doc, [wire.fromLabel, wire.toLabel], value);
    }, "wire-color");
    if (store.refused) return;
    // the cells are counted whether or not they changed: picking the colour a wire has is not an error
    if (!cells && value) opts.notify?.(t("toast.wireColorNone"), "error");
  };

  /** Takes the wire out of the tables at both ends; one undo step. */
  const deleteWire = (wire: SchemWire): void => {
    let cleared = 0;
    store.edit((doc) => {
      cleared = disconnectWire(doc, endsOf(wire));
    }, "delete-wire");
    if (store.refused) return;
    focusWire(null);
    if (!cleared) {
      opts.notify?.(t("toast.wireDeleteNone"), "error");
      return;
    }
    opts.notify?.(t("toast.wireDeleted", { from: wire.fromLabel, to: wire.toLabel }), "info");
  };

  /** Right click on a box or on the background: what the application offers there. */
  const otherMenu = (ev: MouseEvent): void => {
    const boxId = boxIdOf(ev.target);
    const box = boxId ? schematic.model().byName.get(boxId) : undefined;
    const pinEl = ev.target instanceof Element ? ev.target.closest('[data-sch="pin"]') : null;
    const pinNet =
      box && pinEl ? netOfPin(schematic.model(), box.id, Number(pinEl.getAttribute("data-pin"))) : "";
    const items = opts.menuFor?.(
      box
        ? {
            kind: "box",
            name: box.id,
            ...(box.nodeId ? { nodeId: box.nodeId } : {}),
            ...(box.tableId ? { hasTable: true } : {}),
            ...(pinNet ? { net: pinNet } : {}),
          }
        : { kind: "background" },
    );
    if (!items?.length) return;
    ev.preventDefault();
    focusWire(null);
    // what the menu is about stays picked, so it is clear which one it is
    store.select(box ? selectionForBox(box) : null);
    openMenu(ev.clientX, ev.clientY, items);
  };

  const onContextMenu = (ev: MouseEvent): void => {
    if (undrawn) {
      ev.preventDefault();
      return;
    }
    const wireId = attrOf(ev.target, "wire");
    if (!wireId) {
      otherMenu(ev);
      return;
    }
    const wire = schematic.model().wires.find((w) => w.id === wireId);
    if (!wire) return;
    ev.preventDefault();
    // the wire the menu is about stays lit, so it is clear which one it is
    store.select(null);
    focusWire(wire.id);
    const netColor = findNet(store.doc, wire.net)?.color ?? "";
    openMenu(ev.clientX, ev.clientY, [
      { header: `${wire.fromLabel} → ${wire.toLabel}` },
      {
        label: t("menu.wireColor"),
        run: () => openColorPicker({ value: wire.color, onPick: (value) => setColor(wire, value) }),
      },
      // on a net, a wire with no colour of its own has the net's
      {
        label: netColor ? t("menu.netColor", { color: netColor }) : t("menu.wireColorClear"),
        disabled: netColor ? wire.color === netColor : wire.color.trim() === "",
        run: () => setColor(wire, ""),
      },
      ...(opts.onCable
        ? [
            {
              label: wire.cable ? t("menu.cableIs", { name: wire.cable }) : t("menu.cable"),
              run: () => opts.onCable?.(wire, { x: ev.clientX, y: ev.clientY }),
            },
          ]
        : []),
      { separator: true },
      { label: t("menu.wireDelete"), shortcut: "Del", danger: true, run: () => deleteWire(wire) },
    ]);
  };

  const onPointerUp = (ev: PointerEvent): void => endPointer(ev, false);
  const onPointerCancel = (ev: PointerEvent): void => endPointer(ev, true);

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const unit = ev.deltaMode === 1 ? WHEEL_LINE_PX : ev.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    const factor = Math.min(5, Math.max(0.2, Math.pow(1.0015, -ev.deltaY * unit)));
    schematic.zoomBy(factor, { x: ev.clientX, y: ev.clientY });
  };

  const cancelGestures = (): void => {
    putsOut = null;
    if (drag?.live) store.cancelLive();
    drag = null;
    pan = null;
    if (wireDrag) clearGhost();
    wireDrag = null;
    letGo();
  };
  // Escape puts a wire in hand back where it was
  // Delete takes out the wire in hand. A wire is not a selection, so the
  // sheet's own Delete has nothing to act on while one is picked; this does,
  // but only while the schematic is on screen and nobody is typing
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && wireDrag) {
      cancelGestures();
      return;
    }
    if (ev.key !== "Delete" && ev.key !== "Backspace") return;
    const id = schematic.focusedWire;
    if (!id || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (svg.getBoundingClientRect().width === 0) return;
    const field =
      ev.target instanceof HTMLElement
        ? ev.target.closest("input, textarea, select, [contenteditable]")
        : null;
    if (field) return;
    const wire = schematic.model().wires.find((w) => w.id === id);
    if (!wire) return;
    ev.preventDefault();
    deleteWire(wire);
  };

  const offDoc = store.on("doc", ({ reason }) => {
    if (reason !== "outside") return;
    undrawn = true;
    schematic.requestRedraw();
    // asked for after the drawing of the view, so it comes after it in the same frame
    requestAnimationFrame(() => (undrawn = false));
    const lost = (wireDrag && !keepWireDrag(wireDrag)) || (drag && !schematic.model().byName.has(drag.name));
    if (!lost) return;
    const live = wireDrag?.live || drag?.live;
    cancelGestures();
    if (live) opts.notify?.(t("toast.drawingMoved"), "error");
  });

  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerCancel);
  svg.addEventListener("contextmenu", onContextMenu);
  svg.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("blur", cancelGestures);
  window.addEventListener("keydown", onKeyDown);
  document.addEventListener("pointerup", onPointerUp);

  return () => {
    offDoc();
    window.removeEventListener("keydown", onKeyDown);
    svg.removeEventListener("pointerdown", onPointerDown);
    svg.removeEventListener("pointermove", onPointerMove);
    svg.removeEventListener("pointerup", onPointerUp);
    svg.removeEventListener("pointercancel", onPointerCancel);
    svg.removeEventListener("contextmenu", onContextMenu);
    svg.removeEventListener("wheel", onWheel);
    window.removeEventListener("blur", cancelGestures);
    document.removeEventListener("pointerup", onPointerUp);
    cancelGestures();
  };
}

const startPan = (schematic: SchematicRenderer): { vx: number; vy: number } => {
  const at = schematic.pan();
  return { vx: at.x, vy: at.y };
};
