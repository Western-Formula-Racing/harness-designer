import { describe, expect, it } from "vitest";

import { findNode } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { connectNet } from "@/core/netconnect";

import { wireRowsWithLength } from "@/core/routing";
import { applyScale, scaleState, swingNode } from "@/core/scale";
import { Store } from "@/core/store";

import { star } from "./nethelpers";

const pin = { cav: "1", net: "N" };
const net = (join: string, more: object = {}) => ({ nets: [{ name: "N", color: "red", join, ...more }] });
const on = { scale: { on: true, mmPerSquare: 100 } };

describe("true scale at the edges", () => {
  it("stays to scale through any drag, squared off and in inches and feet", () => {
    const store = new Store();
    store.load(
      star(
        { A: [pin], B: [pin], C: [pin] },
        { ...net("splice"), ...on, square: true },
        { A: "3 ft", B: '31.5"', C: "2 ft" },
      ),
    );
    store.edit((doc) => void connectNet(doc, "N"));
    const cuts = wireRowsWithLength(store.doc);
    const heavy = [findNode(store.doc, "J")!.x, findNode(store.doc, "J")!.y];
    swingNode(store.doc, "nA", { x: 130, y: 210 });
    expect([findNode(store.doc, "J")!.x, findNode(store.doc, "J")!.y]).toEqual(heavy);
    // before anything puts it right, or the drag would jump when it is let go
    expect(scaleState(store.doc, store.doc.segments[0]!)).toBe("true");
    for (let i = 0; i < 60; i++) {
      const id = store.doc.nodes[i % store.doc.nodes.length]!.id;
      store.edit((doc) => swingNode(doc, id, { x: (i * 137) % 700, y: (i * 251) % 500 }));
      expect(store.doc.segments.map((s) => scaleState(store.doc, s))).toEqual([
        "true",
        "true",
        "true",
        "short",
      ]);
    }
    expect(wireRowsWithLength(store.doc)).toEqual(cuts);
  });

  it("swings round the bigger side, carrying the bends and tables of the smaller one", () => {
    const doc = normalizeDoc({
      nodes: [
        { id: "p", x: 200, y: 0, kind: "junction" },
        { id: "e", x: 200, y: 400, kind: "connector", name: "E" },
        { id: "a", x: 0, y: 0, kind: "junction" },
        { id: "a2", x: -200, y: 0, kind: "junction" },
        { id: "a3", x: -400, y: 0, kind: "junction" },
      ],
      segments: [
        {
          id: "pe",
          a: "p",
          b: "e",
          len: "3 m",
          points: [
            { x: 300, y: 0 },
            { x: 300, y: 400 },
          ],
        },
        { id: "ap", a: "a", b: "p", len: "1 m" },
        { id: "a2a", a: "a2", b: "a", len: "1 m" },
        { id: "a3a2", a: "a3", b: "a2", len: "1 m" },
      ],
      tables: [
        {
          id: "t",
          x: 220,
          y: 420,
          kind: "table",
          title: "E",
          node: "e",
          head: ["Cavity", "To"],
          rows: [["1", ""]],
        },
      ],
      ...on,
    });
    expect(scaleState(doc, doc.segments[0]!)).toBe("true");
    swingNode(doc, "p", { x: 0, y: 900 }); // p goes from (200,0) to (0,200)
    const spot = (id: string) => [findNode(doc, id)!.x, findNode(doc, id)!.y];
    expect([spot("a"), spot("p"), spot("e")]).toEqual([
      [0, 0],
      [0, 200],
      [0, 600],
    ]);
    expect(doc.segments[0]!.points).toEqual([
      { x: 100, y: 200 },
      { x: 100, y: 600 },
    ]);
    expect([doc.tables[0]!.x, doc.tables[0]!.y]).toEqual([20, 620]);
    const settled = JSON.stringify(doc);
    applyScale(doc);
    expect(JSON.stringify(doc)).toBe(settled);
  });
});
