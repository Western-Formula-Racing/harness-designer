import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import type { HarnessDoc } from "@/core/types";
import { suggestedWires, suggestionCount, takeSuggestions } from "@/core/wiresuggest";
import type { WireSuggestion } from "@/core/wiresuggest";
import { wireTargets } from "@/core/wiretargets";
import { at, goes, star, table } from "./nethelpers";

const offers = (doc: HarnessDoc, name: string): Record<number, WireSuggestion> =>
  Object.fromEntries(suggestedWires(doc).get(`t${name}`) ?? []);
const splice = (doc: HarnessDoc, ...names: string[]): HarnessDoc =>
  normalizeDoc({
    ...doc,
    nodes: [
      ...doc.nodes,
      ...names.map((name) => ({ id: name, x: 1, y: 1, kind: "connector", name, style: "splice" })),
    ],
  });

describe("suggested wires", () => {
  it("offers the one free pin on the same net, from both ends, and writes nothing", () => {
    const doc = star({
      ECU: [{ cav: "16", net: "BSPD_BP" }, { cav: "17" }],
      BSPD: [
        { cav: "3", net: "bspd_bp" },
        { cav: "6", net: "Shield" },
      ],
    });
    const before = JSON.stringify(doc);
    expect(offers(doc, "ECU")).toEqual({ 0: { to: "BSPD.3" } });
    expect(offers(doc, "BSPD")).toEqual({ 0: { to: "ECU.16" } });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("says how many there are when several fit", () => {
    const doc = star({
      A: [{ cav: "1", net: "5V" }],
      B: [{ cav: "1", net: "5V" }],
      C: [{ cav: "1", net: "5V" }],
    });
    expect(offers(doc, "A")).toEqual({ 0: { options: 2 } });
    expect(suggestionCount(suggestedWires(doc).get("tA"))).toBe(0);
  });

  it("does not offer a pin that is taken, written at either end, or on the same connector", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X" },
        { cav: "2", net: "X" },
      ],
      B: [{ cav: "1", net: "X", to: "C", pin: "1" }],
      C: [{ cav: "1", net: "X" }],
    });
    expect(offers(doc, "A")).toEqual({});
    expect(offers(doc, "C")).toEqual({});
  });

  it("offers nothing to or from a pin with a dash under To", () => {
    const doc = star({ A: [{ cav: "1", net: "X", to: "-" }], B: [{ cav: "1", net: "X" }] });
    expect([offers(doc, "A"), offers(doc, "B")]).toEqual([{}, {}]);
  });

  it("offers the splice of the net before its free pins", () => {
    const base = star({
      A: [{ cav: "1", net: "5V" }],
      B: [{ cav: "1", net: "5V", to: "S1" }],
      C: [{ cav: "1", net: "5V" }],
    });
    const doc = splice(base, "S1");
    expect(offers(doc, "A")).toEqual({ 0: { to: "S1" } });
    expect(offers(doc, "B")).toEqual({});
  });

  it("offers what branches lead to before what they do not", () => {
    const base = star({ A: [{ cav: "1", net: "X" }], B: [{ cav: "1", net: "X" }] });
    const doc = normalizeDoc({
      ...base,
      nodes: [...base.nodes, { id: "f", x: 900, y: 0, kind: "connector", name: "FAR", style: "plug" }],
      tables: [...base.tables, { ...table("FAR", [{ cav: "1", net: "X" }]), node: "f" }],
    });
    expect(offers(doc, "A")).toEqual({ 0: { to: "B.1" } });
    expect(offers(doc, "FAR")).toEqual({ 0: { options: 2 } });
  });

  it("does not send a pin to the one it is mated with", () => {
    const doc = star({
      A: [{ cav: "1", net: "X" }],
      B: [{ cav: "1", net: "X" }],
      C: [{ cav: "1", net: "X" }],
    });
    doc.nodes.find((n) => n.name === "A")!.mate = "nB";
    doc.nodes.find((n) => n.name === "B")!.mate = "nA";
    expect(offers(doc, "A")).toEqual({ 0: { to: "C.1" } });
  });

  it("is the first of the list under To", () => {
    const base = star({
      Z: [{ cav: "1", net: "X" }],
      A: [{ cav: "1", net: "X", to: "S1" }],
      B: [{ cav: "1", net: "X", to: "S1" }],
      C: [{ cav: "1", net: "X" }],
    });
    const doc = splice(base, "S1");
    const { to } = offers(doc, "Z")[0]!;
    expect(wireTargets(doc, "tZ", 0).sameNet[0]!.name).toBe(to!.split(".")[0]);
  });

  it("takes them all, at both ends, two pins offered the same one making one wire", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X" },
        { cav: "2", net: "Y" },
        { cav: "3", net: "Y" },
        { cav: "4", net: "M" },
      ],
      B: [
        { cav: "7", net: "X" },
        { cav: "8", net: "Y" },
        { cav: "9", net: "M" },
      ],
      C: [{ cav: "1", net: "M" }],
    });
    expect(suggestionCount(suggestedWires(doc).get("tA"))).toBe(2);
    expect(takeSuggestions(doc, "tA")).toEqual({ made: 2, differ: 0 });
    expect(goes(doc, "A")).toEqual(["B.7", "B.8", "", ""]);
    expect(goes(doc, "B")).toEqual(["A.1", "A.2", ""]);
  });

  it("leaves those whose ends disagree to be answered one by one", () => {
    const doc = star({
      A: [{ cav: "1", net: "X", color: "red" }],
      B: [{ cav: "1", net: "X", color: "blue" }],
    });
    expect(takeSuggestions(doc, "tA")).toEqual({ made: 0, differ: 1 });
    expect(at(doc, "A", 0, "To")).toBe("");
  });

  it("needs nets", () => {
    expect(suggestedWires(star({ A: [{ cav: "1" }], B: [{ cav: "1" }] })).size).toBe(0);
  });
});
