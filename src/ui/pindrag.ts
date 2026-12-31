/**
 * Dragging what is on a pin to another pin of the same connector.
 *
 * The same gesture in the three views, so there is one of it: each view only
 * says which pin is under an element. What is shown while dragging is laid over
 * the page rather than drawn in the view, because the views are redrawn whole
 * and would take it with them.
 */
import type { AppContext } from "@/app/context";
import { findTable } from "@/core/doc";
import { cell, isCavityTable, tableColumns } from "@/core/cavity";
import { canPickUpPin, movePin, pinContent, pinContentName, previewPinMove } from "@/core/movepin";
import type { MovedPin } from "@/core/movepin";
import { columnsThatFit, fitMovePreview, spokenMove } from "./pinmovepreview";

/** A pin somewhere on screen, and the elements it is shown by. */
export interface PinSpot {
  table: string;
  pin: string;
  shownBy: Element[];
}

export interface PinDragOptions {
  /** the pin an element belongs to */
  spotOf(el: Element): PinSpot | null;
  /** whether the view takes the gesture just now */
  enabled?(): boolean;
  /** a finger scrolls this view, so only a mouse or a pen drags */
  scrolls?: boolean;
  /** the pin has been moved */
  onMoved?(table: string, pin: string): void;
}

const DRAG_THRESHOLD_PX = 3;
/** Reasons the store redraws for with the document as it was. */
const UNCHANGED: ReadonlySet<string> = new Set(["view", "selection", "tool"]);
const LABEL_OFFSET_PX = 14;
const SCREEN_MARGIN_PX = 8;
/** How near the edge of a view that scrolls the pointer makes it scroll. */
const EDGE_PX = 48;

/** The pin of a row or of a picture, in the sheet and in the table view, which mark them alike. */
export function tablePin(app: AppContext, el: Element): PinSpot | null {
  const hit = el.closest<HTMLElement | SVGElement>("[data-pin], [data-row]");
  const table = hit?.dataset["ent"] === "table" ? findTable(app.doc, hit.dataset["id"] ?? "") : undefined;
  if (!hit || !table || !isCavityTable(table)) return null;
  const own = hit.dataset["pin"];
  if (own) return { table: table.id, pin: own, shownBy: [hit] };
  const row = Number(hit.dataset["row"]);
  const pin = row >= 0 ? cell(table.rows[row] ?? [], tableColumns(table).cavity) : "";
  if (!pin) return null;
  const cells = `[data-id="${CSS.escape(table.id)}"][data-row="${row}"]`;
  const host = hit.closest("svg, table");
  return { table: table.id, pin, shownBy: [...(host?.querySelectorAll(cells) ?? [hit])] };
}

/** Beside the pointer, on whichever side has room, and never past the edge of the screen. */
export function besidePointer(at: number, size: number, screen: number): number {
  const after = at + LABEL_OFFSET_PX;
  const fits = after + size + SCREEN_MARGIN_PX <= screen;
  return Math.max(SCREEN_MARGIN_PX, fits ? after : at - LABEL_OFFSET_PX - size);
}

/** Whether pressing here picks up a pin, so that the view does not start a drag of its own. */
export const picksUpPin = (app: AppContext, spot: PinSpot | null): boolean => {
  const table = spot && findTable(app.doc, spot.table);
  return !!table && canPickUpPin(app.doc, table, spot.pin);
};

