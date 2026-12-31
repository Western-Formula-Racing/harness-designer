import { describe, expect, it, vi } from "vitest";
import { findNode } from "@/core/doc";
import { chainOrder, connectNet } from "@/core/netconnect";
import { netState } from "@/core/nets";
import { routeWires, wireRowsWithLength } from "@/core/routing";
import type { HarnessDoc } from "@/core/types";
import { halfLength } from "@/core/spliceplace";
import { validateDoc } from "@/core/validate";
import { at, goes, star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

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
    expect(connectNet(doc, "N")).toMatchObject({
      added: 4,
      removed: 0,
      splices: [{ name: "S1", at: "junction", ends: ["A", "B", "C", "D"], stub: "0 mm" }],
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
      splices: [{ name: "S1" }],
      left: 1,
      blocked: false,
    });
  });

  it("divides a branch, and its length, when there is no junction", () => {
    const doc = star({ A: [pin, { cav: "2", net: "N" }], B: [pin] }, net("splice"));
    doc.nodes = doc.nodes.filter((n) => n.id !== "J");
    doc.segments = [{ id: "s", a: "nA", b: "nB", len: "1,5 m", refs: "" }];
    expect(connectNet(doc, "N")).toMatchObject({
      added: 3,
      splices: [{ name: "S1", split: { len: "1,5 m" } }],
    });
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

  it("is exact, so that the two are never more than the whole", () => {
    expect(
      [
        "0.0001 km",
        "0,00015 m",
        "0.0000001 km",
        "333 mm",
        "0.1 m",
        "1000.10 mm",
        "12345678901234567891 mm",
      ].map(halfLength),
    ).toEqual([
      "0.00005 km",
      "0,000075 m",
      "0.00000005 km",
      "166.5 mm",
      "0.05 m",
      "500.05 mm",
      "6172839450617283945.5 mm",
    ]);
  });
});

const free = (doc: HarnessDoc, name: string, row: number, heading: string, value: string): void => {
  const table = doc.tables.find((x) => x.title === name)!;
  table.rows[row]![table.head!.indexOf(heading)] = value;
};

describe("what connecting must never do", () => {
  it("take a working net apart when it cannot be put together again", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ ...pin, to: "X1", pin: "9" }] }, net("splice"));
    connectNet(doc, "N");
    const before = JSON.stringify(doc);
    for (const join of ["splice", "separate"] as const) {
      doc.nets![0]!.join = join;
      expect(connectNet(doc, "N", true)).toMatchObject({
        added: 0,
        removed: 0,
        blocked: true,
        stuck: ["D.1"],
      });
    }
    doc.nets![0]!.join = "splice";
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("reuse the name of a splice that was deleted but is still written in a table", () => {
    const doc = star(
      { A: [pin, { cav: "2", to: "S1" }], B: [pin, { cav: "2", to: "S1" }], C: [pin] },
      net("splice"),
    );
    expect(connectNet(doc, "N").splices).toMatchObject([{ name: "S2" }]);
    expect(at(doc, "A", 1, "Net")).toBe("");
  });

  it("lose what is written in a second row", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("daisy", { order: ["A", "B", "C"] }));
    connectNet(doc, "N");
    free(doc, "B", 1, "Wire type", "TXL");
    doc.nets![0]!.join = "splice";
    connectNet(doc, "N", true);
    const table = doc.tables.find((x) => x.title === "B")!;
    expect(table.rows.some((r) => r.includes("TXL"))).toBe(true);
  });

  it("write a wire to a name that cannot be read back", () => {
    const doc = star({ "ECU A": [pin], B: [pin], C: [pin] }, net("splice"));
    expect(connectNet(doc, "N")).toMatchObject({ added: 1, unwritable: ["ECU A.1"], left: 2 });
    expect(goes(doc, "ECU A")).toEqual([""]);
  });

  it("keep quiet about ends of different sizes", () => {
    const doc = star({ A: [pin], B: [pin] }, net("splice"));
    free(doc, "A", 0, "Section", "0.5 mm²");
    free(doc, "B", 0, "Section", "4 mm²");
    expect(connectNet(doc, "N").differ).toEqual(["A.1 / B.1"]);
  });

  it("give one wire two colours", () => {
    const doc = star({ A: [pin], B: [{ ...pin, color: "blue" }] }, net("separate", { from: "A.1" }));
    connectNet(doc, "N");
    expect([at(doc, "A", 0, "Colour"), at(doc, "B", 0, "Colour")]).toEqual(["blue", "blue"]);
  });

  it("put the splices of many nets on top of each other", () => {
    const cavities = Array.from({ length: 14 }, (_, i) => ({ cav: String(i + 1), net: `N${i}` }));
    const doc = star({ A: cavities, B: cavities, C: cavities, D: cavities });
    for (const n of [...doc.nets!]) connectNet(doc, n.name);
    const splices = doc.nodes.filter((n) => n.style === "splice");
    expect(splices).toHaveLength(14);
    for (const a of splices) {
      for (const b of splices) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(20);
    }
  });
});

