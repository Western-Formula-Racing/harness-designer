import { describe, expect, it, vi } from "vitest";
import { cloneDoc, findNode, findSegment } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { segmentPath } from "@/core/branchpath";
import { mateConnectors, moveNode } from "@/core/graphedit";
import { polylineLength } from "@/core/geometry";
import { connectNet } from "@/core/netconnect";
import { wireRowsWithLength } from "@/core/routing";
import { sampleDoc } from "@/core/sample";
import {
  MAX_SHORT,
  MIN_DRAWN,
  applyScale,
  niceNumber,
  normalizeScale,
  scaleState,
  suggestScale,
  swingNode,
} from "@/core/scale";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const t = (key: string): string => key;
const node = (id: string, x: number, y: number, more: object = {}) => ({
  id,
  x,
  y,
  kind: "junction",
  ...more,
});
const seg = (a: string, b: string, len: string, more: object = {}) => ({
  id: `${a}${b}`,
  a,
  b,
  len,
  ...more,
});
const drawn = (doc: HarnessDoc, id: string): number =>
  polylineLength(segmentPath(doc, findSegment(doc, id)!)!);
const at = (doc: HarnessDoc, id: string): number[] => [findNode(doc, id)!.x, findNode(doc, id)!.y];
/** 100 mm to a square: a drawing unit is 5 mm */
const on = { scale: { on: true, mmPerSquare: 100 } };

describe("branches to scale", () => {
  const line = (more: object = {}) =>
    normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 100, 0), node("c", 200, 0), node("d", 300, 0), node("e", 300, 90)],
      segments: [
        seg("a", "b", "1000 mm"),
        seg("b", "c", "1 m"),
        seg("c", "d", "2 m"),
        seg("d", "e", "50 cm"),
      ],
      ...more,
    });

  it("draws each as long as it says, whatever unit it is written in", () => {
    const doc = line(on);
    expect(["ab", "bc", "cd", "de"].map((id) => drawn(doc, id))).toEqual([200, 200, 400, 100]);
    expect(doc.segments.map((s) => scaleState(doc, s))).toEqual(["true", "true", "true", "true"]);
  });

  it("keeps the direction of every branch and the middle where it is", () => {
    const doc = line(on);
    expect(at(doc, "c")).toEqual([200, 0]);
    expect(at(doc, "a")).toEqual([-200, 0]);
    expect(at(doc, "e")).toEqual([600, 100]);
  });

  it("does nothing when it is off, or already done", () => {
    expect(at(line({ scale: { on: false, mmPerSquare: 100 } }), "a")).toEqual([0, 0]);
    const doc = line(on);
    const before = JSON.stringify(doc);
    for (let i = 0; i < 5; i++) applyScale(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(JSON.stringify(normalizeDoc(JSON.parse(before)))).toBe(before);
  });

  it("carries what is past a branch along with it, and its table too", () => {
    const doc = star({ A: [{ cav: "1" }], B: [{ cav: "1" }], C: [{ cav: "1" }] }, on, {
      A: "1500 mm",
      B: "1500 mm",
      C: "1500 mm",
    });
    const a = at(doc, "nA");
    const table = doc.tables.find((x) => x.title === "A")!;
    const was = [table.x, table.y];
    findSegment(doc, "sA")!.len = "3000 mm";
    applyScale(doc);
    const moved = [at(doc, "nA")[0]! - a[0]!, at(doc, "nA")[1]! - a[1]!];
    expect(moved[0]).toBeCloseTo(300, 1);
    expect([table.x - was[0]!, table.y - was[1]!][0]).toBeCloseTo(300, 1);
    expect(at(doc, "J")).toEqual([0, 0]);
  });

  it("stretches a branch along its own bends", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 100, 100)],
      segments: [seg("a", "b", "2 m", { points: [{ x: 100, y: 0 }] })],
      ...on,
    });
    expect(drawn(doc, "ab")).toBeCloseTo(400, 1);
    const [, bend] = segmentPath(doc, findSegment(doc, "ab")!)!;
    expect([bend!.x - at(doc, "a")[0]!, bend!.y - at(doc, "a")[1]!]).toEqual([200, 0]);
  });

  it("measures a squared branch along its corners", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 300, 100)],
      segments: [seg("a", "b", "2 m")],
      square: true,
      ...on,
    });
    expect(drawn(doc, "ab")).toBeCloseTo(400, 1);
  });

  it("copes with two nodes on the same spot", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 5, 5), node("b", 5, 5)],
      segments: [seg("a", "b", "1 m")],
      ...on,
    });
    expect(drawn(doc, "ab")).toBeCloseTo(200, 1);
  });
});

