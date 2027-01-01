/** Splices on wires that are no CAN bus: which wires there are, where the splice goes, what is cut and what stays. */
import { describe, expect, it } from "vitest";
import { addCable, cableStates, cutLengths, findCable, setGround } from "@/core/cables";
import {
  addLineNodes,
  canTrunks,
  cutLength,
  freePins,
  lineSpliceOfTable,
  netOfSplice,
  spliceLine,
  wireLines,
  type Line,
  type LineNode,
  type SpliceOutcome,
} from "@/core/cansplice";
import { isLineSplice, isSpliceNode, WIRE_SPLICE } from "@/core/doc";
import { cableLines, routedWireList } from "@/core/factories";
import { measureLine, placeOn, type SplicePlace } from "@/core/lineplace";
import { normalizeDoc } from "@/core/normalize";
import { deleteConnector, deleteFromSheet } from "@/core/rewire";
import { routeWires, wireRowsWithLength } from "@/core/routing";
import { outdatedWireLists } from "@/core/sheetlist";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { wireListRows } from "@/core/wirelist";
import { t } from "@/i18n";

interface Pin {
  cav: string;
  net?: string;
  color?: string;
  len?: string;
  to?: string;
  pin?: string;
  cable?: string;
}

const HEAD = ["Cavity", "Net", "Colour", "Section", "Length (mm)", "To", "PIN", "Cable"];
const table = (name: string, pins: Pin[]) => ({
  id: `t${name}`,
  x: 0,
  y: 0,
  kind: "table",
  title: name,
  node: `n${name}`,
  head: HEAD,
  rows: pins.map((p) => [
    p.cav,
    p.net ?? "",
    p.color ?? "",
    "0.5",
    p.len ?? "",
    p.to ?? "",
    p.pin ?? "",
    p.cable ?? "",
  ]),
});

/** A and B at the ends of a bundle of three branches (200, 1000 and 300 mm), C with free pins beside it. */
function bundle(a: Pin[], b: Pin[], c: Pin[] = [{ cav: "1" }, { cav: "2" }], extra = {}): HarnessDoc {
  const node = (id: string, x: number, y = 0, kind = "connector") => ({
    id: `n${id}`,
    x,
    y,
    kind,
    name: kind === "connector" ? id : "",
  });
  return normalizeDoc({
    nodes: [
      node("A", 0),
      node("J", 200, 0, "junction"),
      node("K", 1200, 0, "junction"),
      node("B", 1500),
      node("C", 600, 400),
    ],
    segments: [
      { id: "first", a: "nA", b: "nJ", len: "200 mm" },
      // drawn against the way the wires are written
      { id: "middle", a: "nK", b: "nJ", len: "1000 mm" },
      { id: "last", a: "nK", b: "nB", len: "300 mm" },
    ],
    tables: [table("A", a), table("B", b), table("C", c)],
    nets: ["5V", "GND", "CAN_H", "CAN_L"].map((name) => ({ name, color: "", join: "splice" })),
    ...extra,
  });
}

const supply = (len = ""): HarnessDoc =>
  bundle(
    [{ cav: "1", net: "5V", color: "red", len, to: "B", pin: "1" }],
    [{ cav: "1", net: "5V", color: "red", len, to: "A", pin: "1" }],
  );

const SPOT = { segment: "middle", share: 0.75 };
const middle = (doc: HarnessDoc, line: Line): SplicePlace => placeOn(doc, line, SPOT, null)!;
const to = (connector: string, pin = "1", stub = ""): LineNode => ({ connector, pins: { "1": pin }, stub });
function cut(doc: HarnessDoc, nodes: LineNode[] = [], net = "5V", segment = "middle"): SpliceOutcome {
  const line = wireLines(doc, segment).find((w) => w.net === net)!;
  const at = segment === "middle" ? middle(doc, line) : placeOn(doc, line, { segment, share: 0.5 }, null)!;
  return spliceLine(doc, t, at, line, nodes);
}
function done(outcome: SpliceOutcome): SpliceOutcome & { ok: true } {
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome;
}
const wires = (doc: HarnessDoc): Record<string, number | null> => {
  const routes = routeWires(doc);
  const cuts = cutLengths(doc, routes);
  return Object.fromEntries(
    routes.map(({ wire }) => [[wire.from, wire.to].sort().join(" "), cuts.get(wire.index)!.mm]),
  );
};
const problems = (doc: HarnessDoc): string[] =>
  validateDoc(doc, (key) => key).map((i) => `${i.rule} ${i.message}`);
