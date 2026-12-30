import { clamp } from "@/core/geometry";
import type { Point, Rect, Viewport } from "@/core/types";

type Area = Pick<DOMRect, "left" | "top" | "width" | "height">;
type ZoomLimits = { min: number; max: number; fit: number };

export function centered(area: Area, box: Rect, k: number): Viewport {
  return {
    k,
    x: area.width / 2 - (box.x + box.w / 2) * k,
    y: area.height / 2 - (box.y + box.h / 2) * k,
  };
}

/** Each canvas tracks its own last visible size and automatic fit. */
export class ViewportLayout {
  private width = 0;
  private height = 0;
  private fitted: Viewport | null = null;

  constructor(
    private readonly measure: () => Area,
    private readonly bounds: () => Rect,
    private readonly limits: ZoomLimits,
  ) {}

  fit(area = this.measure()): Viewport | null {
    if (!area.width || !area.height) return null;
    const box = this.bounds();
    const raw = Math.min(area.width / box.w, area.height / box.h);
    const k = Number.isFinite(raw) && raw > 0 ? clamp(raw, this.limits.min, this.limits.fit) : 1;
    this.width = area.width;
    this.height = area.height;
    this.fitted = centered(area, box, k);
    return { ...this.fitted };
  }

  /** Refit an untouched view. After manual navigation, preserve the world point at the center. */
  resize(view: Viewport): Viewport | null {
    const area = this.measure();
    if (!area.width || !area.height) return null;
    const dx = (area.width - this.width) / 2;
    const dy = (area.height - this.height) / 2;
    const known = this.width > 0;
    this.width = area.width;
    this.height = area.height;
    if (!known || (!dx && !dy)) return null;
    const fit = this.fitted;
    if (
      fit &&
      Math.abs(view.k - fit.k) < 1e-6 &&
      Math.abs(view.x - fit.x) < 0.5 &&
      Math.abs(view.y - fit.y) < 0.5
    ) {
      return this.fit(area);
    }
    return { k: view.k, x: view.x + dx, y: view.y + dy };
  }

  zoomBy(view: Viewport, factor: number, pivotScreen?: Point): Viewport | null {
    const k = clamp(view.k * factor, this.limits.min, this.limits.max);
    if (k === view.k) return null;
    const area = this.measure();
    const px = pivotScreen ? pivotScreen.x - area.left : area.width / 2;
    const py = pivotScreen ? pivotScreen.y - area.top : area.height / 2;
    return {
      k,
      x: px - ((px - view.x) * k) / view.k,
      y: py - ((py - view.y) * k) / view.k,
    };
  }

  screenToWorld(view: Viewport, ev: { clientX: number; clientY: number }): Point {
    const area = this.measure();
    return {
      x: (ev.clientX - area.left - view.x) / view.k,
      y: (ev.clientY - area.top - view.y) / view.k,
    };
  }

  worldToScreen(view: Viewport, point: Point): Point {
    const area = this.measure();
    return {
      x: point.x * view.k + view.x + area.left,
      y: point.y * view.k + view.y + area.top,
    };
  }
}