describe("branches that cannot be", () => {
  it("keeps one with no length as drawn", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 77, 0), node("c", 100, 0)],
      segments: [seg("a", "b", "to be defined"), seg("b", "c", "1 m")],
      ...on,
    });
    expect(drawn(doc, "ab")).toBe(77);
    expect(scaleState(doc, findSegment(doc, "ab")!)).toBe("unknown");
    expect(drawn(doc, "bc")).toBe(200);
  });

  it("draws one too short long enough to be seen, and as it was where it already is", () => {
    for (const [was, now] of [
      [500, MAX_SHORT],
      [90, 90],
      [10, MIN_DRAWN],
    ]) {
      const doc = normalizeDoc({
        nodes: [node("a", 0, 0), node("b", was!, 0)],
        segments: [seg("a", "b", "20 mm")],
        ...on,
      });
      expect(drawn(doc, "ab")).toBe(now);
      expect(scaleState(doc, findSegment(doc, "ab")!)).toBe("short");
    }
  });

  it("keeps the splices of two nets at one junction apart", () => {
    const pins = [
      { cav: "1", net: "24V" },
      { cav: "2", net: "GND" },
    ];
    const doc = star({ A: pins, B: pins, C: pins }, { nets: [{ name: "24V" }, { name: "GND" }], ...on });
    connectNet(doc, "24V");
    connectNet(doc, "GND");
    applyScale(doc);
    const [a, b] = doc.nodes.filter((n) => n.style === "splice");
    expect(Math.hypot(a!.x - b!.x, a!.y - b!.y)).toBeGreaterThan(MIN_DRAWN);
  });

  it("holds a scale to what can be drawn", () => {
    const read = (mmPerSquare: number) => normalizeScale({ on: true, mmPerSquare })?.mmPerSquare;
    expect([read(0.00001), read(1e12), read(0), read(-5), read(25)]).toEqual([
      0.1,
      100_000,
      undefined,
      undefined,
      25,
    ]);
  });

  it("reports a loop that does not close, and leaves alone one that does", () => {
    const loop = (last: string) =>
      normalizeDoc({
        nodes: [node("a", 0, 0), node("b", 300, 0), node("c", 300, 400)],
        segments: [seg("a", "b", "1500 mm"), seg("b", "c", "2000 mm"), seg("c", "a", last)],
        ...on,
      });
    const good = loop("2500 mm");
    expect(good.segments.every((s) => scaleState(good, s) === "true")).toBe(true);
    const bad = loop("9 m");
    expect(bad.segments.filter((s) => scaleState(bad, s) === "loop")).toHaveLength(1);
    expect(validateDoc(bad, t).map((i) => i.message)).toContain("validate.scaleLoop");
    const before = JSON.stringify(bad);
    applyScale(bad);
    expect(JSON.stringify(bad)).toBe(before);
  });

  it("keeps mated connectors beside each other", () => {
    const doc = normalizeDoc({
      nodes: [
        node("a", 0, 0),
        node("m", 100, 0, { kind: "connector", name: "M", mate: "f" }),
        node("f", 130, 0, { kind: "connector", name: "F", mate: "m" }),
        node("b", 200, 0),
      ],
      segments: [seg("a", "m", "1 m"), seg("f", "b", "2 m")],
      ...on,
    });
    expect(at(doc, "f")[0]! - at(doc, "m")[0]!).toBe(30);
    expect([drawn(doc, "am"), drawn(doc, "fb")]).toEqual([200, 400]);
  });

  it("reads only a scale that makes sense", () => {
    for (const scale of [
      null,
      {},
      { on: true },
      { on: true, mmPerSquare: 0 },
      { on: true, mmPerSquare: "50" },
    ]) {
      expect(normalizeDoc({ scale }).scale).toBeUndefined();
    }
  });
});

