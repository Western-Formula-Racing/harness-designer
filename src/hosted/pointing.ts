/** Tells the others where the pointer of this window is. */
import type { Point } from "@/core/types";
import { onViewModeChange } from "@/ui/viewmode";
import type { Place, SheetView } from "./where";

export interface PointingOptions {
  sheets: readonly SheetView[];
  /** null when it is over neither drawing, or has not moved for a while */
  say(place: Place | null): void;
}

/** The server passes it on no more often than this. */
const APART_MS = 100;
/** After this long it shows where a mouse was left, and not where somebody is looking. */
const STILL_MS = 10_000;

/** First to hear of everything, also of what a handler stops, and never in the way of it. */
const LISTEN = { capture: true, passive: true } as const;

/** Short to send, and at the largest zoom, which is 4, still exact to a fiftieth of a pixel. */
const rounded = (value: number): number => Math.round(value * 100) / 100;

/** The place in the drawing that is at this point of the screen. It measures the page. */
function placeAt({ x, y }: Point, sheets: readonly SheetView[]): Place | null {
  // a drag is heard of outside of the window too
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null;
  for (const one of sheets) {
    const { left, top, width, height } = one.area();
    // one without a size has no point in it
    if (x < left || y < top || x >= left + width || y >= top + height) continue;
    const view = one.viewport();
    return {
      sheet: one.sheet,
      x: rounded((x - left - view.x) / view.k),
      y: rounded((y - top - view.y) / view.k),
    };
  }
  return null;
}

/**
 * Over a panel or a dialog it is about that, and not about what they cover. A menu is about what it was opened on, and
 * a drag, which goes on being heard of from the drawing, about where in the drawing it goes.
 */
const onWindow = (target: EventTarget | null): boolean =>
  !!(target as Partial<Element> | null)?.closest?.(".panel, .backdrop");

const same = (a: Place | null, b: Place | null): boolean =>
  a?.sheet === b?.sheet && a?.x === b?.x && a?.y === b?.y;

/** Returns what stops it. */
export function followPointer({ sheets, say }: PointingOptions): () => void {
  /** on the screen, null when it is not over the drawings */
  let at: Point | null = null;
  let said: Place | null = null;
  let looked = -Infinity;
  let next: ReturnType<typeof setTimeout> | undefined;
  let still: ReturnType<typeof setTimeout> | undefined;

  const rest = (): void => {
    clearTimeout(next);
    clearTimeout(still);
    next = undefined;
  };

  const tell = (place: Place | null): void => {
    looked = performance.now();
    if (same(place, said)) return;
    said = place;
    say(place);
  };

  const look = (): void => {
    next = undefined;
    tell(at && placeAt(at, sheets));
  };

  const nowhere = (): void => {
    rest();
    tell(null);
  };

  const heard = ({ clientX, clientY, target }: MouseEvent): void => {
    at = onWindow(target) ? null : { x: clientX, y: clientY };
    clearTimeout(still);
    still = setTimeout(nowhere, STILL_MS);
    // never within the event: what scrolls and zooms the drawing hears of it only after this
    next ??= setTimeout(look, Math.max(0, looked + APART_MS - performance.now()));
  };

  const onMove = (ev: PointerEvent): void => {
    // a finger has no pointer
    if (ev.pointerType === "touch") return;
    // a button that is pressed, or a page that changes under the mouse, can come as a move as well
    if (at?.x === ev.clientX && at.y === ev.clientY) return;
    heard(ev);
  };

  const gone = (): void => {
    at = null;
    nowhere();
  };

  const onOut = (ev: PointerEvent): void => {
    // to no other element: out of the window. A finger that is lifted says the same
    if (!ev.relatedTarget && ev.pointerType !== "touch") gone();
  };

  /** Another drawing is under the mouse now, or none. One that is not shown to anybody stays that way. */
  const offView = onViewModeChange(() => {
    if (said) next ??= setTimeout(look, 0);
  });

  const onVisibility = (): void => {
    if (document.hidden) gone();
  };

  window.addEventListener("pointermove", onMove, LISTEN);
  window.addEventListener("wheel", heard, LISTEN);
  window.addEventListener("pointerout", onOut, LISTEN);
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    rest();
    offView();
    window.removeEventListener("pointermove", onMove, LISTEN);
    window.removeEventListener("wheel", heard, LISTEN);
    window.removeEventListener("pointerout", onOut, LISTEN);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
