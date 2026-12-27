import { describe, expect, it } from "vitest";
import { findNode } from "@/core/doc";
import { chainOrder, connectNet, halfLength } from "@/core/netconnect";
import { netState } from "@/core/nets";
import { routeWires, wireRowsWithLength } from "@/core/routing";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { at, goes, star } from "./nethelpers";

const t = (key: string): string => key;
const net = (join: string, more: object = {}) => ({ nets: [{ name: "N", color: "red", join, ...more }] });
const pin = { cav: "1", net: "N" };
const lengths = (doc: HarnessDoc) =>
  Object.fromEntries(wireRowsWithLength(doc).map((w) => [`${w.from}>${w.to}`, w.lengthMm]));
const errors = (doc: HarnessDoc) =>
  validateDoc(doc, t)
    .filter((i) => i.severity === "error")
    .map((i) => i.message);

describe("joining at a splice", () => {
  it("wires two pins directly", () => {
    const doc = star({ A: [pin], B: [pin] }, net("splice"));
    expect(connectNet(doc, "N")).toMatchObject({ added: 1, splices: [], left: 1, blocked: false });
    expect(lengths(doc)).toEqual({ "A.1>B.1": 300 });
  });

  it("brings three or more to a new splice at the junction, each cut there", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [pin] }, net("splice"));
    expect(connectNet(doc, "N")).toEqual({
      added: 4,
      removed: 0,
      splices: ["S1"],
      split: [],
      left: 1,
      blocked: false,
    });
    expect(lengths(doc)).toEqual({ "A.1>S1": 100, "B.1>S1": 200, "C.1>S1": 300, "D.1>S1": 400 });
    expect(at(doc, "C", 0, "Colour")).toBe("red");
    expect(errors(doc)).toEqual([]);
  });

  it("does nothing the second time", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    const before = JSON.stringify(doc);
    expect(connectNet(doc, "N")).toMatchObject({ added: 0, left: 1, blocked: false });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("brings a pin added later to the splice that is there", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ cav: "1" }] }, net("splice"));
    connectNet(doc, "N");
    doc.tables.find((x) => x.title === "D")!.rows[0]![1] = "N";
    expect(connectNet(doc, "N")).toMatchObject({ added: 1, splices: [], left: 1 });
    expect(goes(doc, "D")).toEqual(["S1"]);
  });

  it("asks for the net to be wired afresh when a direct wire is in the way, and then does it", () => {
    const doc = star({ A: [pin], B: [pin], C: [{ cav: "1" }] }, net("splice"));
    connectNet(doc, "N");
    doc.tables.find((x) => x.title === "C")!.rows[0]![1] = "N";
    const before = JSON.stringify(doc.tables.map((x) => x.rows.map((r) => r.slice(5))));
    expect(connectNet(doc, "N")).toMatchObject({ added: 0, blocked: true, left: 2 });
    expect(JSON.stringify(doc.tables.map((x) => x.rows.map((r) => r.slice(5))))).toBe(before);
    expect(connectNet(doc, "N", true)).toMatchObject({
      added: 3,
      removed: 1,
      splices: ["S1"],
      left: 1,
      blocked: false,
    });
  });

  it("divides a branch, and its length, when there is no junction", () => {
    const doc = star({ A: [pin, { cav: "2", net: "N" }], B: [pin] }, net("splice"));
    doc.nodes = doc.nodes.filter((n) => n.id !== "J");
    doc.segments = [{ id: "s", a: "nA", b: "nB", len: "1,5 m", refs: "" }];
    expect(connectNet(doc, "N")).toMatchObject({ added: 3, splices: ["S1"], split: ["1,5 m"] });
    expect(lengths(doc)).toEqual({ "A.1>S1": 750, "A.2>S1": 750, "B.1>S1": 750 });
  });

  it("uses the ring a ground already goes to", () => {
    const doc = star({ A: [{ ...pin, to: "W1" }], B: [pin], C: [pin] }, net("splice"));
    doc.nodes.push({ id: "w", x: 9, y: 9, kind: "connector", name: "W1", style: "ring", refs: "" });
    expect(connectNet(doc, "N")).toMatchObject({ added: 2, splices: [], left: 1 });
    expect([goes(doc, "B"), goes(doc, "C")]).toEqual([["W1"], ["W1"]]);
    // wired afresh the ring is still an end of the net
    expect(connectNet(doc, "N", true)).toMatchObject({ left: 1 });
    expect(goes(doc, "A")).toEqual(["W1"]);
  });

  it("wires each side of a joint on its own", () => {
    const doc = star({ A: [pin], M: [pin], F: [pin], B: [pin] }, net("splice"));
    findNode(doc, "nM")!.mate = "nF";
    findNode(doc, "nF")!.mate = "nM";
    doc.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    for (const s of doc.segments) if (s.a === "nF" || s.a === "nB") s.b = "K";
    expect(connectNet(doc, "N")).toMatchObject({ added: 2, splices: [], left: 1 });
    expect([goes(doc, "A"), goes(doc, "B")]).toEqual([["M.1"], ["F.1"]]);
    expect(routeWires(doc).every((r) => !r.jointed)).toBe(true);
  });

  it("says when parts of the drawing are not joined to each other", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [pin] }, net("splice"));
    doc.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    for (const s of doc.segments) if (s.a === "nC" || s.a === "nD") s.b = "K";
    expect(connectNet(doc, "N")).toMatchObject({ added: 2, left: 2, blocked: false });
  });

  it("works before any branch is drawn", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    doc.segments = [];
    expect(connectNet(doc, "N")).toMatchObject({ added: 3, left: 1 });
  });

  it("does nothing to a net with one pin or none", () => {
    const doc = star({ A: [pin] }, net("splice"));
    expect(connectNet(doc, "N")).toMatchObject({ added: 0, left: 1, blocked: false });
    expect(connectNet(doc, "nope")).toMatchObject({ added: 0, left: 0 });
  });
});