describe("wiring afresh what cannot be wired again", () => {
  it.each(["splice", "separate", "daisy"])("keeps a wire between parts no branch joins (%s)", (join) => {
    const doc = star({ A: [{ ...pin, to: "B", pin: "1" }], B: [{ ...pin, to: "A", pin: "1" }] }, net(join));
    // B on a branch of its own, with nothing between it and A
    doc.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    doc.segments.find((s) => s.id === "sB")!.b = "K";
    const before = JSON.stringify(doc);
    expect(connectNet(doc, "N", true)).toMatchObject({ blocked: true, apart: ["A.1", "B.1"], left: 1 });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("keeps a wire to a cavity whose name only the PIN column can hold", () => {
    const doc = star(
      { A: [{ ...pin, to: "B", pin: "A-1" }], B: [{ cav: "A-1", net: "N", to: "A", pin: "1" }], C: [pin] },
      net("splice"),
    );
    const before = JSON.stringify(doc);
    expect(connectNet(doc, "N", true)).toMatchObject({ blocked: true, apart: ["A.1", "B.A-1"] });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("keeps what is written after the name of a splice", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    free(doc, "A", 0, "To", "S1 → W1");
    connectNet(doc, "N", true);
    expect([goes(doc, "A"), goes(doc, "B"), goes(doc, "C")]).toEqual([["S1 → W1"], ["S1"], ["S1"]]);
  });

  it("gives the colour of one wire to no other, however often it is done", () => {
    const two = [pin, { cav: "2", net: "N" }];
    const doc = star(
      { A: [{ ...pin, to: "W1" }, two[1]!], B: two, C: [pin] },
      net("separate", { from: "A.1" }),
    );
    doc.nodes.push({ id: "w", x: 9, y: 9, kind: "connector", name: "W1", style: "ring", refs: "" });
    connectNet(doc, "N");
    const blue = (): number => doc.tables.flatMap((x) => x.rows).filter((r) => r.includes("blue")).length;
    const c = doc.tables.find((x) => x.title === "C")!.rows[0]!;
    c[2] = "blue";
    const start = doc.tables.find((x) => x.title === "A")!.rows.find((r) => r[5] === "C.1" || r[5] === "C")!;
    start[2] = "blue";
    connectNet(doc, "N", true);
    const once = JSON.stringify(doc);
    expect(blue()).toBeLessThanOrEqual(2);
    connectNet(doc, "N", true);
    expect(JSON.stringify(doc)).toBe(once);
  });
});

describe("a splice the bundle runs on from", () => {
  const through = (): HarnessDoc => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ cav: "1" }] }, net("splice"));
    connectNet(doc, "N");
    const splice = doc.nodes.find((n) => n.name === "S1")!;
    // the branch of D now starts at the splice, which makes it a junction to the drawing
    doc.segments.find((s) => s.id === "sD")!.b = splice.id;
    splice.kind = "junction";
    return doc;
  };

  it("still joins its wires, and still cuts them there", () => {
    const doc = through();
    expect(netState(doc, "N")!.islands).toHaveLength(1);
    expect(lengths(doc)["A.1>S1"]).toBe(100);
  });

  it("shows a short between two nets that meet there", () => {
    const doc = through();
    doc.nets!.push({ name: "GND", color: "black", join: "splice" });
    const table = doc.tables.find((x) => x.title === "C")!;
    table.rows[0]![1] = "GND";
    expect(validateDoc(doc, t).map((i) => i.message)).toContain("validate.netShort");
  });

  it("becomes a plain junction, with its branches, when its wires are gone", () => {
    const doc = through();
    const count = doc.segments.length;
    doc.nets![0]!.join = "daisy";
    expect(connectNet(doc, "N", true)).toMatchObject({ removed: 3, added: 2, left: 1 });
    expect(doc.segments).toHaveLength(count);
    expect(doc.nodes.some((n) => n.name === "S1" || n.style === "splice")).toBe(false);
  });
});

describe("a branch of no length", () => {
  it("is nothing to cut at a splice, and a field to fill in where only 0 is written", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    const stub = doc.segments.find((s) => s.len === "0 mm")!;
    expect(lengths(doc)["A.1>S1"]).toBe(100);
    stub.len = "0";
    expect(lengths(doc)["A.1>S1"]).toBeUndefined();
  });
});
