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
import { canPickUpPin, movePin, pinContentName } from "@/core/movepin";
import type { MovedPin } from "@/core/movepin";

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

/** Whether pressing here picks up a pin, so that the view does not start a drag of its own. */
export const picksUpPin = (app: AppContext, spot: PinSpot | null): boolean => {
  const table = spot && findTable(app.doc, spot.table);
  return !!table && canPickUpPin(app.doc, table, spot.pin);
};

export function attachPinDrag(app: AppContext, host: HTMLElement | SVGElement, opts: PinDragOptions): void {
  const { t } = app;
  let held: { pointerId: number; from: PinSpot; name: string; x: number; y: number; live: boolean } | null =
    null;
  let target: PinSpot | null = null;
  let at = { x: 0, y: 0 };
  let frame = 0;
  let marker: HTMLElement | null = null;
  let label: HTMLElement | null = null;

  const stop = (): void => {
    held = null;
    target = null;
    cancelAnimationFrame(frame);
    marker?.remove();
    label?.remove();
    marker = label = null;
    document.documentElement.classList.remove("is-pin-dragging");
  };

  const overlay = (className: string): HTMLElement => {
    const node = document.createElement("div");
    node.className = className;
    document.body.append(node);
    return node;
  };

  const show = (): void => {
    if (!held || !marker || !label) return;
    const el = document.elementFromPoint(at.x, at.y);
    const spot = el && host.contains(el) ? opts.spotOf(el) : null;
    target = spot?.table === held.from.table ? spot : null;
    const elsewhere = !!spot && !target;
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
    label.textContent = elsewhere
      ? t("pindrag.sameConnector")
      : target
        ? t("pindrag.to", { name: held.name, pin: target.pin })
        : held.name;
    label.classList.toggle("is-refused", elsewhere);
    label.style.left = `${at.x + 14}px`;
    label.style.top = `${at.y + 14}px`;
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
    const name = pinContentName(table, from.pin) || t("connector.pin", { pin: from.pin });
    held = { pointerId: ev.pointerId, from, name, x: ev.clientX, y: ev.clientY, live: false };
  };

  const onMove = (ev: PointerEvent): void => {
    if (!held || held.pointerId !== ev.pointerId) return;
    // let go of outside the window, where nobody told us
    if (!ev.buttons) {
      stop();
      return;
    }
    at = { x: ev.clientX, y: ev.clientY };
    if (held.live) return;
    if (Math.abs(at.x - held.x) < DRAG_THRESHOLD_PX && Math.abs(at.y - held.y) < DRAG_THRESHOLD_PX) return;
    held.live = true;
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("is-pin-dragging");
    marker = overlay("pindrag__marker");
    label = overlay("pindrag__label");
    follow();
  };

  const onUp = (ev: PointerEvent): void => {
    if (!held || held.pointerId !== ev.pointerId) return;
    if (held.live) {
      at = { x: ev.clientX, y: ev.clientY };
      show();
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
    if (!done) return;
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
}