describe("dragging with the scale on", () => {
  it("swings an end without stretching its branch", () => {
    const doc = star({ A: [], B: [], C: [] }, on, { A: "1500 mm", B: "1500 mm", C: "1500 mm" });
    swingNode(doc, "nA", { x: 0, y: 5000 });
    expect(at(doc, "nA")).toEqual([0, 300]);
    expect(at(doc, "J")).toEqual([0, 0]);
  });

  it("takes along what is past the node, in one piece", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("a2", 0, 200), node("a3", 0, -200), node("b", 200, 0), node("c", 400, 0)],
      segments: [seg("a", "a2", "1 m"), seg("a", "a3", "1 m"), seg("a", "b", "1 m"), seg("b", "c", "1 m")],
      ...on,
    });
    swingNode(doc, "b", { x: 0, y: 0 }); // no direction to go in: stays
    expect(at(doc, "b")).toEqual([200, 0]);
    swingNode(doc, "b", { x: 300, y: 300 });
    expect(drawn(doc, "ab")).toBeCloseTo(200, 1);
    expect(at(doc, "c")[0]! - at(doc, "b")[0]!).toBeCloseTo(200, 1);
    expect(at(doc, "c")[1]).toBeCloseTo(at(doc, "b")[1]!, 1);
    const settled = JSON.stringify(doc);
    applyScale(doc);
    expect(JSON.stringify(doc)).toBe(settled);
  });

  it("turns the bends with the branch", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("z", -200, 0), node("b", 200, 200)],
      segments: [seg("a", "z", "1 m"), seg("a", "b", "2 m", { points: [{ x: 200, y: 0 }] })],
      ...on,
    });
    swingNode(doc, "b", { x: -100, y: 100 });
    expect(drawn(doc, "ab")).toBeCloseTo(400, 0);
    const bend = findSegment(doc, "ab")!.points![0]!;
    expect([bend.x, bend.y].map(Math.round)).toEqual([0, 200]);
  });

  it("moves a node freely when none of its branches has a length", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 50, 0)],
      segments: [seg("a", "b", "")],
      ...on,
    });
    swingNode(doc, "b", { x: 9, y: 9 });
    expect([at(doc, "a"), at(doc, "b")]).toEqual([
      [0, 0],
      [9, 9],
    ]);
  });
});

