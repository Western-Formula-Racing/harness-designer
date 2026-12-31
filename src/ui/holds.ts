/**
 * The holds of what is opened over the drawing.
 *
 * A menu, a window or a field is opened from everywhere and is not handed the
 * store, so the store the application runs on is left here once. What a hold is
 * for, and how long it counts, is said in `Store.hold`.
 */
import type { Store } from "@/core/store";

let store: Pick<Store, "hold" | "forgetHold"> | null = null;

export function initHolds(next: Pick<Store, "hold" | "forgetHold">): void {
  store = next;
}

/** Takes a hold on the drawing as it is now. The result lets go of it, and may be called again. */
export const hold = (): (() => void) => store?.hold() ?? (() => {});

/** For what was closed with nothing chosen: whatever is opened next is about the drawing as it is by then. */
export const forgetHold = (): void => store?.forgetHold();
