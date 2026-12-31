import { describe, expect, it, vi } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { cutLengthText, formatLengthMm, parseCutLengthMm, parseLengthMm, typedLengthMm } from "@/core/length";
import {
  findPath,
  pathLengthMm,
  pathNodes,
  routeWires,
  segmentLoad,
  wireRowsWithLength,
} from "@/core/routing";
import type { HarnessDoc } from "@/core/types";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const HEAD = ["Cavità", "Verso", "Funzione", "Colore", "Sezione"];

/**
 * A harness shaped like a T: two connectors on the left and right of a
 * junction, and a third hanging below it.
 *
 *   A ---400--- J ---600--- B
 *               |
 *              200
 *               |
 *               C
 */
function tHarness(rows: Record<string, string[][]> = {}): HarnessDoc {
  return normalizeDoc({
    nodes: [
      { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
      { id: "j", x: 100, y: 0, kind: "junction", name: "" },
      { id: "b", x: 200, y: 0, kind: "connector", name: "B" },
      { id: "c", x: 100, y: 100, kind: "connector", name: "C" },
    ],
    segments: [
      { id: "s1", a: "a", b: "j", len: "400 mm" },
      { id: "s2", a: "j", b: "b", len: "600 mm" },
      { id: "s3", a: "j", b: "c", len: "200 mm" },
    ],
    tables: Object.entries(rows).map(([node, r]) => ({
      id: "t" + node,
      x: 0,
      y: 0,
      kind: "table",
      node,
      head: HEAD,
      rows: r,
    })),
  });
}

describe("length", () => {
  it("reads the spellings a drawing actually uses", () => {
    expect(parseLengthMm("600 mm")).toBe(600);
    expect(parseLengthMm("1,2 m")).toBe(1200);
    expect(parseLengthMm("1.2m")).toBe(1200);
    expect(parseLengthMm("12 ft")).toBeCloseTo(3657.6);
    expect(parseLengthMm("250")).toBe(250);
    expect(parseLengthMm("97.5")).toBe(97.5);
    expect(parseLengthMm("1234.5")).toBe(1234.5);
    expect(parseLengthMm("1,25 m")).toBe(1250);
  });

  it("has thousands after a comma and decimals after a point, in what a wire is cut to", () => {
    for (const unit of ["", " mm", "mm", " MM.", " millimetri"]) {
      for (const [text, mm] of [
        ["1,200", 1200],
        ["12,000", 12000],
        ["1,200.5", 1200.5],
        ["1.200", 1.2],
        ["970,5", 970.5],
      ] as const)
        expect(typedLengthMm(text + unit), text + unit).toBe(mm);
      for (const neither of ["0,500", "1200,500", "1,200,000", "1.200.000", "1.200,5"])
        expect(typedLengthMm(neither + unit), neither + unit).toBeNull();
    }
    // in metres three digits are the millimetres, as `formatLengthMm` writes them
    for (const other of [
      "1.235 m",
      "1,235 m",
      "1,25 m",
      "0.625 in",
      "97.5",
      "1234.5",
      "1200 mm",
      "0",
      "TBD",
      "",
    ])
      expect(typedLengthMm(other), other).toBe(parseLengthMm(other));
    // a branch divided three times is written like that by the program itself
    expect(parseLengthMm("24.375 mm")).toBe(24.375);
  });

  it("cuts a wire to whole millimetres, rounded up", () => {
    for (const [text, mm] of [
      ["970", 970],
      ["970.0", 970],
      ["970.01", 971],
      ["970.5 mm", 971],
      ["1,200.5", 1201],
      ["1.200", 2],
      ["0.04", 1],
      ["0.0001", 1],
      ["38 in", 966],
      ["1.2005 m", 1201],
    ] as const)
      expect(parseCutLengthMm(text), text).toBe(mm);
    // converted, these come to a hair more or less than the whole number they are
    for (let mm = 1; mm <= 20_000; mm++) {
      expect(parseCutLengthMm(`${mm / 1000} m`)).toBe(mm);
      expect(parseCutLengthMm(`${mm / 10} cm`)).toBe(mm);
    }
    for (const text of ["TBD", "", "-", "0", "0,500"]) expect(parseCutLengthMm(text), text).toBeNull();
  });

  it("writes a number of millimetres whole, and leaves other units and text", () => {
    const written = (text: string) => [text, cutLengthText(text)];
    expect(["970.5", "1,200", "1.200", "1,200.5 mm", "970,5mm", " 970.0 "].map(written)).toEqual([
      ["970.5", "971"],
      ["1,200", "1200"],
      ["1.200", "2"],
      ["1,200.5 mm", "1201 mm"],
      ["970,5mm", "971mm"],
      [" 970.0 ", "970"],
    ]);
    for (const same of ["970", "970 mm", "1.2 m", "38.5 in", "TBD", "~970.5", "0,500", "-", ""])
      expect(cutLengthText(same)).toBe(same);
  });

  it("reads back what it writes, to the tenth of a millimetre", () => {
    for (const mm of [0.1, 97.5, 965.2, 999.9, 1000, 1000.1, 1234.5, 1234.6, 1235, 12000, 1_234_567.8])
      expect(typedLengthMm(formatLengthMm(mm)), formatLengthMm(mm)).toBeCloseTo(mm, 6);
  });

  it("rejects anything that is not a measurement, quietly", () => {
    expect(parseLengthMm("da definire")).toBeNull();
    expect(parseLengthMm("")).toBeNull();
    expect(parseLengthMm(undefined)).toBeNull();
    expect(parseLengthMm("0 mm")).toBeNull();
    expect(parseLengthMm("-5 mm")).toBeNull();
  });

  it("writes millimetres below a metre and metres above it", () => {
    expect(formatLengthMm(600)).toBe("600 mm");
    expect(formatLengthMm(1500)).toBe("1.5 m");
    expect(formatLengthMm(1235)).toBe("1.235 m");
    expect(formatLengthMm(1234.5)).toBe("1.2345 m");
    expect(formatLengthMm(0)).toBe("");
  });
});

describe("findPath", () => {
  it("finds the chain of branches between two connectors", () => {
    const doc = tHarness();
    expect(findPath(doc, "a", "b")).toEqual(["s1", "s2"]);
    expect(findPath(doc, "a", "c")).toEqual(["s1", "s3"]);
  });

  it("returns the path in order, from the start end", () => {
    const doc = tHarness();
    expect(findPath(doc, "b", "a")).toEqual(["s2", "s1"]);
  });

  it("is empty between a node and itself", () => {
    expect(findPath(tHarness(), "a", "a")).toEqual([]);
  });

  it("returns null when nothing joins the two", () => {
    const doc = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
        { id: "b", x: 50, y: 0, kind: "connector", name: "B" },
      ],
      segments: [],
    });
    expect(findPath(doc, "a", "b")).toBeNull();
  });
});

