import { describe, expect, it, vi } from "vitest";
import {
  addCableColumn,
  adoptCables,
  cableMismatches,
  cableStates,
  setWireCable,
  syncCables,
} from "@/core/cables";

import { connectNet } from "@/core/netconnect";
import { adoptNets, assignNet, deleteNet, findNet, renameNet, setNetColor } from "@/core/nets";

import { swingNode } from "@/core/scale";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { buildWireList, parseCsv } from "@/core/wirelist";
import { at, goes, star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const pin = { cav: "1", net: "N" };
const net = (join: string, more: object = {}) => ({ nets: [{ name: "N", color: "red", join, ...more }] });
const on = { scale: { on: true, mmPerSquare: 100 } };
const rowsOf = (doc: HarnessDoc, name: string): string[][] => doc.tables.find((x) => x.title === name)!.rows;

describe("cables at the edges", () => {
  it("reads a joined destination beside a dash in the PIN column", () => {
    const doc = star({ A: [{ cav: "1", to: "B.1", pin: "-" }], B: [{ cav: "1", to: "A", pin: "1" }] });
    addCableColumn(doc, "Cable");
    expect(buildWireList(doc).map((w) => [w.from, w.to])).toEqual([["A.1", "B.1"]]);
    expect(setWireCable(doc, ["A.1", "B.1"], "X")).toBe(2);
  });

  it("adds only the missing leg of a chain, outside the cable of the first", () => {
    const doc = star({ A: [pin], B: [pin], C: [{ cav: "1" }] }, net("daisy", { order: ["A", "B", "C"] }));
    connectNet(doc, "N");
    addCableColumn(doc, "Cable");
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    rowsOf(doc, "C")[0]![1] = "N";
    expect(connectNet(doc, "N")).toMatchObject({ added: 1, removed: 0, left: 1 });
    expect(goes(doc, "B")).toEqual(["A.1", "C.1"]);
    expect([0, 1].map((r) => at(doc, "B", r, "Cable"))).toEqual(["CAN1", ""]);
  });

  it("brings nets and cables with an imported table, under Italian headings and joined destinations", () => {
    const store = new Store();
    store.load(star({ A: [{ cav: "1" }], B: [{ cav: "1" }] }));
    const [head, ...body] = parseCsv(
      "Cavità;Rete;Colore;Verso;Cavo\n1;24V;rosso;B.1;W1\n2;GND;nero;;\n3;gnd;;C.1;w1",
    );
    store.edit((doc) => {
      Object.assign(doc.tables[0]!, { head, rows: body });
      adoptNets(doc);
      adoptCables(doc);
    });
    expect(store.doc.nets!.map((n) => n.name)).toEqual(["24V", "GND"]);
    expect(store.doc.cables!.map((c) => c.name)).toEqual(["W1"]);
    expect([at(store.doc, "A", 2, "Rete"), at(store.doc, "A", 2, "Cavo")]).toEqual(["GND", "W1"]);
    expect(buildWireList(store.doc)[0]).toMatchObject({ to: "B.1", net: "24V", cable: "W1" });
  });

  it("does not settle a cable the two ends disagree on, and reads wires written from either end", () => {
    const doc = star({
      A: [{ cav: "1", to: "B", pin: "1" }, { cav: "2" }],
      B: [
        { cav: "1", to: "A", pin: "1" },
        { cav: "2", to: "A", pin: "2" },
      ],
    });
    doc.nets = [];
    rowsOf(doc, "B")[0]![1] = "N"; // named at the far end only, before anything fills it in
    expect(buildWireList(doc)[0]).toMatchObject({ from: "A.1", net: "N" });
    addCableColumn(doc, "Cable");
    rowsOf(doc, "A")[0]![7] = "X";
    rowsOf(doc, "B")[0]![7] = "Y";
    doc.cables = [];
    syncCables(doc);
    expect(cableMismatches(doc)).toEqual([{ from: "A.1", to: "B.1", a: "X", b: "Y" }]);
    rowsOf(doc, "B")[0]![7] = "x"; // the same name
    expect(cableMismatches(doc)).toEqual([]);
    setWireCable(doc, ["B.2", "A.2"], "X"); // written at B only, so it runs B to A
    expect(cableStates(doc)[0]).toMatchObject({ ends: ["A", "B"], lengthMm: 300 });
  });

  it("undoes and redoes each operation in one step", () => {
    const store = new Store();
    const start = star({ A: [pin], B: [pin], C: [pin] }, { ...net("splice"), ...on });
    addCableColumn(start, "Cable");
    store.load(start);
    const steps: ((doc: HarnessDoc) => void)[] = [
      (doc) => void connectNet(doc, "N"),
      (doc) => void setWireCable(doc, ["A.1", "S1"], "W"),
      (doc) => setNetColor(doc, "N", "blue"),
      (doc) => void renameNet(doc, "N", "M"),
      (doc) => void assignNet(doc, "tA", 0, "Z"),
      (doc) => swingNode(doc, "nA", { x: 40, y: 999 }),
      (doc) => void (findNet(doc, "Z")!.join = "daisy"),
      (doc) => void connectNet(doc, "Z", true),
      (doc) => deleteNet(doc, "Z"),
      (doc) => void (doc.scale!.on = false),
    ];
    const seen = [JSON.stringify(store.doc)];
    for (const step of steps) {
      expect(store.edit(step)).toBe(true);
      seen.push(JSON.stringify(store.doc));
    }
    for (const was of seen.slice(0, -1).reverse()) {
      store.undo();
      expect(JSON.stringify(store.doc)).toBe(was);
    }
    for (const next of seen.slice(1)) {
      store.redo();
      expect(JSON.stringify(store.doc)).toBe(next);
    }
  });
});
