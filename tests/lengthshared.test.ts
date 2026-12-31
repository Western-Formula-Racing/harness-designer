import { describe, expect, it } from "vitest";
import { cableStates } from "@/core/cables";
import { sameMm } from "@/core/length";
import { normalizeDoc } from "@/core/normalize";
import { crossesJoint } from "@/core/routing";
import type { HarnessDoc } from "@/core/types";

it("calls lengths the same by the widest gap between them", () => {
  expect(sameMm(970, 970.5)).toBe(true);
  expect(sameMm(970, 969.6, 970.4)).toBe(false);
  expect(sameMm(970)).toBe(true);
});

it("gives a cable the same length whatever order its wires are in", () => {
  const cable = (lengths: string[]): HarnessDoc => {
    const ends = [
      ["A", "B"],
      ["B", "A"],
    ];
    return normalizeDoc({
      cables: [{ name: "W", cores: 3 }],
      nodes: ends.map(([name], i) => ({ id: name, x: i * 500, y: 0, kind: "connector", name })),
      tables: ends.map(([name, to]) => ({
        id: `t${name}`,
        kind: "table",
        title: name,
        node: name,
        head: ["Cavity", "To", "PIN", "Length (mm)", "Cable"],
        rows: lengths.map((mm, i) => [`${i + 1}`, to, `${i + 1}`, mm, "W"]),
      })),
    });
  };
  const of = (...lengths: string[]) => cableStates(cable(lengths))[0]!.lengthMm;
  expect(of("970", "969.6", "970.4")).toBeNull();
  expect(of("970.4", "970", "969.6")).toBeNull();
  expect(of("970.1", "970.2", "971")).toBe(971);
});

describe("a wire across a mated pair", () => {
  const doc = (mated: boolean): HarnessDoc =>
    normalizeDoc({
      nodes: [
        { id: "a", x: 0, name: "A" },
        { id: "p", x: 300, name: "P", ...(mated ? { mate: "q" } : {}) },
        { id: "q", x: 320, name: "Q", ...(mated ? { mate: "p" } : {}) },
        { id: "b", x: 1000, name: "B" },
      ].map((n) => ({ ...n, y: 0, kind: "connector" })),
      segments: [
        { id: "ap", a: "a", b: "p", len: "300 mm" },
        { id: "qb", a: "q", b: "b", len: "700 mm" },
      ],
    });

  it("is told from one that stays on a side of it", () => {
    expect(crossesJoint(doc(true), "A", "B")).toBe(true);
    expect(crossesJoint(doc(true), "B", "A")).toBe(true);
    expect(crossesJoint(doc(true), "A", "P")).toBe(false);
    expect(crossesJoint(doc(false), "A", "B")).toBe(false);
    expect(crossesJoint(doc(true), "A", "nowhere")).toBe(false);
  });
});
