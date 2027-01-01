/** What the rest of the program makes of a splice in a wire: it has a table, and is no connector. */
import { describe, expect, it } from "vitest";
import { canBuses } from "@/core/canbus";
import { cableStates } from "@/core/cables";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { CAN_SPLICE, findNode, WIRE_SPLICE } from "@/core/doc";
import { mergeNodes } from "@/core/graphedit";
import { movePin } from "@/core/movepin";
import { connectNet } from "@/core/netconnect";
import { buildNetGraph } from "@/core/netgraph";
import { adoptNets, netState, wiredOtherwise } from "@/core/nets";
import { normalizeDoc } from "@/core/normalize";
import { pinInfo } from "@/core/pininfo";
import { renameConnector } from "@/core/renameconnector";
import { connectEnds, deleteFromSheet, disconnectWire, moveWireEnd } from "@/core/rewire";
import { routeWires } from "@/core/routing";
import { buildSchematic } from "@/core/schematic";
import { Store } from "@/core/store";
import { addTableRow } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { checkWireEnds } from "@/core/wireends";
import { suggestedWires, takeSuggestions } from "@/core/wiresuggest";
import { wireTargets } from "@/core/wiretargets";
import { bookConnectors, harnessBook } from "@/io/harnessbook";
import { connectorSymbol, visibleConnectorSymbols } from "@/render/connectors";
import { beyondText } from "@/render/tables";
import { tableColumns } from "@/core/cavity";
import type { AppContext } from "@/app/context";
import { picksUpPin } from "@/ui/pindrag";
import { at, goes, star, type PinRow } from "./nethelpers";

type Styles = Record<string, string>;

/** Connectors round one junction, those in `styles` drawn as that, and a splice with no table where one has no pins. */
function drawing(pins: Record<string, PinRow[]>, styles: Styles, extra: Record<string, unknown> = {}) {
  const doc = star(pins, extra);
  for (const node of doc.nodes) node.style = styles[node.name] ?? node.style;
  doc.tables = doc.tables.filter((x) => styles[x.title ?? ""] !== "splice");
  return normalizeDoc(JSON.parse(JSON.stringify(doc)));
}

const red = (cav: string, to = "", pin = ""): PinRow => ({ cav, net: "5V", color: "red", to, pin });

/** A wire from A to B, cut at S1, with C joined to it there. C is a connector that was there before. */
const one = (extra = {}): HarnessDoc =>
  drawing(
    {
      A: [red("1", "S1", "1"), { cav: "2" }],
      B: [red("7", "S1", "1")],
      C: [red("3", "S1", "1"), { cav: "4", net: "GND", color: "black" }],
      S1: [red("1", "A", "1"), red("1", "B", "7"), red("1", "C", "3")],
    },
    { S1: WIRE_SPLICE },
    extra,
  );

/** The same wire cut twice, with C at the first splice and D at the second. */
const two = (): HarnessDoc =>
  drawing(
    {
      A: [red("1", "S1", "1")],
      B: [red("7", "S2", "1")],
      C: [red("3", "S1", "1")],
      D: [red("5", "S2", "1")],
      S1: [red("1", "A", "1"), red("1", "S2", "1"), red("1", "C", "3")],
      S2: [red("1", "S1", "1"), red("1", "B", "7"), red("1", "D", "5")],
    },
    { S1: WIRE_SPLICE, S2: WIRE_SPLICE },
  );

/** A splice in the wire from A to a plain splice, which joins B and C. */
const besidePlain = (): HarnessDoc =>
  drawing(
    {
      A: [red("1", "S1", "1")],
      B: [red("7", "S2")],
      C: [red("3", "S2")],
      S1: [red("1", "A", "1"), red("1", "S2")],
      S2: [],
    },
    { S1: WIRE_SPLICE, S2: "splice" },
  );

