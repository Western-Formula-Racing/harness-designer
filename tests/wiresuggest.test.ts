import { describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { cloneDoc } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { connectEnds, detailsConflict } from "@/core/rewire";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { suggestedWires, suggestionCount, takeSuggestions } from "@/core/wiresuggest";
import type { WireSuggestion } from "@/core/wiresuggest";
import { wireTargets } from "@/core/wiretargets";
import { pickSuggestion } from "@/ui/wiresuggest";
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

  it("keeps a pin already typed beside an empty To", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X", pin: "7" },
        { cav: "2", net: "Y", pin: "7" },
      ],
      B: [
        { cav: "3", net: "X" },
        { cav: "7", net: "Y" },
      ],
    });
    expect(offers(doc, "A")).toEqual({ 1: { to: "B.7" } });
    // nor is it given up from the other side
    expect(offers(doc, "B")).toEqual({ 1: { to: "A.2" } });
    expect(takeSuggestions(doc, "tA")).toEqual({ made: 1, differ: 0 });
    expect(goes(doc, "A")).toEqual(["7", "B.7"]);
    expect(goes(doc, "B")).toEqual(["", "A.2"]);
  });

  it("does not offer a splice to a row that names a pin, which a splice does not have", () => {
    const base = star({
      A: [{ cav: "1", net: "X", pin: "7" }],
      B: [{ cav: "1", net: "X", to: "S1" }],
    });
    expect(offers(splice(base, "S1"), "A")).toEqual({});
  });

  it("offers only what connecting accepts, with a wire written at its other end alone", () => {
    const doc = star({
      A: [{ cav: "1", net: "X" }, { cav: "1" }],
      B: [{ cav: "1", net: "X" }],
      C: [{ cav: "1", to: "A", pin: "1" }],
    });
    expect(connectEnds(cloneDoc(doc), "A.1", "B.1").ok).toBe(false);
    expect([offers(doc, "A"), offers(doc, "B")]).toEqual([{}, {}]);
    // answered by one of the two rows, the other one is room for a second wire
    doc.tables[0]!.rows[1]!.splice(5, 2, "C", "1");
    expect(offers(doc, "A")).toEqual({ 0: { to: "B.1" } });
    expect(connectEnds(cloneDoc(doc), "A.1", "B.1").ok).toBe(true);
  });

  it("agrees with the list under To about a pin with a dash", () => {
    const doc = star({
      A: [{ cav: "1", net: "X", to: "-" }],
      B: [{ cav: "1", net: "X" }],
      C: [{ cav: "1", net: "X" }],
    });
    expect(offers(doc, "B")).toEqual({ 0: { to: "C.1" } });
    expect(wireTargets(doc, "tB", 0).sameNet.map((x) => x.name)).toEqual(["C", "A"]);
  });

  const twoRows = (): HarnessDoc =>
    star({
      A: [
        { cav: "1", net: "X", to: "-" },
        { cav: "1", net: "X" },
      ],
      B: [{ cav: "1", net: "X" }],
    });
  /** Presses a suggestion, of one row or of all, on a drawing of its own. */
  const press = (doc: HarnessDoc, row?: number): HarnessDoc => {
    const store = new Store();
    store.load(doc);
    const toast = { show: () => {}, error: (text: string) => expect.unreachable(text) };
    const app = { store, doc: store.doc, toast, t: (key: string) => key } as unknown as AppContext;
    pickSuggestion(app, { table: "tA", ...(row === undefined ? {} : { row }) });
    return store.doc;
  };

  it("writes the wire in the row it was shown in, and leaves the dash of the other", () => {
    expect(offers(twoRows(), "A")).toEqual({ 1: { to: "B.1" } });
    for (const doc of [press(twoRows(), 1), press(twoRows())]) {
      expect(goes(doc, "A")).toEqual(["-", "B.1"]);
      expect(goes(doc, "B")).toEqual(["A.1"]);
    }
  });

  it("leaves the dash of the connector that receives the wire", () => {
    const mirrored = (): HarnessDoc => {
      const doc = twoRows();
      const [a, b] = doc.tables;
      [a!.rows, b!.rows] = [b!.rows, a!.rows];
      return doc;
    };
    expect(offers(mirrored(), "A")).toEqual({ 0: { to: "B.1" } });
    for (const doc of [press(mirrored(), 0), press(mirrored())]) {
      expect(goes(doc, "A")).toEqual(["B.1"]);
      expect(goes(doc, "B")).toEqual(["-", "A.1"]);
    }
  });

  it("takes them all with what taking them one by one gives, on drawings of every sort", () => {
    // a small generator of its own, so that a failure is the same drawing every time
    let seed = 7;
    const pick = <T>(...of: T[]): T => {
      seed = (seed * 48271) % 2147483647;
      return of[seed % of.length]!;
    };
    let wires = 0;
    for (let round = 0; round < 150; round++) {
      const connectors = Object.fromEntries(
        ["A", "B", "C", "D"].map((name) => [
          name,
          Array.from({ length: 8 }, (_, i) => ({
            cav: String(pick(i + 1, i + 1, i + 1, 1)),
            net: pick("", ...["N1", "N2", "N3", "N4", "N5", "N6", "N7"].slice(0, pick(3, 7))),
            color: pick("", "", "", "-", "RED", "BLU"),
            ...pick<object>({}, {}, {}, { to: "-" }, { to: "S1" }, { pin: "2" }, { to: "D", pin: "3" }),
          })),
        ]),
      );
      const base = splice(star(connectors), "S1");
      const doc = normalizeDoc({
        ...base,
        nets: base.nets?.map((net) => ({ ...net, color: pick("", "GRN"), size: pick("", "0.5") })),
        defaults: pick(undefined, { color: "BLK", size: "1" }),
      });
      const oneByOne = cloneDoc(doc);
      const used = new Set<string>();
      const done = { made: 0, differ: 0 };
      for (const [row, { to }] of suggestedWires(oneByOne).get("tA") ?? []) {
        if (!to || used.has(to)) continue;
        const from = `A.${at(oneByOne, "A", row, "Cavity")}`;
        const spot = { tableId: "tA", row };
        if (to.includes(".")) used.add(to);
        if (detailsConflict(oneByOne, { kind: "new", from }, to, spot)) {
          done.differ++;
          continue;
        }
        // nothing is suggested that connecting refuses
        expect(connectEnds(oneByOne, from, to, undefined, spot)).toEqual({ ok: true });
        done.made++;
      }
      expect(takeSuggestions(doc, "tA")).toEqual(done);
      expect(JSON.stringify(doc)).toBe(JSON.stringify(oneByOne));
      wires += done.made;
    }
    expect(wires).toBeGreaterThan(100);
  });

  it("keeps the pin of a suggestion it could not take from the next row", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X", color: "red" },
        { cav: "2", net: "X" },
      ],
      B: [{ cav: "1", net: "X", color: "blue" }],
    });
    const count = suggestionCount(suggestedWires(doc).get("tA"));
    expect(count).toBe(1);
    expect(takeSuggestions(doc, "tA")).toEqual({ made: 0, differ: count });
    expect(goes(doc, "A")).toEqual(["", ""]);
  });

  it("offers nothing to or from a pin whose rows name different nets", () => {
    const doc = star({
      A: [
        { cav: "1", net: "GND", to: "C", pin: "1" },
        { cav: "1", net: "5V" },
      ],
      B: [{ cav: "1", net: "5V" }],
      C: [{ cav: "1", net: "GND", to: "A", pin: "1" }],
    });
    expect([offers(doc, "A"), offers(doc, "B")]).toEqual([{}, {}]);
    expect(takeSuggestions(doc, "tB")).toEqual({ made: 0, differ: 0 });
  });

  it("offers no splice that such a pin is wired to", () => {
    const base = star({
      A: [
        { cav: "1", net: "GND", to: "S1" },
        { cav: "1", net: "5V" },
      ],
      B: [{ cav: "1", net: "5V" }],
    });
    expect(offers(splice(base, "S1"), "B")).toEqual({});
  });

  it("does not put first in the list under To what it would not suggest", () => {
    const doc = star({
      A: [
        { cav: "1", net: "5V" },
        { cav: "1", net: "GND" },
      ],
      B: [{ cav: "1", net: "5V" }],
      C: [{ cav: "1", net: "5V" }],
    });
    expect(offers(doc, "B")).toEqual({ 0: { to: "C.1" } });
    expect(wireTargets(doc, "tB", 0).sameNet[0]!.name).toBe("C");
  });

  it("answers each pin of a connector for itself where a place asks for one of them by number", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X" },
        { cav: "2", net: "X" },
      ],
      B: [{ cav: "1", net: "X" }],
      C: [{ cav: "1", net: "X", pin: "2" }],
    });
    expect(offers(doc, "A")).toEqual({ 0: { to: "B.1" }, 1: { options: 2 } });
  });

  it("needs nets", () => {
    expect(suggestedWires(star({ A: [{ cav: "1" }], B: [{ cav: "1" }] })).size).toBe(0);
  });
});