describe("what the scale must never change", () => {
  it("leaves every length and every cut length of the sample alone, and undoes in one step", () => {
    const store = new Store();
    store.load(sampleDoc(t));
    const before = JSON.stringify(store.doc);
    const lengths = store.doc.segments.map((s) => s.len);
    const cuts = wireRowsWithLength(store.doc);
    store.edit((doc) => {
      doc.scale = { on: true, mmPerSquare: suggestScale(doc) };
    });
    expect(store.doc.segments.map((s) => s.len)).toEqual(lengths);
    expect(wireRowsWithLength(store.doc)).toEqual(cuts);
    expect(store.doc.segments.filter((s) => scaleState(store.doc, s) === "loop")).toEqual([]);
    expect(JSON.stringify(store.doc)).not.toBe(before);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("holds through the edits that change the drawing", () => {
    const store = new Store();
    store.load(
      star({ A: [{ cav: "1", net: "N" }], B: [{ cav: "1", net: "N" }], C: [{ cav: "1", net: "N" }] }, on, {
        A: "900 mm",
        B: "800 mm",
        C: "700 mm",
      }),
    );
    store.edit((doc) => void connectNet(doc, "N"));
    const states = store.doc.segments.map((s) => scaleState(store.doc, s));
    expect(states).toEqual(["true", "true", "true", "short"]);
    expect(wireRowsWithLength(store.doc).map((w) => w.lengthMm)).toEqual([900, 800, 700]);
    expect(cloneDoc(store.doc).scale).toEqual(on.scale);
  });
});

describe("choosing a scale", () => {
  it("picks round numbers", () => {
    expect([0.13, 1, 3, 4, 8, 26, 70, 130].map(niceNumber)).toEqual([0.1, 1, 2, 5, 10, 20, 50, 100]);
    expect([0, -1, NaN].map(niceNumber)).toEqual([1, 1, 1]);
  });

  it("keeps the drawing about its size, and has a value with nothing to go by", () => {
    const doc = normalizeDoc({
      nodes: [node("a", 0, 0), node("b", 200, 0)],
      segments: [seg("a", "b", "980 mm")],
    });
    expect(suggestScale(doc)).toBe(100);
    expect(suggestScale(normalizeDoc({}))).toBe(50);
  });
});

describe("a drawing with branches squared off", () => {
  it("does not creep when something else is edited", () => {
    const store = new Store();
    store.load(sampleDoc(t));
    store.edit((doc) => {
      doc.square = true;
      doc.scale = { on: true, mmPerSquare: 25 };
    });
    // one edit to let the corners settle on whole units, and then nothing may move
    store.edit((doc) => (doc.meta.title = "first"));
    const spots = JSON.stringify([store.doc.nodes, store.doc.segments, store.doc.tables]);
    for (let i = 0; i < 20; i++) store.edit((doc) => (doc.meta.title = `edit ${i}`));
    expect(JSON.stringify([store.doc.nodes, store.doc.segments, store.doc.tables])).toBe(spots);
  });
});

describe("dragging one of two mated connectors", () => {
  // a --1 m-- x|y --500 mm-- b, with x and y mated 30 apart
  const pair = (more: object = {}) => {
    const doc = normalizeDoc({
      nodes: [
        node("a", 0, 0),
        node("x", 200, 0, { kind: "connector", name: "X" }),
        node("y", 230, 0, { kind: "connector", name: "Y" }),
        node("b", 330, 0),
      ],
      segments: [seg("a", "x", "1 m"), seg("y", "b", "500 mm")],
      ...more,
    });
    expect(mateConnectors(doc, "x", "y")).toBe(true);
    return doc;
  };
  const spot = (doc: HarnessDoc, id: string) => findNode(doc, id)!;
  const gap = (doc: HarnessDoc) => [spot(doc, "y").x - spot(doc, "x").x, spot(doc, "y").y - spot(doc, "x").y];

  it("takes the other along, with the scale off", () => {
    const doc = pair();
    moveNode(doc, "y", { x: 300, y: 90 });
    expect([spot(doc, "x").x, spot(doc, "x").y, gap(doc)]).toEqual([270, 90, [30, 0]]);
    expect([spot(doc, "a").x, spot(doc, "b").x]).toEqual([0, 330]);
  });

  it.each(["x", "y"])("takes the other along to scale, whichever is held (%s)", (id) => {
    const doc = pair(on);
    for (let i = 0; i < 40; i++) {
      swingNode(doc, id, { x: (i * 137) % 500, y: ((i * 251) % 400) - 200 });
      expect(gap(doc)[0]).toBeCloseTo(30, 1);
      expect(gap(doc)[1]).toBeCloseTo(0, 1);
      expect(doc.segments.map((s) => scaleState(doc, s))).toEqual(["true", "true"]);
    }
    const settled = JSON.stringify(doc);
    applyScale(doc);
    expect(JSON.stringify(doc)).toBe(settled);
  });

  it("moves one alone when asked, and keeps the branches to scale", () => {
    const doc = pair(on);
    swingNode(doc, "y", { x: 330, y: 100 }, true);
    expect([spot(doc, "x").x, spot(doc, "x").y]).toEqual([200, 0]);
    expect(gap(doc)).not.toEqual([30, 0]);
    expect(scaleState(doc, findSegment(doc, "yb")!)).toBe("true");
  });
});