const rowsOf = (doc: HarnessDoc, name: string): string[][] => doc.tables.find((x) => x.title === name)!.rows;
const len = (doc: HarnessDoc, a: string, b: string): string =>
  doc.segments.find((s) => [s.a, s.b].includes(a) && [s.a, s.b].includes(b))!.len;

describe("the wires of a branch", () => {
  const mixed = (): HarnessDoc =>
    bundle(
      [
        { cav: "1", net: "GND", color: "black", to: "B", pin: "1" },
        { cav: "2", net: "5V", color: "red", to: "B", pin: "2" },
        { cav: "3", net: "5V", color: "red", to: "B", pin: "3" },
        { cav: "4", net: "CAN_H", color: "white", to: "B", pin: "4" },
        { cav: "5", net: "CAN_L", color: "blue", to: "B", pin: "5" },
        { cav: "6", color: "green", to: "B", pin: "6" },
      ],
      ["1", "2", "3", "4", "5", "6"].map((cav) => ({ cav, to: "A", pin: cav })),
    );

  it("are each listed with their net, colour and ends, and a CAN pair is not among them", () => {
    const list = wireLines(mixed(), "middle").map((w) => [w.net, w.color, w.wires["1"], w.ends]);
    expect(list).toEqual([
      ["5V", "red", ["A.2", "B.2"], ["A", "B"]],
      ["5V", "red", ["A.3", "B.3"], ["A", "B"]],
      ["GND", "black", ["A.1", "B.1"], ["A", "B"]],
      ["", "green", ["A.6", "B.6"], ["A", "B"]],
    ]);
    expect(canTrunks(mixed(), "middle")).toHaveLength(1);
  });

  it("and a CAN pair beside them are told from the same end", () => {
    const pins = (other: string): Pin[] =>
      ["CAN_H", "CAN_L", "5V"].map((net, i) => ({ cav: `${i + 1}`, net, to: other, pin: `${i + 1}` }));
    const doc = bundle(pins("B"), pins("A"));
    // the names are the other way round in the alphabet
    doc.nodes.find((n) => n.name === "A")!.name = "Z";
    doc.tables.find((x) => x.title === "A")!.title = "Z";
    for (const row of rowsOf(doc, "B")) row[5] = "Z";
    const [bus, wire] = [canTrunks(doc, "middle")[0]!, wireLines(doc, "middle")[0]!];
    expect([bus.ends, bus.forward, bus.wires["H"]]).toEqual([["Z", "B"], false, ["Z.1", "B.1"]]);
    expect([wire.ends, wire.forward]).toEqual([["Z", "B"], false]);
  });

  it("include half a CAN pair, which is no bus to be spliced", () => {
    const doc = bundle(
      [{ cav: "1", net: "CAN_H", to: "B", pin: "1" }],
      [{ cav: "1", net: "CAN_H", to: "A", pin: "1" }],
    );
    expect(wireLines(doc, "middle").map((w) => w.net)).toEqual(["CAN_H"]);
    expect(canTrunks(doc, "middle")).toEqual([]);
  });

  it("leave out H and L from one CAN splice to the next, which a drawing without nets has no name for", () => {
    const pins = (other: string): Pin[] =>
      ["white", "blue"].map((color, i) => ({ cav: `${i + 1}`, color, to: other, pin: `${i + 1}` }));
    const doc = bundle(pins("B"), pins("A"), undefined, { nets: undefined });
    for (const x of doc.tables.filter((one) => one.title !== "C")) {
      x.head![1] = "Function";
      ["CAN High", "CAN Low"].forEach((name, i) => (x.rows[i]![1] = name));
    }
    for (const segment of ["middle", "last"]) {
      const [bus] = canTrunks(doc, segment);
      done(spliceLine(doc, t, placeOn(doc, bus!, { segment, share: 0.5 }, null)!, bus!, []));
    }
    const between = doc.segments.filter((s) => canTrunks(doc, s.id).some((l) => l.ends.join() === "S1,S2"));
    expect(between.length).toBeGreaterThan(0);
    for (const s of doc.segments) expect(wireLines(doc, s.id)).toEqual([]);
  });

  it("are none on a branch with no wires, or one that is gone", () => {
    expect(wireLines(bundle([{ cav: "1" }], [{ cav: "1" }]), "middle")).toEqual([]);
    expect(wireLines(supply(), "gone")).toEqual([]);
  });

  it("say which way the branch is drawn along them", () => {
    const [line] = wireLines(supply(), "middle");
    expect(line!.forward).toBe(false);
    expect(wireLines(supply(), "first")[0]!.forward).toBe(true);
  });
});