/** The wire cut at S1, which has a free row for a wire to come, and what else is on the net. */
const waiting = (more: Record<string, PinRow[]> = {}, styles: Styles = {}): HarnessDoc =>
  drawing(
    {
      A: [red("1", "S1", "1")],
      B: [red("7", "S1", "1")],
      S1: [red("1", "A", "1"), red("1", "B", "7"), red("1")],
      ...more,
    },
    { S1: WIRE_SPLICE, ...styles },
  );

const tableOf = (doc: HarnessDoc, name: string) => doc.tables.find((x) => x.title === name)!;
const nodeOf = (doc: HarnessDoc, name: string) => doc.nodes.find((n) => n.name === name)!;
const keys = (key: string): string => key;
const problems = (doc: HarnessDoc): string[] => validateDoc(doc, keys).map((i) => `${i.rule} ${i.message}`);
const wires = (doc: HarnessDoc): string[] =>
  routeWires(doc)
    .map(({ wire }) => [wire.from, wire.to].sort().join(" "))
    .sort();
const graphOf = (doc: HarnessDoc) => buildNetGraph(doc);
const withoutNets = (doc: HarnessDoc): HarnessDoc => {
  delete doc.nets;
  for (const { head, rows } of doc.tables) for (const row of rows) row[head!.indexOf("Net")] = "";
  return doc;
};

describe("the check of a drawing with a splice in a wire", () => {
  it("has nothing to say of one, of two in a row, or of one beside a plain splice", () => {
    expect(problems(one())).toEqual([]);
    expect(problems(two())).toEqual([]);
    expect(problems(besidePlain())).toEqual([]);
  });

  it("lets a splice wait for its connector, with a free row or with none", () => {
    const doubled = (doc: HarnessDoc) => problems(doc).filter((p) => p.startsWith("duplicate-cavities"));
    expect(doubled(waiting())).toEqual([]);
    const doc = waiting();
    tableOf(doc, "S1").rows.pop();
    expect(problems(doc)).toEqual([]);
  });

  it("still finds one wire written twice, and a pin with two wires", () => {
    const doc = one();
    tableOf(doc, "S1").rows.push([...tableOf(doc, "S1").rows[0]!]);
    expect(problems(doc)).toContain("duplicate-cavities validate.duplicateCavity");
    const pin = one();
    tableOf(pin, "A").rows.push(["1", "5V", "red", "", "", "B", "7"]);
    expect(problems(pin).some((p) => p.startsWith("duplicate-cavities"))).toBe(true);
  });

  it("takes the one colour on past the splice, to however many ends, in a drawing with no nets", () => {
    for (const doc of [one(), two()].map(withoutNets)) expect(checkWireEnds(doc).conflicts).toEqual([]);
    const loose = withoutNets(one());
    for (const name of ["A", "B", "C"]) tableOf(loose, name).rows.push(["9", "", "green", "", "", "", ""]);
    expect(checkWireEnds(loose).conflicts.map((c) => c.label)).toEqual(["green"]);
  });
});

