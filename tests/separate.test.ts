import { afterEach, describe, expect, it } from "vitest";
import { Store } from "@/core/store";
import { findNode, findTable } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import type { AppContext, RendererApi } from "@/app/context";
import type { Rect } from "@/core/types";
import { MAX_NUDGE, separateOverlaps, settleSheetDrop, growTable } from "@/ui/separate";
import { placeTable } from "@/ui/insert";
import { setViewMode } from "@/ui/viewmode";

/** A renderer that knows only the rectangles it is given, by id. */
const rendererOf = (rects: Record<string, Rect>): RendererApi =>
  ({ entityBBox: (e: { id: string }) => rects[e.id] ?? null }) as unknown as RendererApi;

const storeWith = (tableX = 0): Store => {
  const store = new Store();
  store.load(
    normalizeDoc({
      nodes: [{ id: "c", kind: "connector", x: 100, y: 20, name: "C1" }],
      tables: [{ id: "t", x: tableX, y: 0, title: "Notes", rows: [["a"]] }],
    }),
  );
  return store;
};

afterEach(() => setViewMode("board"));

describe("settleSheetDrop", () => {
  it("moves a drop on a table to the nearest free place", () => {
    const store = storeWith();
    const renderer = rendererOf({ t: { x: 0, y: 0, w: 150, h: 100 }, c: { x: 100, y: 20, w: 40, h: 40 } });
    expect(settleSheetDrop({ store, renderer }, "node", "c")).toBe("moved");
    expect(findNode(store.doc, "c")!.x).toBeGreaterThan(150);
  });

  it("leaves a drop where it is when the nearest free place is farther than a nudge", () => {
    const store = storeWith();
    const long = { x: 0, y: 0, w: MAX_NUDGE * 4, h: 600 };
    const renderer = rendererOf({ t: long, c: { x: MAX_NUDGE * 2, y: 300, w: 40, h: 40 } });
    store.load(
      normalizeDoc({
        nodes: [{ id: "c", kind: "connector", x: MAX_NUDGE * 2, y: 300, name: "C1" }],
        tables: [{ id: "t", x: 0, y: 0, title: "Wires", rows: [["a"]] }],
      }),
    );
    expect(settleSheetDrop({ store, renderer }, "node", "c")).toBe("far");
    expect(findNode(store.doc, "c")!.x).toBe(MAX_NUDGE * 2);
  });

  it("does nothing for a drop that lies on nothing", () => {
    const store = storeWith();
    const renderer = rendererOf({ t: { x: 0, y: 0, w: 50, h: 50 }, c: { x: 300, y: 300, w: 40, h: 40 } });
    expect(settleSheetDrop({ store, renderer }, "node", "c")).toBe("clear");
  });
});

describe("placeTable", () => {
  const added = { id: "n", x: 10, y: 10, kind: "table" as const, title: "C2", rows: [["1"]] };

  it("puts a new table that would lie on another at the nearest free place, in the same undo step", () => {
    const store = storeWith(300);
    const renderer = rendererOf({ t: { x: 0, y: 0, w: 150, h: 100 }, n: { x: 10, y: 10, w: 100, h: 50 } });
    let onTop = true;
    store.edit((doc) => {
      onTop = placeTable({ store, renderer }, doc, { ...added });
    }, "insert");
    expect(onTop).toBe(false);
    const table = findTable(store.doc, "n")!;
    expect(table.x !== 10 || table.y !== 10).toBe(true);
    store.undo();
    expect(findTable(store.doc, "n")).toBeUndefined();
  });

  it("takes the free place however far it is, and says so, rather than leave it on top", () => {
    const store = storeWith();
    const long = { x: 0, y: 0, w: MAX_NUDGE * 4, h: 600 };
    const renderer = rendererOf({ t: long, n: { x: MAX_NUDGE * 2, y: 300, w: 100, h: 50 } });
    let far = false;
    store.edit((doc) => {
      far = placeTable({ store, renderer }, doc, { ...added, x: MAX_NUDGE * 2, y: 300 });
    }, "insert");
    expect(far).toBe(true);
    const table = findTable(store.doc, "n")!;
    expect(table.y >= 600 || table.y + 50 <= 0).toBe(true);
  });

  it("keeps a new table off the branches of the bundle", () => {
    const store = new Store();
    store.load(
      normalizeDoc({
        nodes: [
          { id: "j1", kind: "junction", x: 0, y: 100 },
          { id: "j2", kind: "junction", x: 400, y: 100 },
        ],
        segments: [{ id: "s", a: "j1", b: "j2" }],
        tables: [],
      }),
    );
    const renderer = rendererOf({ n: { x: 100, y: 80, w: 100, h: 50 } });
    store.edit((doc) => {
      placeTable({ store, renderer }, doc, { ...added, x: 100, y: 80 });
    }, "insert");
    const table = findTable(store.doc, "n")!;
    expect(table.y + 50 <= 90 || table.y >= 110).toBe(true);
  });

  it("leaves a table that lies on nothing where it was put", () => {
    const store = storeWith();
    const renderer = rendererOf({ t: { x: 0, y: 0, w: 50, h: 50 }, n: { x: 400, y: 400, w: 100, h: 50 } });
    store.edit((doc) => {
      placeTable({ store, renderer }, doc, { ...added, x: 400, y: 400 });
    }, "insert");
    expect(findTable(store.doc, "n")).toMatchObject({ x: 400, y: 400 });
  });
});

