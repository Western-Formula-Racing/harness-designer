import { describe, expect, it } from "vitest";
import { collapseTable, expandTable, isCollapsed } from "@/core/collapse";
import { findNode, findTable } from "@/core/doc";
import { deleteEntity, moveNode } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import { wireRowsWithLength } from "@/core/routing";
import { tagBox } from "@/render/tabletag";
import type { HNode } from "@/core/types";
import { star } from "./nethelpers";

const drawing = () => {
  const store = new Store();
  store.load(star({ C1: [{ cav: "1", to: "C2", pin: "1" }], C2: [{ cav: "1", to: "C1", pin: "1" }] }));
  store.edit((doc) => void Object.assign(findTable(doc, "tC1")!, { x: 500, y: -40 }));
  return store;
};
const table = (store: Store) => findTable(store.doc, "tC1")!;
const node = (store: Store) => findNode(store.doc, "nC1")!;

describe("folding a cavity table", () => {
  it("changes nothing in it, and opening it puts it back where it was", () => {
    const store = drawing();
    const before = structuredClone(table(store));
    const wires = JSON.stringify(wireRowsWithLength(store.doc));
    store.edit((doc) => collapseTable(doc, findTable(doc, "tC1")!));
    expect(isCollapsed(table(store))).toBe(true);
    expect(JSON.stringify(wireRowsWithLength(store.doc))).toBe(wires);
    store.edit((doc) => expandTable(doc, findTable(doc, "tC1")!));
    expect(table(store)).toEqual(before);
  });

  it("goes with its connector while it is folded", () => {
    const store = drawing();
    store.edit((doc) => collapseTable(doc, findTable(doc, "tC1")!));
    const { x, y } = node(store);
    store.edit((doc) => moveNode(doc, "nC1", { x: x + 200, y: y + 60 }));
    expect(table(store)).toMatchObject({ x: 700, y: 20 });
    store.undo();
    expect(table(store)).toMatchObject({ x: 500, y: -40 });
    expect(isCollapsed(table(store))).toBe(true);
  });

  it("stays where it was when the connector is deleted, and still opens", () => {
    const store = drawing();
    store.edit((doc) => collapseTable(doc, findTable(doc, "tC1")!));
    store.edit((doc) => deleteEntity(doc, "node", "nC1"));
    store.edit((doc) => expandTable(doc, findTable(doc, "tC1")!));
    expect(table(store)).toMatchObject({ x: 500, y: -40 });
    expect(table(store).collapsed).toBeUndefined();
  });

  it("is saved, and is dropped from a file when it is not a place", () => {
    const store = drawing();
    store.edit((doc) => collapseTable(doc, findTable(doc, "tC1")!));
    const again = normalizeDoc(JSON.parse(JSON.stringify(store.doc)));
    expect(findTable(again, "tC1")).toEqual(table(store));
    for (const bad of [true, {}, { x: "1", y: 2 }, { x: null, y: 0 }, null]) {
      const doc = normalizeDoc({ tables: [{ id: "t", title: "C9", rows: [["1"]], collapsed: bad }] });
      expect(doc.tables[0]!.collapsed).toBeUndefined();
    }
  });

  it("is only for tables of cavities", () => {
    const doc = normalizeDoc({
      tables: [
        { id: "t", title: "Notes", head: ["#", "Note"], rows: [["1", "a"]], collapsed: { x: 0, y: 0 } },
      ],
    });
    expect(isCollapsed(doc.tables[0]!)).toBe(false);
    delete doc.tables[0]!.collapsed;
    collapseTable(doc, doc.tables[0]!);
    expect(doc.tables[0]!.collapsed).toBeUndefined();
  });
});

describe("the tag", () => {
  const at = (cable: { x: number; y: number }) => {
    const n: HNode = { id: "n", x: 100, y: 100, kind: "connector", name: "C1", style: "plug", refs: "" };
    const t = { id: "t", x: 0, y: 0, kind: "table" as const, title: "C1", rows: [] };
    return tagBox(t, { node: n, cable, tip: 40 });
  };
  it("is under the connector, clear of its cable", () => {
    for (const x of [1, -1]) {
      const box = at({ x, y: 0 });
      expect(box.y).toBeGreaterThan(110);
      expect(box.x + box.w / 2).toBeCloseTo(100 - x * 20);
    }
    // the cable comes from above: past the nose
    expect(at({ x: 0, y: -1 }).y).toBeGreaterThan(140);
  });
  it("is over a connector whose cable hangs from it", () => {
    const box = at({ x: 0, y: 1 });
    expect(box.y + box.h).toBeLessThan(60);
  });
});
