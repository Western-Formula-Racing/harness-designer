import { describe, expect, it, vi } from "vitest";
import { ViewportLayout } from "@/render/viewport";

function canvas() {
  const area = { left: 10, top: 30, width: 800, height: 400 };
  const bounds = vi.fn(() => ({ x: 50, y: -25, w: 400, h: 100 }));
  const layout = new ViewportLayout(() => area, bounds, { min: 0.1, max: 4, fit: 2 });
  return { layout, area, bounds };
}

describe("canvas navigation", () => {
  it("refits untouched content and ignores hidden and unchanged sizes", () => {
    const { layout, area, bounds } = canvas();
    const view = layout.fit()!;
    expect(view).toEqual({ x: -100, y: 150, k: 2 });
    expect(layout.resize(view)).toBeNull();
    area.width = 0;
    expect(layout.fit()).toBeNull();
    expect(layout.resize(view)).toBeNull();
    expect(bounds).toHaveBeenCalledTimes(1);
    area.width = 400;
    expect(layout.resize(view)).toEqual({ x: -50, y: 175, k: 1 });
    expect(bounds).toHaveBeenCalledTimes(2);
  });

  it("keeps a manually panned canvas centered through a hide and resize", () => {
    const { layout, area, bounds } = canvas();
    const view = { ...layout.fit()!, x: 60 };
    area.height = 0;
    expect(layout.resize(view)).toBeNull();
    area.width = 400;
    area.height = 600;
    expect(layout.resize(view)).toEqual({ x: -140, y: 250, k: 2 });
    expect(bounds).toHaveBeenCalledTimes(1);
  });

  it("keeps the point under the pointer fixed even when zoom is clamped", () => {
    const { layout } = canvas();
    const view = { x: 20, y: -30, k: 2 };
    const pointer = { clientX: 180, clientY: 100 };
    const point = layout.screenToWorld(view, pointer);
    expect(point).toEqual({ x: 75, y: 50 });
    const zoomed = layout.zoomBy(view, 5, { x: pointer.clientX, y: pointer.clientY })!;
    expect(zoomed.k).toBe(4);
    expect(layout.worldToScreen(zoomed, point)).toEqual({ x: 180, y: 100 });
    expect(layout.zoomBy(zoomed, 2)).toBeNull();
  });

  it("uses the canvas center as the default pivot and caps auto-fit separately", () => {
    const { layout, area } = canvas();
    area.width = 1600;
    const view = layout.fit()!;
    expect(view.k).toBe(2);
    const zoomed = layout.zoomBy(view, 0.01)!;
    expect(zoomed.k).toBe(0.1);
    expect(layout.worldToScreen(zoomed, { x: 250, y: 25 })).toEqual({ x: 810, y: 230 });
  });
});