describe("where along a line a splice goes", () => {
  const place = (at: number | null, edit: (doc: HarnessDoc) => void = () => {}, total?: number) => {
    const doc = supply();
    edit(doc);
    return placeOn(doc, wireLines(doc, "middle")[0]!, SPOT, at, total);
  };
  const unmeasured = (id: string) => (doc: HarnessDoc) =>
    void (doc.segments.find((s) => s.id === id)!.len = "");

  it("is measured from the first end, whichever way the branch is drawn", () => {
    const doc = supply();
    const [line] = wireLines(doc, "middle");
    // three quarters along a branch drawn from K to J is a quarter along it from J
    expect(measureLine(doc, line!, SPOT)).toEqual({ from: 200, after: 300, at: 450, total: 1500 });
    expect(place(null)).toEqual({ ...SPOT, lengths: ["750 mm", "250 mm"] });
  });

  it("is on whichever branch a typed distance reaches, or at the junction it ends at", () => {
    expect(place(100)).toEqual({ segment: "first", share: 0.5, lengths: ["100 mm", "100 mm"] });
    expect(place(437)).toEqual({ segment: "middle", share: 1 - 0.237, lengths: ["763 mm", "237 mm"] });
    expect(place(1350)).toEqual({ segment: "last", share: 0.5, lengths: ["150 mm", "150 mm"] });
    expect(place(200)).toEqual({ node: "nJ" });
  });

  it("is nowhere for a distance that is not on the line", () => {
    for (const at of [0, -5, 1500, 1501]) expect(place(at), String(at)).toBeNull();
  });

  it("does not take the branch that shows another splice for a part of the way", () => {
    const doc = supply();
    done(cut(doc));
    const line = wireLines(doc, "first")[0]!;
    const spot = { segment: "first", share: 0.5 };
    expect(measureLine(doc, line, spot).total).toBe(450);
    expect(placeOn(doc, line, spot, 450)).toBeNull();
    expect(placeOn(doc, line, spot, 449)).not.toBeNull();
  });

  it("gives the branch its length from that of the whole line wherever the splice goes", () => {
    for (const [at, lens] of [
      [100, ["100 mm", "1200 mm", "300 mm", "100 mm", "0 mm"]],
      [200, ["200 mm", "1200 mm", "300 mm", "0 mm"]],
    ] as const) {
      const doc = supply();
      unmeasured("middle")(doc);
      const line = wireLines(doc, "middle")[0]!;
      done(spliceLine(doc, t, placeOn(doc, line, SPOT, at, 1700)!, line, []));
      expect(doc.segments.map((s) => s.len)).toEqual(lens);
    }
  });

  it("leaves something of the branch on both sides of a click near its end", () => {
    expect(cutLength("1990 mm", 0.985)).toEqual(["1960 mm", "30 mm"]);
    expect(cutLength("1000 mm", 0.9999)).toEqual(["999.9 mm", "0.1 mm"]);
  });

  it("takes the length of the whole line for the one branch that has none", () => {
    expect(place(450, unmeasured("middle"), 1700)).toEqual({
      segment: "middle",
      share: 1 - 250 / 1200,
      lengths: ["950 mm", "250 mm"],
    });
    expect(place(null, unmeasured("middle"), 500)).toBeNull();
  });

  it("says only what is known of a branch with no length", () => {
    expect(place(null, unmeasured("middle"))).toEqual({ ...SPOT, lengths: ["", ""] });
    expect(place(450, unmeasured("middle"))).toEqual({ ...SPOT, lengths: ["", "250 mm"] });
    expect(place(450, unmeasured("first"))).toBeNull();
    const doc = supply();
    unmeasured("middle")(doc);
    const known = measureLine(doc, wireLines(doc, "middle")[0]!, SPOT);
    expect(known).toEqual({ from: 200, after: 300, at: null, total: null });
  });
});

