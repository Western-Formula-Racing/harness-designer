import { describe, expect, it } from "vitest";

import {
  addBend,
  deleteEntity,
  findNode,
  findSegment,
  mergeNodes,
  normalizeDoc,
  splitSegment,
  writeLength,
} from "@/core/doc";
import { cableLines, wireListHeadings } from "@/core/factories";
import { branchLengthMm, findPath, pathLengthMm, routeWires, wireRowsWithLength } from "@/core/routing";
import { scaleState } from "@/core/scale";
import { syncDerived } from "@/core/settle";
import { Store } from "@/core/store";
import { canSlide, importTotals, setTotal, slideBreakout, totalState } from "@/core/totals";
import { validateDoc } from "@/core/validate";
import { wireListRows } from "@/core/wirelist";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";

const HEAD = ["Cavity", "Net", "Colour", "AWG", "To", "PIN", "Notes"];
const node = (id: string, x: number, y: number, name = "", style = "plug"): object => ({
  id,
  x,
  y,
  kind: name ? "connector" : "junction",
  name,
  style,
});
const table = (name: string, rows: string[][]): object => ({
  id: `t${name}`,
  x: 0,
  y: 0,
  kind: "table",
  title: name,
  node: name,
  head: HEAD,
  rows,
});

/**
 * An ECU, two breakouts up a trunk, a sensor off each, and one at the end whose
 * supply goes through a splice at the second.
 */
function trunk(more: object = {}, notes = true): HarnessDoc {
  const n = (mm: string): string => (notes ? mm : "");
  return normalizeDoc({
    nodes: [
      node("ECU", 0, 0, "ECU"),
      node("j1", 0, -300),
      node("j2", 0, -500),
      node("A", 200, -300, "A"),
      node("B", -200, -500, "B"),
      node("C", 0, -900, "C"),
      node("S", 60, -500, "S", "splice"),
    ],
    segments: [
      { id: "e1", a: "ECU", b: "j1" },
      { id: "12", a: "j2", b: "j1" },
      { id: "1A", a: "j1", b: "A" },
      { id: "2B", a: "j2", b: "B" },
      { id: "2C", a: "j2", b: "C" },
      { id: "2S", a: "j2", b: "S" },
    ],
    tables: [
      table("ECU", [
        ["1", "", "", "", "A", "1", ""],
        ["2", "", "", "", "B", "1", ""],
        ["3", "", "", "", "S", "", ""],
      ]),
      table("A", [["1", "", "", "", "ECU", "1", n("450")]]),
      table("B", [["1", "", "", "", "ECU", "2", n("700 mm")]]),
      table("C", [
        ["1", "", "", "", "S", "", n("970")],
        ["2", "", "", "", "S", "", n("970")],
      ]),
    ],
    ...more,
  });
}
const loaded = (more: object = {}): Store => {
  const store = new Store();
  store.load(trunk(more));
  store.edit((doc) => void importTotals(doc));
  return store;
};
const lens = (doc: HarnessDoc): Record<string, number | null> =>
  Object.fromEntries(doc.segments.map((s) => [s.id, branchLengthMm(doc, s)]));
const reach = (doc: HarnessDoc, id: string): number | null => pathLengthMm(doc, findPath(doc, "ECU", id)!);
const whole = (doc: HarnessDoc): void => {
  expect([reach(doc, "A"), reach(doc, "B"), reach(doc, "C")]).toEqual([450, 700, 970]);
};
const on = { scale: { on: true, mmPerSquare: 20 } };
const issues = (doc: HarnessDoc): string[] =>
  validateDoc(doc, t)
    .filter((i) => i.rule === "wire-totals")
    .map((i) => i.severity);

