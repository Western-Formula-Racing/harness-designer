import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { pinsFor, pinsOf, wireTargets } from "@/core/wiretargets";
import { star, table } from "./nethelpers";

const names = (list: { name: string }[]): string[] => list.map((x) => x.name);

describe("where a wire can go", () => {
  it("lists what the branches reach first, never itself, and counts free pins", () => {
    const base = star({
      C1: [{ cav: "1", to: "C2", pin: "1" }],
      C10: [{ cav: "1" }],
      C2: [{ cav: "1", to: "C1", pin: "1" }, { cav: "2" }],
    });
    const doc = normalizeDoc({
      ...base,
      nodes: [
        ...base.nodes,
        { id: "f", x: 900, y: 0, kind: "connector", name: "FAR", style: "plug" },
        { id: "s", x: 1, y: 1, kind: "junction", name: "S1", style: "splice" },
        { id: "b", x: 950, y: 0, kind: "connector", name: "FRONT ECU", style: "plug" },
      ],
      segments: [...base.segments, { id: "x", a: "J", b: "s", len: "" }],
      tables: [...base.tables, table("UNDRAWN", [{ cav: "1" }])],
    });
    const { joined, others } = wireTargets(doc, "tC1", 1);
    expect(names(joined)).toEqual(["C2", "C10", "S1"]);
    expect(joined[0]).toMatchObject({ hasPins: true, free: 1, total: 2, usable: true });
    expect(joined[2]).toMatchObject({ hasPins: false });
    expect(names(others)).toEqual(["FAR", "FRONT ECU", "UNDRAWN"]);
    expect(others[1]!.usable).toBe(false);
  });

  it("does not go through a mated pair", () => {
    const doc = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A", style: "plug" },
        { id: "b", x: 9, y: 0, kind: "connector", name: "B", style: "plug", mate: "c" },
        { id: "c", x: 9, y: 0, kind: "connector", name: "C", style: "plug", mate: "b" },
        { id: "d", x: 99, y: 0, kind: "connector", name: "D", style: "plug" },
      ],
      segments: [
        { id: "1", a: "a", b: "b", len: "" },
        { id: "2", a: "c", b: "d", len: "" },
      ],
      tables: [{ ...table("A", [{ cav: "1" }]), node: "a" }],
    });
    const { joined, others } = wireTargets(doc, "tA", 0);
    expect([names(joined), names(others)]).toEqual([["B"], ["C", "D"]]);
  });

  it("knows a pin is taken from either end, and that a second row is room for a second wire", () => {
    const doc = star({
      C1: [{ cav: "1", to: "C2", pin: "3" }],
      C2: [
        { cav: "1", to: "C1", pin: "9" },
        { cav: "2", to: "C1", pin: "8" },
        { cav: "2" },
        { cav: "3" },
        { cav: "4" },
      ],
    });
    expect(pinsOf(doc, "C2").map((p) => p.to)).toEqual(["C1.9", "", "C1.1", ""]);
  });

  it("puts the free pins of the same net first", () => {
    const doc = star({
      C1: [{ cav: "1", net: "24V" }],
      C2: [{ cav: "1" }, { cav: "2", net: "24v" }, { cav: "3", net: "24V", to: "C3", pin: "1" }],
      C3: [{ cav: "1", net: "24V", to: "C2", pin: "3" }],
    });
    const { sameNet, rest } = pinsFor(doc, "tC1", 0, "C2");
    expect(sameNet.map((p) => p.cavity)).toEqual(["2"]);
    expect(rest.map((p) => p.cavity)).toEqual(["1", "3"]);
  });

  it("puts what is on the net of the wire first, a free pin on it before a taken one", () => {
    const base = star({
      C1: [{ cav: "1", net: "24V" }, { cav: "2" }, { cav: "3", net: "GND" }],
      C2: [{ cav: "1", net: "24V", to: "C3", pin: "1" }],
      C3: [{ cav: "1", net: "24V", to: "C2", pin: "1" }],
      C4: [{ cav: "1", net: "GND" }],
      C5: [{ cav: "1", net: " 24v " }],
      C6: [{ cav: "1", net: "24V", to: "S1" }],
    });
    const doc = normalizeDoc({
      ...base,
      nodes: [
        ...base.nodes,
        { id: "s", x: 1, y: 1, kind: "junction", name: "S1", style: "splice" },
        { id: "s2", x: 2, y: 1, kind: "junction", name: "S2", style: "splice" },
        { id: "f", x: 900, y: 0, kind: "connector", name: "FAR", style: "plug" },
      ],
      tables: [...base.tables, { ...table("FAR", [{ cav: "1", net: "24V" }]), node: "f" }],
    });
    const on = wireTargets(doc, "tC1", 0);
    expect(on.net).toBe("24V");
    expect(names(on.sameNet)).toEqual(["S1", "C5", "FAR", "C2", "C3", "C6"]);
    expect(names(on.joined)).toEqual(["C4"]);
    expect(names(on.others)).toEqual(["S2"]);
    // a pin with no net has nothing to match
    expect(wireTargets(doc, "tC1", 1).sameNet).toEqual([]);
    expect(names(wireTargets(doc, "tC1", 2).sameNet)).toEqual(["C4"]);
  });

  it("puts the pin a row already names first, and shows as taken one a wire is written to from elsewhere", () => {
    const doc = star({
      A: [{ cav: "1", net: "X", pin: "7" }],
      B: [
        { cav: "3", net: "X" },
        { cav: "7", net: "X" },
        { cav: "8", net: "X" },
        { cav: "8", net: "X" },
      ],
      C: [{ cav: "1", to: "B", pin: "8" }],
    });
    const { sameNet, rest } = pinsFor(doc, "tA", 0, "B");
    expect(sameNet.map((p) => p.cavity)).toEqual(["7", "3"]);
    expect(rest).toEqual([{ cavity: "8", net: "X", to: "C.1" }]);
  });
});