describe("pathLengthMm", () => {
  it("sums the branches on the way", () => {
    expect(pathLengthMm(tHarness(), ["s1", "s2"])).toBe(1000);
  });

  it("gives up entirely when one branch has no readable length", () => {
    const doc = tHarness();
    doc.segments[1]!.len = "da definire";
    // a partial sum would read as a cut length and produce scrap
    expect(pathLengthMm(doc, ["s1", "s2"])).toBeNull();
  });
});

describe("routeWires", () => {
  it("routes a wire through the junction and adds up its cut length", () => {
    const doc = tHarness({ a: [["1", "B.1", "Positivo", "rosso", "2.5"]] });
    const routes = routeWires(doc);
    expect(routes).toHaveLength(1);
    expect(routes[0]!.path).toEqual(["s1", "s2"]);
    expect(routes[0]!.lengthMm).toBe(1000);
    expect(routes[0]!.unreachable).toBe(false);
  });

  it("flags a wire between two stretches of harness that are not joined", () => {
    // B is moved onto a stretch of its own: both ends are drawn, and no chain
    // of branches runs between them, so the wire cannot be built
    const doc = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
        { id: "j", x: 100, y: 0, kind: "junction", name: "" },
        { id: "b", x: 400, y: 0, kind: "connector", name: "B" },
        { id: "d", x: 500, y: 0, kind: "connector", name: "D" },
      ],
      segments: [
        { id: "s1", a: "a", b: "j", len: "400 mm" },
        { id: "s4", a: "b", b: "d", len: "100 mm" },
      ],
      tables: [
        { id: "ta", x: 0, y: 0, kind: "table", node: "a", head: HEAD, rows: [["1", "B.1", "", "", ""]] },
      ],
    });
    const routes = routeWires(doc);
    expect(routes[0]!.unreachable).toBe(true);
    expect(routes[0]!.lengthMm).toBeNull();
  });

  it("stays quiet while the pin-outs are filled in and the branches are not drawn yet", () => {
    const doc = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
        { id: "b", x: 200, y: 0, kind: "connector", name: "B" },
      ],
      segments: [],
      tables: [
        { id: "ta", x: 0, y: 0, kind: "table", node: "a", head: HEAD, rows: [["1", "B.1", "", "", ""]] },
      ],
    });
    expect(routeWires(doc)[0]!.unreachable).toBe(false);
  });

  it("routes the spellings a real drawing uses for a destination", () => {
    // a ring terminal has no cavity, a feed carries an annotation, and a wire
    // reaching a ring through a splice ends, for its own cut length, at the splice
    const doc = tHarness({
      a: [
        ["1", "B", "Occhiello", "", ""],
        ["2", "C (FUS 15A)", "Alimentazione", "", ""],
        ["3", "C → B", "Tramite giunto", "", ""],
      ],
    });
    const routes = routeWires(doc);
    expect(routes.map((r) => r.lengthMm)).toEqual([1000, 600, 600]);
  });

  it("leaves a wire pointing at a connector that does not exist to the cross-reference rule", () => {
    const doc = tHarness({ a: [["1", "Z.9", "", "", ""]] });
    const routes = routeWires(doc);
    expect(routes[0]!.unreachable).toBe(false);
    expect(routes[0]!.path).toEqual([]);
  });

  it("does not route the same wire twice when both ends declare it", () => {
    const doc = tHarness({
      a: [["1", "B.1", "", "", ""]],
      b: [["1", "A.1", "", "", ""]],
    });
    expect(routeWires(doc)).toHaveLength(1);
  });
});