describe("splicing a wire", () => {
  it("joins both halves and what is connected at one joint", () => {
    const doc = supply();
    const out = done(cut(doc, [to("C")]));
    expect(out).toMatchObject({ name: "S1", made: [] });
    const splice = doc.nodes.find((n) => n.id === out.splice)!;
    expect([splice.style, isLineSplice(splice), isSpliceNode(splice)]).toEqual([WIRE_SPLICE, true, true]);
    expect(Object.keys(wires(doc)).sort()).toEqual(["A.1 S1.1", "B.1 S1.1", "C.1 S1.1"]);
    expect(rowsOf(doc, "C")[0]!.slice(0, 7)).toEqual(["1", "5V", "red", "0.5", "", "S1", "1"]);
    expect(netOfSplice(doc, out.splice)).toBe("5V");
    expect(lineSpliceOfTable(doc, doc.tables.at(-1)!.id)?.id).toBe(out.splice);
    expect(problems(doc)).toEqual([]);
  });

  it("writes no cut length that nobody typed, and the one of a stub that somebody did", () => {
    const doc = supply();
    done(cut(doc, [to("C", "1", "150")]));
    expect(wires(doc)).toEqual({ "A.1 S1.1": null, "B.1 S1.1": null, "C.1 S1.1": 150 });
    expect(rowsOf(doc, "C")[0]![4]).toBe("150");
    expect(len(doc, "nC", doc.segments.at(-1)!.a)).toBe("150 mm");
  });

  it("takes no stub for a connector that is on the bundle already, whose wire runs along it", () => {
    const doc = supply();
    doc.segments.push({ id: "c", a: "nC", b: "nK", len: "500 mm", refs: "" });
    done(cut(doc, [to("C", "1", "150")]));
    expect(wires(doc)["C.1 S1.1"]).toBeNull();
    expect(doc.segments.find((s) => s.id === "c")!.len).toBe("500 mm");
  });

  it("forgets the length of the whole wire, which is that of neither half, and says so", () => {
    const doc = supply("1500");
    expect(done(cut(doc)).unmeasured).toBe(true);
    expect(wires(doc)).toEqual({ "A.1 S1.1": null, "B.1 S1.1": null });
  });

  it("can be done again between two splices, and next to a plain one", () => {
    const doc = supply();
    done(cut(doc));
    const beyond = wireLines(doc, "last")[0]!;
    done(spliceLine(doc, t, placeOn(doc, beyond, { segment: "last", share: 0.5 }, null)!, beyond, []));
    expect(Object.keys(wires(doc)).sort()).toEqual(["A.1 S1.1", "B.1 S2.1", "S1.1 S2.1"]);
    expect(problems(doc)).toEqual([]);

    const plain = bundle([{ cav: "1", net: "5V", to: "B" }], [{ cav: "1" }]);
    Object.assign(
      plain.nodes.find((n) => n.name === "B")!,
      { style: "splice" },
    );
    plain.tables = plain.tables.filter((x) => x.title !== "B");
    const line = wireLines(plain, "middle")[0]!;
    done(spliceLine(plain, t, middle(plain, line), line, []));
    expect(Object.keys(wires(plain)).sort()).toEqual(["A.1 S1.1", "B S1.1"]);
  });

  it("goes at a junction that is there without cutting a branch", () => {
    const doc = supply();
    const line = wireLines(doc, "middle")[0]!;
    done(spliceLine(doc, t, placeOn(doc, line, SPOT, 200)!, line, []));
    expect(doc.segments.map((s) => s.len).sort()).toEqual(["0 mm", "1000 mm", "200 mm", "300 mm"]);
    expect(routeWires(doc).every((r) => r.path.length > 0)).toBe(true);
  });

  it("connects several things at once, two pins of one connector and new ones among them", () => {
    const doc = supply();
    const out = done(cut(doc, [to("C", "1"), to("C", "2"), to("DAQ", "7"), to("DAQ", "9")]));
    expect(out.made).toHaveLength(1);
    expect(rowsOf(doc, "DAQ").map((r) => r[0])).toEqual(["7", "9"]);
    expect(Object.keys(wires(doc))).toHaveLength(6);
    expect(problems(doc)).toEqual([]);
  });

  it("gives a splice another name than a connector about to be made", () => {
    const doc = supply();
    expect(done(cut(doc, [to("S1")])).name).toBe("CS1");
    expect(Object.keys(wires(doc)).sort()).toEqual(["A.1 CS1.1", "B.1 CS1.1", "CS1.1 S1.1"]);
  });

  it("is empty until something is connected later", () => {
    const doc = supply();
    const { splice } = done(cut(doc));
    expect(problems(doc)).toEqual([]);
    done(addLineNodes(doc, t, splice, [to("C", "2", "80")]));
    expect(wires(doc)).toMatchObject({ "C.2 S1.1": 80 });
    expect(rowsOf(doc, "S1").map((r) => r[0])).toEqual(["1", "1", "1"]);
  });

  it("changes nothing when it cannot be done, and says what about", () => {
    const busy = [{ cav: "1", to: "Z9" }, { cav: "2", net: "GND" }, { cav: "3" }];
    const cases: [LineNode[], object][] = [
      [[to("C", "1")], { reason: "occupied", pin: "C.1" }],
      [[to("C", "2")], { reason: "net", pin: "C.2" }],
      [[to("C", "3"), to("C", "3")], { reason: "occupied", pin: "C.3" }],
      [[to("C", "")], { reason: "pins", connector: "C" }],
      [[to("no good")], { reason: "name", connector: "no good" }],
      [[to("C", "3", "long")], { reason: "stub", connector: "C" }],
      [[to("C", "3"), to("C", "1")], { reason: "occupied", pin: "C.1" }],
    ];
    for (const [nodes, said] of cases) {
      const doc = supply();
      doc.tables.find((x) => x.title === "C")!.rows = normalizeDoc({
        tables: [table("C", busy)],
      }).tables[0]!.rows;
      const before = JSON.stringify(doc);
      expect(cut(doc, nodes)).toEqual({ ok: false, ...said });
      expect(JSON.stringify(doc)).toBe(before);
    }
  });

  it("is refused when the wire went elsewhere in the meantime", () => {
    const doc = supply();
    const line = wireLines(doc, "middle")[0]!;
    const at = middle(doc, line);
    for (const name of ["A", "B"]) rowsOf(doc, name)[0]!.splice(5, 2, "", "");
    const before = JSON.stringify(doc);
    expect(spliceLine(doc, t, at, line, [])).toEqual({ ok: false, reason: "gone" });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("offers the free pin of a connector that is on the same net", () => {
    const doc = bundle([], [], [{ cav: "1", net: "GND" }, { cav: "2", net: "5v" }, { cav: "3" }]);
    expect(freePins(doc, "C", ["1"], "5V")).toEqual({ "1": "2" });
    expect(freePins(doc, "C", ["1"], "")).toEqual({});
    expect(freePins(doc, "nowhere", ["1"], "5V")).toEqual({});
  });

  it("neither offers nor takes a pin whose wire is written at its other end only", () => {
    const doc = bundle(
      [
        { cav: "1", net: "5V", to: "B", pin: "1" },
        { cav: "2", to: "C", pin: "2" },
      ],
      [{ cav: "1", net: "5V", to: "A", pin: "1" }],
      [
        { cav: "2", net: "5V" },
        { cav: "3", net: "5V" },
      ],
    );
    expect(freePins(doc, "C", ["1"], "5V")).toEqual({ "1": "3" });
    expect(cut(doc, [to("C", "2")])).toEqual({ ok: false, reason: "occupied", pin: "C.2" });
  });
});

describe("taking the splice out again", () => {
  it("joins the wire as it was, from the splice or its table, and lets go of what was on it", () => {
    for (const from of ["node", "table"] as const) {
      const doc = supply();
      const { splice } = done(cut(doc, [to("C")]));
      deleteFromSheet(doc, from, from === "node" ? splice : lineTable(doc));
      expect(Object.keys(wires(doc))).toEqual(["A.1 B.1"]);
      expect(rowsOf(doc, "C")[0]!.slice(4, 7)).toEqual(["", "", ""]);
    }
  });
  const lineTable = (doc: HarnessDoc): string => doc.tables.find((x) => x.title === "S1")!.id;

  it("adds up two halves that were measured, and has no length with only one", () => {
    for (const [near, far, whole] of [
      ["460", "1060", 1520],
      ["460", "", null],
    ] as const) {
      const doc = supply();
      done(cut(doc));
      rowsOf(doc, "A")[0]![4] = near;
      rowsOf(doc, "B")[0]![4] = far;
      const removed = deleteConnector(doc, "S1", doc.nodes.find((n) => n.name === "S1")!.id);
      expect(wires(doc)).toEqual({ "A.1 B.1": whole });
      expect(!!removed.unmeasured).toBe(whole === null);
    }
  });

  it("joins what is left of a row of splices", () => {
    const doc = supply();
    done(cut(doc));
    const beyond = wireLines(doc, "last")[0]!;
    done(spliceLine(doc, t, placeOn(doc, beyond, { segment: "last", share: 0.5 }, null)!, beyond, [to("C")]));
    deleteConnector(doc, "S1", doc.nodes.find((n) => n.name === "S1")!.id);
    expect(Object.keys(wires(doc)).sort()).toEqual(["A.1 S2.1", "B.1 S2.1", "C.1 S2.1"]);
  });

  it("is one undo step each way", () => {
    const store = new Store();
    store.edit((doc) => void Object.assign(doc, supply()));
    const before = JSON.stringify(store.doc);
    store.edit((doc) => void done(cut(doc, [to("C", "1", "90"), to("NEW")])));
    const after = JSON.stringify(store.doc);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
  });
});

describe("a wire of a cable", () => {
  /** 5V and GND in one cable from A to B, with the length typed for the wire given. */
  const cabled = (typed?: "5V" | "GND"): HarnessDoc => {
    const pins = (other: string): Pin[] =>
      ["5V", "GND"].map((net, i) => ({
        cav: String(i + 1),
        net,
        color: net === "5V" ? "red" : "black",
        len: net === typed ? "1500" : "",
        to: other,
        pin: String(i + 1),
        cable: "W1",
      }));
    const doc = bundle(pins("B"), pins("A"), undefined, { cables: [] });
    addCable(doc, "W1", "shielded");
    findCable(doc, "W1")!.cores = 2;
    setGround(doc, "W1", "A", "");
    return doc;
  };

  it("is cut inside it, and the cable goes on whole", () => {
    for (const typed of ["5V", "GND"] as const) {
      const doc = cabled(typed);
      const before = structuredClone(doc.cables);
      expect(done(cut(doc, [to("C", "1", "90")])).unmeasured).toBeUndefined();
      expect(doc.cables).toEqual(before);
      const [state] = cableStates(doc);
      expect([state!.ends, state!.lengthMm, state!.runs.length]).toEqual([["A", "B"], 1500, 2]);
      // the halves are nobody's measure yet, and the stub is a wire of its own
      expect(wires(doc)).toEqual({ "A.1 S1.1": null, "B.1 S1.1": null, "A.2 B.2": 1500, "C.1 S1.1": 90 });
      expect(rowsOf(doc, "C")[0]![7]).toBe("");
      expect(problems(doc).filter((p) => !p.includes("shield"))).toEqual([]);
    }
  });

  const typeAt = (doc: HarnessDoc, name: string, cav: string, far: string, mm: string): void => {
    rowsOf(doc, name).find((r) => r[0] === cav && (r[5] === far || r[6] === far))![4] = mm;
  };
  const splitAt = (doc: HarnessDoc, a: string, b: string, segment: string): SpliceOutcome & { ok: true } => {
    const line = wireLines(doc, segment).find(
      (w) => [...w.wires["1"]!].sort().join(" ") === [a, b].sort().join(" "),
    )!;
    return done(spliceLine(doc, t, placeOn(doc, line, { segment, share: 0.5 }, null)!, line, []));
  };

  it("keeps the length of a piece out of the cable when the piece is cut again", () => {
    for (const typed of [undefined, "GND"] as const) {
      const doc = cabled(typed);
      done(cut(doc));
      typeAt(doc, "A", "1", "S1", "90");
      expect(splitAt(doc, "A.1", "S1.1", "first").unmeasured).toBe(true);
      const mm = typed ? 1500 : null;
      expect(wires(doc)).toEqual({ "A.1 S2.1": null, "S1.1 S2.1": null, "B.1 S1.1": null, "A.2 B.2": mm });
      expect(cableStates(doc)[0]!.lengthMm).toBe(mm);
    }
  });

  it("gives its length to no wire that goes somewhere else under the same cable name", () => {
    const doc = cabled("5V");
    // GND goes to C instead, so there is no cable that can be made
    rowsOf(doc, "A")[1]!.splice(5, 2, "C", "1");
    rowsOf(doc, "B")[1]!.splice(4, 4, "", "", "", "");
    rowsOf(doc, "C")[0]!.splice(4, 4, "", "A", "2", "W1");
    doc.segments.push({ id: "c", a: "nK", b: "nC", len: "400 mm", refs: "" });
    const { splice, unmeasured } = done(cut(doc));
    expect(unmeasured).toBe(true);
    expect(wires(doc)["A.2 C.1"]).toBeNull();
    deleteFromSheet(doc, "node", splice);
    expect(wires(doc)).toEqual({ "A.1 B.1": null, "A.2 C.1": null });
  });

  it("does not settle which of two lengths was right by being cut", () => {
    const differ = cabled("5V");
    for (const name of ["A", "B"]) rowsOf(differ, name)[1]![4] = "1600";
    expect(cableStates(differ)[0]!.lengthMm).toBeNull();
    const { splice, unmeasured } = done(cut(differ));
    expect([unmeasured, cableStates(differ)[0]!.lengthMm]).toEqual([true, null]);
    deleteFromSheet(differ, "node", splice);
    expect(wires(differ)).toEqual({ "A.1 B.1": null, "A.2 B.2": null });

    const ends = cabled("5V");
    rowsOf(ends, "B")[0]![4] = "1700";
    expect(done(cut(ends)).unmeasured).toBe(true);
    expect([cableStates(ends)[0]!.lengthMm, wires(ends)["A.2 B.2"]]).toEqual([null, null]);
  });

  it("adds up two pieces of a wire that is still cut somewhere else", () => {
    const doc = cabled("GND");
    done(cut(doc));
    const { splice } = splitAt(doc, "A.1", "S1.1", "first");
    typeAt(doc, "A", "1", "S2", "90");
    typeAt(doc, "S1", "1", "S2", "800");
    const removed = deleteFromSheet(doc, "node", splice);
    expect(removed.unmeasured).toBeUndefined();
    expect(wires(doc)).toEqual({ "A.1 S1.1": 890, "B.1 S1.1": null, "A.2 B.2": 1500 });
  });

  it("keeps the cable's length where only one of its tables has a column for it", () => {
    const doc = cabled("5V");
    const a = doc.tables.find((x) => x.title === "A")!;
    a.head!.splice(4, 1);
    for (const row of a.rows) row.splice(4, 1);
    expect(done(cut(doc)).unmeasured).toBeUndefined();
    expect([cableStates(doc)[0]!.lengthMm, wires(doc)["A.2 B.2"]]).toEqual([1500, 1500]);

    const b = doc.tables.find((x) => x.title === "B")!;
    b.head!.splice(4, 1);
    for (const row of b.rows) row.splice(4, 1);
    expect(cableStates(doc)[0]!.lengthMm).toBeNull();
  });

  it("says so when the cable has no other wire to hold its length", () => {
    const doc = cabled("5V");
    done(cut(doc, [], "GND", "last"));
    expect(done(cut(doc)).unmeasured).toBe(true);
    expect(cableStates(doc)[0]!.lengthMm).toBeNull();
  });

  it("is cut with its cable where no wire of it goes on past the splice", () => {
    const doc = cabled();
    for (const name of ["A", "B"]) rowsOf(doc, name)[1]![7] = "";
    done(cut(doc));
    expect(doc.cables!.map((c) => c.name)).toHaveLength(2);
    // somebody calls the second piece what the first one is called
    for (const row of [...rowsOf(doc, "S1"), ...rowsOf(doc, "B")]) if (row[7]) row[7] = "W1";
    expect(cableStates(doc)[0]!).toMatchObject({ ends: null, lengthMm: null });
  });

  it("has its pieces in the wire list with the cable, each with the length typed for it", () => {
    const doc = cabled("GND");
    done(cut(doc));
    rowsOf(doc, "A")[0]![4] = "460";
    const { wires: listed, cables } = routedWireList(t, doc);
    const lengths = wireListRows(listed, cables).map((r) => r[6]);
    const within = cableLines(t, doc)[0]!.within;
    expect(lengths).toEqual(["1.5 m", "460 mm", within, within]);
  });

  it("does not make a wire list look out of date for a piece with no length", () => {
    const doc = cabled("GND");
    done(cut(doc));
    const { wires: listed, cables } = routedWireList(t, doc);
    const list = {
      id: "list",
      x: 0,
      y: 0,
      kind: "table" as const,
      title: t("table.title.wirelist"),
      head: ["#", "From", "To", "Function", "Colour", "Section", "Length", "Net", "Cable"],
      rows: wireListRows(listed, cables),
    };
    doc.tables.push(list);
    expect(outdatedWireLists(t, doc, routeWires(doc), cableStates(doc))).toEqual([]);
  });

  it("is whole again, with the cable as it was, when the splice goes", () => {
    for (const typed of ["5V", "GND", undefined] as const) {
      const doc = cabled(typed);
      const before = structuredClone(doc.cables);
      const { splice } = done(cut(doc, [to("C")]));
      const removed = deleteFromSheet(doc, "node", splice);
      expect(removed.unmeasured).toBeUndefined();
      expect(doc.cables).toEqual(before);
      const mm = typed ? 1500 : null;
      expect(wires(doc)).toEqual({ "A.1 B.1": mm, "A.2 B.2": mm });
      expect(wireRowsWithLength(doc).map((w) => w.cable)).toEqual(["W1", "W1"]);
    }
  });

  it("leaves the cable whole when each of its wires has a splice of its own", () => {
    const doc = cabled();
    done(cut(doc));
    done(cut(doc, [], "GND", "last"));
    const [state] = cableStates(doc);
    expect([state!.ends, state!.runs.map((run) => run.length)]).toEqual([
      ["A", "B"],
      [2, 2],
    ]);
  });

  it("leaves a cable whole that has more in it than the pair of a bus", () => {
    const pins = (other: string): Pin[] =>
      ["CAN_H", "CAN_L", "5V"].map((net, i) => ({
        cav: String(i + 1),
        net,
        to: other,
        pin: String(i + 1),
        cable: "W1",
      }));
    const doc = bundle(pins("B"), pins("A"), undefined, { cables: [{ name: "W1" }] });
    const [bus] = canTrunks(doc, "middle");
    done(
      spliceLine(doc, t, middle(doc, bus!), bus!, [{ connector: "C", pins: { H: "1", L: "2" }, stub: "" }]),
    );
    expect(cableStates(doc).map((s) => [s.cable.name, s.ends, s.runs.length])).toEqual([
      ["W1", ["A", "B"], 3],
    ]);
  });

  it("cuts the cable when it is the only one in it", () => {
    const doc = cabled();
    for (const name of ["A", "B"]) rowsOf(doc, name)[1]!.splice(4, 4, "", "", "", "");
    done(cut(doc, [to("C")]));
    expect(cableStates(doc).map((s) => [s.cable.name, [...s.ends!].sort().join("-")])).toEqual([
      ["W1", "A-S1"],
      ["W1-2", "B-S1"],
      ["W1-3", "C-S1"],
    ]);
  });
});