describe("separateOverlaps", () => {
  const overlapping = (): { app: AppContext; store: Store } => {
    const store = new Store();
    store.load(
      normalizeDoc({
        tables: [
          { id: "a", x: 0, y: 0, title: "A", rows: [["a"]] },
          { id: "b", x: 10, y: 10, title: "B", rows: [["b"]] },
        ],
      }),
    );
    const renderer = rendererOf({ a: { x: 0, y: 0, w: 100, h: 50 }, b: { x: 10, y: 10, w: 100, h: 50 } });
    return { store, app: { store, renderer } as unknown as AppContext };
  };

  it("clears up the sheet when the sheet is on screen", () => {
    const { app, store } = overlapping();
    setViewMode("board");
    expect(separateOverlaps(app)).toBe(1);
    expect(findTable(store.doc, "b")!.x !== 10 || findTable(store.doc, "b")!.y !== 10).toBe(true);
  });

  it("leaves the sheet alone while only the schematic is shown", () => {
    const { app, store } = overlapping();
    setViewMode("schematic");
    expect(separateOverlaps(app)).toBe(0);
    expect(findTable(store.doc, "b")).toMatchObject({ x: 10, y: 10 });
  });
});

describe("dropping a mated pair", () => {
  const drop = (alone: boolean) => {
    const store = new Store();
    store.load(
      normalizeDoc({
        nodes: [
          { id: "x", kind: "connector", x: 100, y: 20, name: "X", mate: "y" },
          { id: "y", kind: "connector", x: 130, y: 20, name: "Y", mate: "x" },
        ],
        tables: [{ id: "t", x: 150, y: 0, title: "Notes", rows: [["a"]] }],
      }),
    );
    const renderer = rendererOf({
      x: { x: 80, y: 0, w: 40, h: 40 },
      y: { x: 115, y: 0, w: 40, h: 40 },
      t: { x: 150, y: 0, w: 150, h: 100 },
    });
    const result = settleSheetDrop({ store, renderer }, "node", "x", alone);
    const [x, y] = [findNode(store.doc, "x")!, findNode(store.doc, "y")!];
    return { result, gap: [y.x - x.x, y.y - x.y], moved: x.x !== 100 || x.y !== 20 };
  };

  it("nudges the two as one off what either lies on, and not off each other", () => {
    expect(drop(false)).toEqual({ result: "moved", gap: [30, 0], moved: true });
  });

  it("nudges only the one dragged alone", () => {
    const { gap, moved } = drop(true);
    expect([moved, gap[0] === 30 && gap[1] === 0]).toEqual([true, false]);
  });
});

describe("growTable", () => {
  const grow = (extra: Record<string, unknown>, to: number) => {
    const store = new Store();
    store.load(
      normalizeDoc({
        tables: [
          { id: "t", x: 0, y: 200, title: "C1", rows: [["1"]] },
          { id: "under", x: 0, y: 320, title: "C2", rows: [["1"]] },
          { id: "beside", x: 300, y: 320, title: "C3", rows: [["1"]] },
        ],
        ...extra,
      }),
    );
    let h = 100;
    const renderer = {
      entityBBox: ({ type, id }: { type: string; id: string }) => {
        if (type === "node") {
          const n = findNode(store.doc, id)!;
          return { x: n.x - 20, y: n.y - 20, w: 40, h: 40 };
        }
        const table = findTable(store.doc, id)!;
        return { x: table.x, y: table.y, w: 200, h: id === "t" ? h : 100 };
      },
    } as unknown as RendererApi;
    const moved = growTable(store.doc, renderer, true, "t", () => void (h = to));
    return { moved, at: (id: string) => findTable(store.doc, id)! };
  };

  it("moves only what the table now lies on, clear of everything, and says from where", () => {
    const { moved, at } = grow({}, 300);
    expect(moved.map((m) => [m.id, m.from])).toEqual([["under", { x: 0, y: 320 }]]);
    const { x, y } = at("under");
    expect(moved[0]!.to).toEqual({ x, y });
    expect(y >= 500 || x + 200 <= 0 || x >= 500).toBe(true);
    expect(at("t")).toMatchObject({ x: 0, y: 200 });
    expect(at("beside")).toMatchObject({ x: 300, y: 320 });
  });

  it("gives way itself to a connector", () => {
    const nodes = [{ id: "n", kind: "connector", name: "C9", x: 100, y: 480 }];
    const { moved } = grow({ nodes }, 300);
    expect(moved.map((m) => m.id)).toEqual(["t"]);
  });

  it("moves nothing when the table gets shorter, whatever it lies on already", () => {
    const nodes = [{ id: "n", kind: "connector", name: "C9", x: 100, y: 290 }];
    expect(grow({ nodes }, 60).moved).toEqual([]);
    expect(grow({ nodes }, 110).moved).toEqual([]);
  });
});