describe("the net of a wire with a splice in it", () => {
  it("is whole from end to end, and wired as it is set to be", () => {
    for (const doc of [one(), two(), besidePlain()]) {
      const state = netState(doc, "5V")!;
      expect(state.islands).toHaveLength(1);
      for (const join of ["splice", "separate", "daisy"] as const) {
        doc.nets!.find((n) => n.name === "5V")!.join = join;
        expect(wiredOtherwise(graphOf(doc), netState(doc, "5V")!), join).toBe(false);
      }
    }
  });

  it("is never wired as a whole, which would undo the splice", () => {
    const doc = one();
    tableOf(doc, "A").rows.push(["8", "5V", "red", "", "", "", ""]);
    const before = JSON.stringify(doc);
    expect(connectNet(doc, "5V")).toMatchObject({ added: 0, left: 2, blocked: true, lineSplices: ["S1"] });
    expect(connectNet(doc, "5V", true)).toMatchObject({ removed: 0, blocked: true, lineSplices: ["S1"] });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("leaves the other nets to be wired", () => {
    const doc = one();
    tableOf(doc, "B").rows.push(["8", "GND", "black", "", "", "", ""]);
    expect(connectNet(doc, "GND")).toMatchObject({ added: 1, blocked: false, lineSplices: [] });
  });
});

describe("where a wire can go when there is a splice in another of its net", () => {
  const offers = (doc: HarnessDoc, name: string) => [
    ...(suggestedWires(doc).get(tableOf(doc, name).id)?.values() ?? []),
  ];

  it("is the splice, when that has room, before any other pin", () => {
    const doc = waiting({ C: [red("3")], D: [red("5")] });
    expect(offers(doc, "C")).toEqual([{ to: "S1.1" }]);
    expect(wireTargets(doc, tableOf(doc, "C").id, 0).sameNet[0]).toMatchObject({ name: "S1", hasPins: true });
    expect(takeSuggestions(doc, tableOf(doc, "C").id)).toEqual({ made: 1, differ: 0 });
    expect(goes(doc, "S1")).toEqual(["A.1", "B.7", "C.3"]);
    expect(goes(doc, "C")).toEqual(["S1.1"]);
  });

  it("is what it was without the splice, when that is full", () => {
    const full = { A: [red("1", "S1", "1")], S1: [red("1", "A", "1"), red("1", "B", "7")] };
    expect(offers(waiting({ ...full, C: [red("3")], D: [red("5")] }), "C")).toEqual([{ to: "D.5" }]);
    const plain = { C: [red("3")], D: [red("5", "S9")], S9: [] };
    expect(offers(waiting({ ...full, ...plain }, { S9: "splice" }), "C")).toEqual([{ to: "S9" }]);
  });
});

describe("what a pin says of a wire with a splice in it", () => {
  const read = (doc: HarnessDoc, name: string, cavity: string) => pinInfo(doc)(tableOf(doc, name), cavity);
  const beyond = (doc: HarnessDoc, name: string) => tableOf(doc, name).beyond;

  it("names the connectors on the other side, past one splice, two, or a plain one", () => {
    expect(read(one(), "A", "1")).toMatchObject({ what: "5V", to: ["B", "C"], ends: ["S1.1 → B.7, C.3"] });
    expect(read(two(), "A", "1").to.sort()).toEqual(["B", "C", "D"]);
    expect(read(two(), "B", "7").to.sort()).toEqual(["A", "C", "D"]);
    expect(read(besidePlain(), "A", "1").to.sort()).toEqual(["B", "C"]);
    expect(read(besidePlain(), "B", "7").to.sort()).toEqual(["A", "C"]);
  });

  it("says of the splice where each of its wires goes, and never back to where it came from", () => {
    expect(read(one(), "S1", "1")).toMatchObject({ to: ["A", "B", "C"], ends: ["A.1", "B.7", "C.3"] });
    expect(beyond(one(), "S1")).toBeUndefined();
    expect(beyond(two(), "S1")).toEqual({ 1: { to: "B.7, D.5" } });
    expect(beyond(two(), "S2")).toEqual({ 0: { to: "A.1, C.3" } });
  });

  it("leaves the joint in the PIN cell, and the pins past it in the To cell", () => {
    const doc = waiting();
    const table = tableOf(doc, "A");
    const cols = tableColumns(table);
    expect(table.beyond).toEqual({ 0: { to: "B.7" } });
    expect([cols.dest!, cols.destPin!].map((c) => beyondText(table, 0, c, cols))).toEqual([" → B.7", ""]);
    expect(at(doc, "A", 0, "PIN")).toBe("1");
  });

  it("names the splice itself while nothing else is on it", () => {
    const doc = drawing(
      { A: [red("1", "S1", "1")], S1: [red("1", "A", "1"), red("1")] },
      { S1: WIRE_SPLICE },
    );
    expect(read(doc, "A", "1")).toMatchObject({ to: ["S1"], ends: ["S1.1"] });
    expect(beyond(doc, "A")).toBeUndefined();
  });

  it("names a CAN splice itself, as before", () => {
    const doc = drawing(
      {
        A: [{ cav: "1", net: "CAN_H", to: "S1", pin: "H" }],
        B: [{ cav: "1", net: "CAN_H", to: "S1", pin: "H" }],
        S1: [
          { cav: "H", net: "CAN_H", to: "A", pin: "1" },
          { cav: "H", net: "CAN_H", to: "B", pin: "1" },
        ],
      },
      { S1: CAN_SPLICE },
    );
    expect(read(doc, "A", "1")).toMatchObject({ to: ["S1"], ends: ["S1.H"] });
    expect(doc.tables.every((x) => !x.beyond)).toBe(true);
  });
});

describe("moving wires on and off a splice", () => {
  it("does not let what is crimped in it be dragged to another pin", () => {
    const doc = one();
    const before = JSON.stringify(doc);
    const app = { doc } as unknown as AppContext;
    expect(picksUpPin(app, { table: "tS1", pin: "1", shownBy: [] })).toBe(false);
    expect(picksUpPin(app, { table: "tA", pin: "1", shownBy: [] })).toBe(true);
    expect(movePin(doc, "tS1", "1", "2")).toBeNull();
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("follows a pin of a connector that is moved", () => {
    const doc = one();
    expect(movePin(doc, "tA", "1", "2")).not.toBeNull();
    expect(goes(doc, "S1")).toEqual(["A.2", "B.7", "C.3"]);
    expect(wires(doc)).toEqual(["A.2 S1.1", "B.7 S1.1", "C.3 S1.1"]);
  });

  it("takes off the one wire that was picked up, and puts it back in the free row", () => {
    const doc = one();
    expect(moveWireEnd(doc, ["C.3", "S1.1"], 1, "A.2").ok).toBe(true);
    expect(wires(doc)).toEqual(["A.1 S1.1", "A.2 C.3", "B.7 S1.1"]);
    expect(goes(doc, "S1")).toEqual(["A.1", "B.7", ""]);
    expect(moveWireEnd(doc, ["C.3", "A.2"], 1, "S1.1").ok).toBe(true);
    expect(goes(doc, "S1")).toEqual(["A.1", "B.7", "C.3"]);
  });

  it("connects a wire to a free row, and disconnects only that one", () => {
    const doc = waiting({ C: [red("3")] });
    expect(connectEnds(doc, "C.3", "S1.1").ok).toBe(true);
    expect(wires(doc)).toEqual(["A.1 S1.1", "B.7 S1.1", "C.3 S1.1"]);
    disconnectWire(doc, ["S1.1", "B.7"]);
    expect(wires(doc)).toEqual(["A.1 S1.1", "C.3 S1.1"]);
  });

  it("adds a row to the same joint, and the next number to a connector", () => {
    const doc = one();
    addTableRow(doc, "tS1");
    addTableRow(doc, "tA");
    expect(tableOf(doc, "S1").rows.map((row) => row[0])).toEqual(["1", "1", "1", "1"]);
    expect(tableOf(doc, "A").rows.map((row) => row[0])).toEqual(["1", "2", "3"]);
    const empty = drawing({ S1: [] }, { S1: WIRE_SPLICE });
    addTableRow(empty, "tS1");
    expect(tableOf(empty, "S1").rows.at(-1)![0]).toBe("1");
  });
});

describe("a splice in a wire in the workbook, the schematic and the CAN bus", () => {
  const book = (doc: HarnessDoc) => harnessBook(doc, keys, { diagram: undefined, faces: new Map() });
  const splices = (doc: HarnessDoc) =>
    book(doc)
      .find((s) => s.rows[0]?.[0]?.value === "book.splice")!
      .rows.slice(1)
      .map((r) => [r[0]?.value, r[1]?.value]);

  it("is among the splices, with a line for each wire, and not among the connectors", () => {
    expect(bookConnectors(two()).map((c) => c.name)).toEqual(["A", "B", "C", "D"]);
    expect(book(one()).map((s) => s.name)).not.toContain("S1");
    expect(splices(two())).toEqual([
      ["S1.1", "A.1"],
      ["S1.1", "C.3"],
      ["S1.1", "S2.1"],
      ["S2.1", "B.7"],
      ["S2.1", "D.5"],
      ["S2.1", "S1.1"],
    ]);
    expect(splices(besidePlain()).map(([name]) => name)).toEqual(["S1.1", "S1.1", "S2", "S2", "S2"]);
  });

  it("is listed with nothing in it yet, and with a drain that goes to its name", () => {
    const empty = drawing({ A: [{ cav: "1" }], S1: [{ cav: "1" }] }, { S1: WIRE_SPLICE });
    expect(splices(empty)).toEqual([["S1.1", ""]]);
    const cables = [{ name: "W1", shielded: true, grounds: [{ end: "A", to: "S1" }] }];
    expect(splices(one({ cables })).map(([name]) => name)).toEqual(["S1", "S1.1", "S1.1", "S1.1"]);
  });

  it("is one box with one pin in the schematic, which its wires reach", () => {
    const model = buildSchematic(two());
    expect(model.byName.get("S1")!.pins.map((p) => p.cavity)).toEqual(["1"]);
    const ends = model.wires.map((w) => [w.fromLabel, w.toLabel].sort().join(" ")).sort();
    expect(ends).toEqual(["A.1 S1.1", "B.7 S2.1", "C.3 S1.1", "D.5 S2.1", "S1.1 S2.1"]);
  });

  it("makes no CAN bus of a wire, and is no CAN splice where it is in one of a bus", () => {
    expect(canBuses(one())).toEqual([]);
    const can = (cav: string, to: string, pin: string): PinRow => ({ cav, net: "CAN_H", to, pin });
    const low = (cav: string, to: string, pin: string): PinRow => ({ cav, net: "CAN_L", to, pin });
    const doc = drawing(
      {
        A: [can("1", "S1", "1"), low("2", "B", "2")],
        B: [can("1", "S1", "1"), low("2", "A", "2")],
        S1: [can("1", "A", "1"), can("1", "B", "1")],
      },
      { S1: WIRE_SPLICE },
    );
    const places = canBuses(doc).flatMap((bus) => bus.parts.flatMap((part) => part.trunk));
    expect(places.map(({ place }) => place.kind)).not.toContain("canSplice");
  });

  it("is drawn as a splice, and is not one of the ends to choose from", () => {
    const symbol = connectorSymbol(WIRE_SPLICE)!;
    expect(symbol.draw).toBe(connectorSymbol("splice")!.draw);
    expect(visibleConnectorSymbols().map((s) => s.id)).not.toContain(WIRE_SPLICE);
    expect(visibleConnectorSymbols().map((s) => s.id)).toContain("splice");
  });
});

describe("a splice in one wire of a cable", () => {
  it("leaves the cable whole, and the check content", () => {
    const head = ["Cavity", "Net", "To", "PIN", "Cable"];
    const doc = one({ cables: [{ name: "W1", cores: 2 }] });
    const write = (name: string, rows: string[][]) => Object.assign(tableOf(doc, name), { head, rows });
    write("A", [
      ["1", "5V", "S1", "1", "W1"],
      ["2", "GND", "B", "8", "W1"],
    ]);
    write("B", [
      ["7", "5V", "S1", "1", "W1"],
      ["8", "GND", "A", "2", "W1"],
    ]);
    write("C", [["3", "5V", "S1", "1", ""]]);
    write("S1", [
      ["1", "5V", "A", "1", "W1"],
      ["1", "5V", "B", "7", "W1"],
      ["1", "5V", "C", "3", ""],
    ]);
    expect(cableStates(doc)[0]!.ends).toEqual(["A", "B"]);
    expect(problems(doc)).toEqual([]);
  });
});

describe("naming, copying, joining and deleting a splice in a wire", () => {
  it("takes its wires along to its new name, the title of its table and the splice beside it too", () => {
    const doc = two();
    expect(renameConnector(doc, nodeOf(doc, "S1").id, "S7").taken).toBe(false);
    expect(tableOf(doc, "S7").node).toBe(nodeOf(doc, "S7").id);
    expect(wires(doc)).toEqual(["A.1 S7.1", "B.7 S2.1", "C.3 S7.1", "D.5 S2.1", "S2.1 S7.1"]);
    expect(goes(doc, "S2")).toEqual(["S7.1", "B.7", "D.5"]);
  });

  it("is still one, with its table, when it is put on a junction", () => {
    const doc = one();
    const before = wires(doc);
    expect(mergeNodes(doc, [nodeOf(doc, "S1").id, "J"], "J")).toBe(1);
    expect(findNode(doc, "J")).toMatchObject({ name: "S1", style: WIRE_SPLICE });
    expect(tableOf(doc, "S1").node).toBe("J");
    expect(wires(doc)).toEqual(before);
  });

  it("is copied with a name and a table of its own, and the one it was copied from stays as it was", () => {
    const doc = one();
    const before = JSON.stringify(tableOf(doc, "S1").rows);
    const id = nodeOf(doc, "S1").id;
    const picked = [
      { type: "node", id },
      { type: "table", id: "tS1" },
    ] as const;
    pasteClipping(doc, copySelection(doc, picked), { x: 900, y: 900 }, false);
    const copy = doc.nodes.find((n) => n.style === WIRE_SPLICE && n.id !== id)!;
    expect(copy.name).toBe("S2");
    expect(tableOf(doc, "S2").node).toBe(copy.id);
    expect(JSON.stringify(tableOf(doc, "S1").rows)).toBe(before);
  });

  it("joins the wire again when it is deleted, by its node or by its table", () => {
    for (const [type, id] of [
      ["node", "nS1"],
      ["table", "tS1"],
    ] as const) {
      const doc = one();
      expect(deleteFromSheet(doc, type, id), type).toMatchObject({ wires: 3 });
      expect(wires(doc), type).toEqual(["A.1 B.7"]);
      expect(doc.nodes.some((n) => n.name === "S1")).toBe(false);
      expect(doc.tables.some((x) => x.title === "S1")).toBe(false);
      expect(goes(doc, "C")).toEqual(["", ""]);
    }
  });

  it("joins a wire cut twice to the splice that is left, and to its end once both are gone", () => {
    const doc = two();
    deleteFromSheet(doc, "node", "nS1");
    expect(wires(doc)).toEqual(["A.1 S2.1", "B.7 S2.1", "D.5 S2.1"]);
    expect(problems(doc)).not.toContain("duplicate-cavities validate.duplicateCavity");
    deleteFromSheet(doc, "table", "tS2");
    expect(wires(doc)).toEqual(["A.1 B.7"]);
  });

  it("joins the wire again to a plain splice beside it", () => {
    const doc = besidePlain();
    deleteFromSheet(doc, "node", "nS1");
    expect(wires(doc)).toEqual(["A.1 S2", "B.7 S2", "C.3 S2"]);
  });

  it("goes and comes back in one step, with what the tables say past it", () => {
    const store = new Store();
    store.load(one());
    const before = JSON.stringify(store.doc);
    store.edit((doc) => void deleteFromSheet(doc, "node", "nS1"));
    expect(tableOf(store.doc, "A").beyond).toBeUndefined();
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(tableOf(store.doc, "A").beyond).toEqual({ 0: { to: "B.7, C.3" } });
    store.redo();
    expect(wires(store.doc)).toEqual(["A.1 B.7"]);
  });
});

it("makes nothing of a splice in an empty drawing", () => {
  const doc = normalizeDoc({
    nodes: [{ id: "n", x: 0, y: 0, kind: "connector", name: "S1", style: WIRE_SPLICE }],
  });
  adoptNets(doc);
  expect(graphOf(doc).lineSplices).toEqual(new Set(["S1"]));
  expect(suggestedWires(doc).size).toBe(0);
  expect(bookConnectors(doc)).toEqual([]);
  expect(buildSchematic(doc).wires).toEqual([]);
  expect(deleteFromSheet(doc, "node", "n")).toEqual({ wires: 0 });
  expect(doc.nodes).toEqual([]);
});