describe("separate wires", () => {
  const source = {
    F: [
      { cav: "1", net: "N" },
      { cav: "2", net: "N" },
    ],
    A: [pin],
    B: [pin],
    C: [pin],
  };

  it("takes a pin of the source for each, then puts a second wire in the chosen one", () => {
    const doc = star(source, net("separate", { from: "F.1" }));
    expect(connectNet(doc, "N")).toMatchObject({ added: 3, splices: [], left: 1 });
    expect(doc.tables.find((x) => x.title === "F")!.rows.map((r) => r[0])).toEqual(["1", "1", "2"]);
    expect(goes(doc, "F")).toEqual(["A.1", "C.1", "B.1"]);
    expect(errors(doc)).toEqual([]);
    expect(validateDoc(doc, t).map((i) => i.message)).not.toContain("validate.multiWireCavity");
  });

  it("starts from the connector with most pins when none was chosen", () => {
    const doc = star(source, net("separate", { from: "GONE.9" }));
    connectNet(doc, "N");
    expect(goes(doc, "A")[0]).toMatch(/^F\./);
  });
});

describe("a daisy chain", () => {
  it("visits the devices in the order chosen", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("daisy", { order: ["C", "A", "B"] }));
    expect(connectNet(doc, "N")).toMatchObject({ added: 2, left: 1, splices: [] });
    expect(lengths(doc)).toEqual({ "A.1>C.1": 400, "A.1>B.1": 300 });
    expect(errors(doc)).toEqual([]);
  });

  it("goes in on one pin and out on the other where a device has two", () => {
    const two = [pin, { cav: "2", net: "N" }];
    const doc = star({ A: [pin], B: two, C: [pin] }, net("daisy", { order: ["A", "B", "C"] }));
    connectNet(doc, "N");
    expect(goes(doc, "B")).toEqual(["A.1", "C.1"]);
    expect(netState(doc, "N")!.islands).toHaveLength(1);
  });

  it("runs from one end of the harness to the other when no order was chosen", () => {
    const doc = star({ B: [pin], A: [pin], C: [pin] }, net("daisy"));
    doc.segments = [
      { id: "1", a: "nA", b: "nB", len: "100", refs: "" },
      { id: "2", a: "nB", b: "nC", len: "100", refs: "" },
    ];
    expect(chainOrder(doc, doc.nets![0]!, ["B", "A", "C"])).toEqual(["A", "B", "C"]);
  });

  it("will not slip a device into a chain already wired past it, except afresh", () => {
    const doc = star({ A: [pin], B: [{ cav: "1" }], C: [pin] }, net("daisy", { order: ["A", "B", "C"] }));
    connectNet(doc, "N");
    doc.tables.find((x) => x.title === "B")!.rows[0]![1] = "N";
    expect(connectNet(doc, "N")).toMatchObject({ added: 0, blocked: true });
    expect(connectNet(doc, "N", true)).toMatchObject({ added: 2, removed: 1, left: 1, blocked: false });
    expect(goes(doc, "B").sort()).toEqual(["A.1", "C.1"]);
  });

  it("removes the splice and the second rows when a net changes the way it is joined", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    doc.nets![0]!.join = "daisy";
    expect(connectNet(doc, "N", true)).toMatchObject({ removed: 3, added: 2, left: 1 });
    expect(doc.nodes.some((n) => n.style === "splice")).toBe(false);
    doc.nets![0]!.join = "splice";
    connectNet(doc, "N", true);
    expect(["A", "B", "C"].flatMap((c) => goes(doc, c))).toEqual(["S1", "S1", "S1"]);
  });
});

describe("half a length", () => {
  it("keeps the unit and the way it was written", () => {
    expect(["600 mm", "1,5 m", "7 ft", "25", "tbd", ""].map(halfLength)).toEqual([
      "300 mm",
      "0,75 m",
      "3.5 ft",
      "12.5",
      "",
      "",
    ]);
  });
});