describe("wire totals", () => {
  it("reads them from the Notes column, through a splice, and gives every branch a length", () => {
    const doc = trunk();
    expect(importTotals(doc)).toEqual({ read: 3, differ: [], loose: 0 });
    syncDerived(doc);
    whole(doc);
    expect(doc.segments.filter((s) => s.id !== "2S").every((s) => s.est)).toBe(true);
    expect(findSegment(doc, "2S")).toMatchObject({ len: "0 mm" });
    expect(doc.segments.every((s) => /^\d+ mm$/.test(s.len))).toBe(true);
    // both halves of a spliced wire come to the whole one, and are only estimates
    const rows = wireRowsWithLength(doc);
    const of = (from: string, to: string) => rows.find((r) => r.from === from && r.to === to)!;
    expect(of("ECU.3", "S").lengthMm! + of("C.1", "S").lengthMm!).toBe(970);
    expect(of("ECU.3", "S").estimated).toBe(true);
    expect(of("ECU.1", "A.1")).toMatchObject({ lengthMm: 450 });
    expect(of("ECU.1", "A.1").estimated).toBeUndefined();
    const list = wireListRows(rows, cableLines(t, doc));
    const col = wireListHeadings(t).length - 1;
    expect(list.map((r) => r[col]!.startsWith("≈"))).toEqual(rows.map((r) => !!r.estimated));
    expect(issues(doc)).toEqual(["warning"]);
  });

  it("prefers a Length column, and says which rows it could not use", () => {
    const doc = trunk();
    const c = doc.tables.find((x) => x.title === "C")!;
    c.rows[1]![6] = "980";
    const a = doc.tables.find((x) => x.title === "A")!;
    a.head!.push("Length");
    a.rows[0]!.push("44 cm");
    doc.tables.find((x) => x.title === "B")!.rows[0]![4] = "";
    doc.tables.find((x) => x.title === "ECU")!.rows[1]![4] = "";
    expect(importTotals(doc)).toEqual({ read: 1, differ: ["ECU – C"], loose: 1 });
    expect(doc.totals).toEqual([{ a: "ECU", b: "A", mm: 440 }]);
  });

  it("changes nothing in a drawing without totals", () => {
    const doc = trunk({}, false);
    const before = JSON.stringify(doc);
    syncDerived(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(before).not.toContain("totals");
    expect(importTotals(doc)).toEqual({ read: 0, differ: [], loose: 0 });
  });

  it("settles once, survives a file, and is undone in one step", () => {
    const store = loaded(on);
    const text = JSON.stringify(store.doc);
    syncDerived(store.doc);
    expect(JSON.stringify(store.doc)).toBe(text);
    expect(JSON.stringify(normalizeDoc(JSON.parse(text)))).toBe(text);
    store.undo();
    expect(store.doc.totals).toBeUndefined();
    expect(store.doc.segments.every((s) => !s.len && !s.est)).toBe(true);
  });

  it("drops bad totals from a file", () => {
    const totals = [
      { a: "ECU", b: "A", mm: 450 },
      { a: "A", b: "ECU", mm: 1 },
      { a: "ECU", b: "gone", mm: 5 },
      { a: "ECU", b: "j1", mm: 5 },
      { a: "ECU", b: "S", mm: 5 },
      { a: "ECU", b: "B", mm: -5 },
      { a: "B", b: "B", mm: 5 },
      { a: "ECU", b: "C", mm: "9" },
      null,
    ];
    expect(trunk({ totals }).totals).toEqual([{ a: "ECU", b: "A", mm: 450 }]);
    expect(trunk({ totals: "x" }).totals).toBeUndefined();
  });

  it("slides a breakout: the trunk takes what the branches past it give", () => {
    const store = loaded(on);
    const { doc } = store;
    const was = lens(doc);
    const at = findNode(doc, "j1")!;
    const ecu = { ...findNode(doc, "ECU")! };
    // three squares of 20 mm further, with a hand that is not quite steady
    store.edit((d) => void expect(slideBreakout(d, "j1", { x: at.x + 4, y: at.y - 60 })).toBe(true));
    const now = lens(store.doc);
    expect(now["e1"]).toBe(was["e1"]! + 60);
    expect(now["12"]).toBe(was["12"]! - 60);
    expect(now["1A"]).toBe(was["1A"]! - 60);
    expect([now["2B"], now["2C"], now["2S"]]).toEqual([was["2B"], was["2C"], 0]);
    expect(findNode(store.doc, "ECU")).toMatchObject({ x: ecu.x, y: ecu.y });
    whole(store.doc);
    expect(store.doc.segments.map((s) => scaleState(store.doc, s))).not.toContain("loop");
  });

  it("keeps every total through any amount of dragging, and never past the end of a branch", () => {
    for (const square of [false, true]) {
      const store = loaded({ ...on, square });
      for (let i = 0; i < 200; i++) {
        const id = ["j1", "j2", "A", "ECU", "C"][i % 5]!;
        const to = { x: ((i * 137) % 3000) - 1500, y: ((i * 251) % 3000) - 1500 };
        store.edit((d) => void (slideBreakout(d, id, to) || i));
        whole(store.doc);
        expect(store.doc.segments.every((s) => s.id === "2S" || branchLengthMm(store.doc, s)! >= 1)).toBe(
          true,
        );
      }
      expect(issues(store.doc)).toEqual(["warning"]);
    }
  });

  it("slides along a branch with bends, and bends change no length", () => {
    const store = loaded(on);
    const was = lens(store.doc);
    store.edit((d) => void addBend(d, findSegment(d, "e1")!, { x: 80, y: -150 }));
    expect(lens(store.doc)).toEqual(was);
    const at = findNode(store.doc, "j1")!;
    store.edit((d) => void slideBreakout(d, "j1", { x: at.x, y: at.y }));
    expect(Math.abs(lens(store.doc)["e1"]! - was["e1"]!)).toBeLessThanOrEqual(1);
    whole(store.doc);
  });

  it("takes a typed length as measured, and goes back to an estimate when it is cleared", () => {
    const store = loaded(on);
    store.edit((d) => writeLength(findSegment(d, "e1")!, "222 mm"));
    expect(findSegment(store.doc, "e1")).toMatchObject({ len: "222 mm" });
    expect(findSegment(store.doc, "e1")!.est).toBeUndefined();
    whole(store.doc);
    expect(canSlide(store.doc, "j1")).toBe(false);
    expect(canSlide(store.doc, "j2")).toBe(true);
    const before = JSON.stringify(store.doc);
    expect(slideBreakout(store.doc, "j1", { x: 0, y: 0 })).toBe(false);
    expect(JSON.stringify(store.doc)).toBe(before);
    // confirming an estimate without changing it does not make it a measurement
    store.edit((d) => writeLength(findSegment(d, "12")!, findSegment(d, "12")!.len));
    expect(findSegment(store.doc, "12")!.est).toBe(true);
    store.edit((d) => writeLength(findSegment(d, "e1")!, ""));
    expect(findSegment(store.doc, "e1")!.est).toBe(true);
    whole(store.doc);
  });

  it("gives no cut length when a measurement contradicts a total, and says so", () => {
    const store = loaded();
    store.edit((d) => writeLength(findSegment(d, "e1")!, "600 mm"));
    const { doc } = store;
    expect(doc.totals!.map((x) => totalState(doc, x))).toEqual(["conflict", "ok", "ok"]);
    expect(findSegment(doc, "1A")!.len).toBe("");
    expect(routeWires(doc).find((r) => r.wire.to === "A.1")!.lengthMm).toBeNull();
    expect([reach(doc, "B"), reach(doc, "C")]).toEqual([700, 970]);
    expect(issues(doc)).toContain("error");
    // measured all the way, and still not the total
    store.edit((d) => writeLength(findSegment(d, "1A")!, "10 mm"));
    expect(routeWires(store.doc).find((r) => r.wire.to === "A.1")!.lengthMm).toBeNull();
  });

  it("leaves text that is not a length alone, and takes estimates away with their total", () => {
    const store = loaded();
    store.edit((d) => writeLength(findSegment(d, "1A")!, "to be defined"));
    expect(findSegment(store.doc, "1A")!.len).toBe("to be defined");
    expect(totalState(store.doc, store.doc.totals![0]!)).toBe("text");
    store.edit((d) => setTotal(d, "B", "ECU", null));
    expect(findSegment(store.doc, "2B")!.len).toBe("");
    expect(reach(store.doc, "C")).toBe(970);
    store.edit((d) => deleteEntity(d, "node", "C"));
    expect(store.doc.totals!.map((x) => x.b)).toEqual(["A"]);
    expect(store.doc.segments.some((s) => s.est)).toBe(false);
  });

  it("keeps the totals when a branch is split or breakouts are merged", () => {
    const store = loaded(on);
    const was = lens(store.doc)["e1"]!;
    store.edit((d) => void splitSegment(d, findSegment(d, "e1")!, 0.25));
    expect(lens(store.doc)["e1"]).toBe(Math.round(was * 0.25));
    whole(store.doc);
    store.edit((d) => void mergeNodes(d, ["j1", "j2"], "j2"));
    whole(store.doc);
    store.edit((d) => setTotal(d, "ECU", "C", 1200));
    expect(reach(store.doc, "C")).toBe(1200);
    expect(reach(store.doc, "A")).toBe(450);
  });

  it("handles totals that start at different connectors", () => {
    const store = loaded();
    store.edit((d) => setTotal(d, "B", "C", 800));
    expect(pathLengthMm(store.doc, findPath(store.doc, "B", "C")!)).toBeCloseTo(800, 1);
    whole(store.doc);
    // now nothing at the second breakout can give without another total changing
    expect(canSlide(store.doc, "j2")).toBe(false);
  });

  it("solves any tree whose totals can be true, and keeps what it can of the rest", () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      const size = 5 + rnd(35);
      const nodes: object[] = [node("n0", 0, 0, "N0")];
      const segments: object[] = [];
      const parent = [0];
      const away = [0];
      const kids = new Set<number>([0]);
      for (let i = 1; i < size; i++) {
        const p = i === 1 ? 0 : 1 + rnd(i - 1);
        parent[i] = p;
        away[i] = away[p]! + 5 + rnd(500);
        kids.add(p);
        segments.push({ id: `s${i}`, a: `n${p}`, b: `n${i}` });
      }
      for (let i = 1; i < size; i++)
        nodes.push(node(`n${i}`, rnd(2000), rnd(2000), kids.has(i) ? "" : `N${i}`));
      const ends = Array.from({ length: size }, (_, i) => i).filter((i) => i && !kids.has(i));
      const totals = ends.map((i) => ({ a: "n0", b: `n${i}`, mm: away[i]! }));
      const doc = normalizeDoc({ nodes, segments, totals });
      expect(doc.totals!.every((x) => totalState(doc, x) === "ok")).toBe(true);
      const again = JSON.stringify(doc);
      syncDerived(doc);
      expect(JSON.stringify(doc)).toBe(again);
      writeLength(doc.segments[0]!, "100 m");
      syncDerived(doc);
      expect(doc.totals!.every((x) => totalState(doc, x) === "conflict")).toBe(true);
    }
  });
});