describe("segmentLoad", () => {
  it("counts how many wires run through each branch", () => {
    const doc = tHarness({
      a: [
        ["1", "B.1", "", "", ""],
        ["2", "B.2", "", "", ""],
        ["3", "C.1", "", "", ""],
      ],
    });
    const load = segmentLoad(routeWires(doc));
    expect(load.get("s1")).toBe(3); // every wire leaves A
    expect(load.get("s2")).toBe(2); // two carry on to B
    expect(load.get("s3")).toBe(1); // one turns off to C
  });
});

describe("wireRowsWithLength", () => {
  it("puts the computed length on the row, and leaves it off when unknown", () => {
    const doc = tHarness({
      a: [
        ["1", "B.1", "", "", ""],
        ["2", "C.1", "", "", ""],
      ],
    });
    doc.segments.find((s) => s.id === "s3")!.len = "";
    const rows = wireRowsWithLength(doc);
    expect(rows[0]!.lengthMm).toBe(1000);
    expect(rows[1]!.lengthMm).toBeUndefined();
  });
});

describe("routing across a joint", () => {
  /**
   * Two harness halves that plug into each other:
   *
   *   A ---300--- X  ||  Y ---400--- B
   *
   * Nothing joins X to Y but the fact that they are mated.
   */
  const jointed = (mated: boolean, rows: Record<string, string[][]> = {}): HarnessDoc => {
    const doc = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
        { id: "x", x: 100, y: 0, kind: "connector", name: "X" },
        { id: "y", x: 200, y: 0, kind: "connector", name: "Y" },
        { id: "b", x: 300, y: 0, kind: "connector", name: "B" },
      ],
      segments: [
        { id: "sa", a: "a", b: "x", len: "300 mm" },
        { id: "sb", a: "y", b: "b", len: "400 mm" },
      ],
      tables: Object.entries(rows).map(([node, r]) => ({
        id: "t" + node,
        x: 0,
        y: 0,
        kind: "table",
        node,
        head: HEAD,
        rows: r,
      })),
    });
    if (mated) {
      doc.nodes.find((n) => n.id === "x")!.mate = "y";
      doc.nodes.find((n) => n.id === "y")!.mate = "x";
    }
    return normalizeDoc(doc);
  };

  it("finds no way across two halves that are merely near each other", () => {
    expect(findPath(jointed(false), "a", "b")).toBeNull();
  });

  it("goes through once they are mated, and the joint leaves no branch behind", () => {
    // the joint is not a branch, so it contributes no id: both sides, nothing between
    expect(findPath(jointed(true), "a", "b")).toEqual(["sa", "sb"]);
    expect(findPath(jointed(true), "b", "a")).toEqual(["sb", "sa"]);
  });

  it("reroutes every cavity when a joint changes between passes", () => {
    const doc = jointed(true, {
      a: [
        ["1", "B.1"],
        ["2", "B.2"],
      ],
    });
    expect(routeWires(doc).map((route) => route.path)).toEqual([
      ["sa", "sb"],
      ["sa", "sb"],
    ]);
    delete doc.nodes.find((node) => node.id === "x")!.mate;
    expect(routeWires(doc).map((route) => route.unreachable)).toEqual([true, true]);
  });

  it("stops calling a circuit through a joint unbuildable", () => {
    const rows = { a: [["1", "B.1", "massa", "nero", "1.5"]], b: [["1", "A.1", "massa", "verde", "1.5"]] };
    // the two mirrored rows are one wire, so one complaint and not two
    expect(routeWires(jointed(false, rows)).filter((r) => r.unreachable)).toHaveLength(1);
    expect(routeWires(jointed(true, rows)).filter((r) => r.unreachable)).toHaveLength(0);
  });

  it("gives no cut length across a joint, because there is no single wire to cut", () => {
    const rows = { a: [["1", "B.1", "massa", "nero", "1.5"]], b: [["1", "A.1", "massa", "nero", "1.5"]] };
    const routed = routeWires(jointed(true, rows));
    expect(routed[0]?.path).toEqual(["sa", "sb"]);
    // 300 + 400 would be the circuit, and the length of neither of its two wires
    expect(routed[0]?.lengthMm).toBeNull();
  });

  it("still adds up a route that stays on one side", () => {
    const rows = { a: [["1", "X.1", "massa", "nero", "1.5"]], x: [["1", "A.1", "massa", "nero", "1.5"]] };
    expect(routeWires(jointed(true, rows))[0]?.lengthMm).toBe(300);
  });

  it("walks the nodes across the joint, naming both halves of it", () => {
    const doc = jointed(true);
    expect(pathNodes(doc, "a", ["sa", "sb"])).toEqual(["a", "x", "y", "b"]);
  });
});