export function attachPinDrag(app: AppContext, host: HTMLElement | SVGElement, opts: PinDragOptions): void {
  const { t } = app;
  let held: {
    pointerId: number;
    from: PinSpot;
    name: string;
    /** what was on the pin when it was picked up */
    content: string;
    x: number;
    y: number;
    live: boolean;
    letGo: () => void;
  } | null = null;
  let target: PinSpot | null = null;
  /**
   * Somebody else has changed the drawing since the target was marked, and the
   * pointer has or has not moved since. A hand that is still means the pin it
   * was on, and not the one that has come under it.
   */
  let changed: "no" | "still" | "moved" = "no";
  let at = { x: 0, y: 0 };
  let frame = 0;
  let marker: HTMLElement | null = null;
  let label: HTMLElement | null = null;
  /** the label for a screen reader */
  let status: HTMLElement | null = null;
  /** what the label is about, so that it is only worked out again when that changes */
  let described: string | null = null;
  let labelSize = { width: 0, height: 0 };

  const stop = (): void => {
    held?.letGo();
    held = null;
    target = null;
    cancelAnimationFrame(frame);
    marker?.remove();
    label?.remove();
    status?.remove();
    marker = label = status = null;
    described = null;
    document.documentElement.classList.remove("is-pin-dragging");
  };

  const overlay = (className: string): HTMLElement => {
    const node = document.createElement("div");
    node.className = className;
    document.body.append(node);
    return node;
  };

  const describe = (elsewhere: boolean): void => {
    const about = elsewhere ? "elsewhere" : `pin ${target?.pin ?? ""}`;
    if (!held || !label || !status || about === described) return;
    described = about;
    const plan = target && previewPinMove(app.doc, held.from.table, held.from.pin, target.pin);
    const box = label;
    if (plan) {
      const fits = (): boolean => box.scrollHeight <= box.clientHeight;
      fitMovePreview(box, plan, t, columnsThatFit(window.innerWidth), fits);
    } else {
      box.textContent = elsewhere ? t("pindrag.sameConnector") : held.name;
      box.classList.remove("is-wide");
    }
    status.textContent = plan ? spokenMove(plan, t) : box.textContent;
    label.classList.toggle("is-refused", elsewhere);
    labelSize = { width: label.offsetWidth, height: label.offsetHeight };
  };

  /** A pin after the view was drawn again. One that is not to be seen any more is shown by nothing. */
  const shownAgain = (spot: PinSpot): PinSpot => {
    if (spot.shownBy.every((el) => el.isConnected)) return spot;
    for (const el of host.querySelectorAll("[data-pin], [data-row]")) {
      const now = opts.spotOf(el);
      if (now?.table === spot.table && now.pin === spot.pin) return now;
    }
    return { ...spot, shownBy: [] };
  };

  const show = (): void => {
    if (!held || !marker || !label) return;
    let elsewhere = false;
    if (changed === "still") target = target && shownAgain(target);
    else {
      const el = document.elementFromPoint(at.x, at.y);
      const spot = el && host.contains(el) ? opts.spotOf(el) : null;
      target = spot?.table === held.from.table ? spot : null;
      elsewhere = !!spot && !target;
      changed = "no";
    }
    const boxes = target?.shownBy.map((node) => node.getBoundingClientRect()) ?? [];
    marker.hidden = !boxes.length;
    if (boxes.length) {
      const left = Math.min(...boxes.map((b) => b.left));
      const top = Math.min(...boxes.map((b) => b.top));
      marker.style.left = `${left}px`;
      marker.style.top = `${top}px`;
      marker.style.width = `${Math.max(...boxes.map((b) => b.right)) - left}px`;
      marker.style.height = `${Math.max(...boxes.map((b) => b.bottom)) - top}px`;
    }
    describe(elsewhere);
    label.style.left = `${besidePointer(at.x, labelSize.width, window.innerWidth)}px`;
    label.style.top = `${besidePointer(at.y, labelSize.height, window.innerHeight)}px`;
  };

  /** Follows the view as well as the pointer: it scrolls, zooms and is redrawn under a hand that is still. */
  const follow = (): void => {
    if (!held?.live) return;
    if (opts.scrolls) {
      const box = host.getBoundingClientRect();
      const over = at.y - (box.bottom - EDGE_PX);
      const under = box.top + EDGE_PX - at.y;
      if (over > 0) host.scrollTop += Math.min(over, EDGE_PX) / 4;
      else if (under > 0) host.scrollTop -= Math.min(under, EDGE_PX) / 4;
    }
    show();
    frame = requestAnimationFrame(follow);
  };

  const onDown = (ev: PointerEvent): void => {
    if (held) {
      // a second finger is a pinch
      stop();
      return;
    }
    if (ev.button !== 0 || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (!ev.isPrimary || (opts.scrolls && ev.pointerType === "touch")) return;
    if (opts.enabled && !opts.enabled()) return;
    const from = ev.target instanceof Element ? opts.spotOf(ev.target) : null;
    const table = from && findTable(app.doc, from.table);
    if (!table || !picksUpPin(app, from)) return;
    held = {
      pointerId: ev.pointerId,
      from,
      name: pinContentName(table, from.pin) || t("connector.pin", { pin: from.pin }),
      content: pinContent(app.doc, table, from.pin),
      x: ev.clientX,
      y: ev.clientY,
      live: false,
      letGo: app.store.hold(),
    };
  };

  const onMove = (ev: PointerEvent): void => {
    if (!held || held.pointerId !== ev.pointerId) return;
    // let go of outside the window, where nobody told us
    if (!ev.buttons) {
      stop();
      return;
    }
    at = { x: ev.clientX, y: ev.clientY };
    if (changed === "still") changed = "moved";
    if (held.live) return;
    if (Math.abs(at.x - held.x) < DRAG_THRESHOLD_PX && Math.abs(at.y - held.y) < DRAG_THRESHOLD_PX) return;
    held.live = true;
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("is-pin-dragging");
    marker = overlay("pindrag__marker");
    label = overlay("pindrag__label");
    label.setAttribute("aria-hidden", "true");
    status = overlay("pindrag__status");
    status.setAttribute("role", "status");
    follow();
  };

  const onUp = (ev: PointerEvent): void => {
    if (!held || held.pointerId !== ev.pointerId) return;
    if (held.live) {
      at = { x: ev.clientX, y: ev.clientY };
      // until the view has marked another pin after a change, the last one marked is the one that is meant
      if (changed === "no") show();
    }
    const { from, name, live } = held;
    const to = live ? target : null;
    stop();
    if (!to || to.pin === from.pin) return;
    let moved: MovedPin | null = null;
    app.store.edit((doc) => {
      moved = movePin(doc, from.table, from.pin, to.pin);
    }, "move-pin");
    const done = moved as MovedPin | null;
    if (!done || app.store.refused) return;
    opts.onMoved?.(from.table, to.pin);
    app.toast.show(
      done.mate
        ? t("toast.pinMovedMate", { name, pin: to.pin, mate: done.mate })
        : t("toast.pinMoved", { name, pin: to.pin }),
    );
  };

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || !held?.live) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    stop();
  };

  host.addEventListener("pointerdown", onDown as EventListener);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", stop);
  window.addEventListener("blur", stop);
  window.addEventListener("keydown", onKey, true);
  app.store.on("load", stop);
  app.store.on("doc", ({ reason }) => {
    if (!held || UNCHANGED.has(reason)) return;
    described = null;
    // an undo or an edit may leave something else on the pin than what was picked up
    const table = findTable(app.doc, held.from.table);
    const same = !!table && pinContent(app.doc, table, held.from.pin) === held.content;
    if (reason !== "outside") {
      if (!same) stop();
      return;
    }
    changed = "still";
    const { cavity } = table ? tableColumns(table) : {};
    const to = target;
    if (same && (!to || table.rows.some((row) => cell(row, cavity) === to.pin))) return;
    const { live } = held;
    stop();
    if (live) app.toast.error(t("toast.drawingMoved"));
  });
}
