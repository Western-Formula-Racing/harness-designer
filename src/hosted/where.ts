/**
 * Where somebody points, as the browsers tell each other. It is a place in the
 * drawing and not on a screen, so that everybody can zoom and scroll as they
 * like. The server only passes it on: what arrives was written by another browser.
 */
import type { Viewport } from "@/core/types";

/** The two drawings that are zoomed and scrolled. The tables are laid out by each browser for itself. */
export type Sheet = "board" | "schematic";

export interface Place {
  sheet: Sheet;
  x: number;
  y: number;
}

/** One of the two on this screen. */
export interface SheetView {
  readonly sheet: Sheet;
  /** what it is drawn in, and what is laid over it goes in here */
  readonly canvas: HTMLElement;
  /** whether the view that is chosen has it */
  shown(): boolean;
  /** where it is on the screen, without a size while it is not shown */
  area(): { left: number; top: number; width: number; height: number };
  viewport(): Viewport;
}

/** Further out than any drawing goes. */
const FARTHEST = 1e6;

const isPlace = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= FARTHEST;

/** Null for nowhere, and for whatever is not a place. */
export function readPlace(where: unknown): Place | null {
  if (typeof where !== "object" || where === null) return null;
  const { sheet, x, y } = where as Record<string, unknown>;
  if ((sheet !== "board" && sheet !== "schematic") || !isPlace(x) || !isPlace(y)) return null;
  return { sheet, x, y };
}
