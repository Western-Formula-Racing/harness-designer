/** What the sums of the branches do when they are turned on again. */
import { expect, it, vi } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { wireRowsWithLength } from "@/core/routing";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";

vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const wired = (typed: string, len: string): HarnessDoc =>
  normalizeDoc({
    nodes: ["A", "B"].map((name, i) => ({ id: name, x: i * 500, y: 0, kind: "connector", name })),
    segments: [{ id: "ab", a: "A", b: "B", len }],
    tables: [
      ["A", "B"],
      ["B", "A"],
    ].map(([name, to]) => ({
      id: `t${name}`,
      kind: "table",
      title: name,
      node: name,
      head: ["Cavity", "To", "PIN", "Length (mm)"],
      rows: [["1", to, "1", typed]],
    })),
  });
const cutTo = (doc: HarnessDoc) => wireRowsWithLength(doc).map((w) => w.lengthMm);
const problems = (doc: HarnessDoc): string[] =>
  validateDoc(doc, (key) => key)
    .filter((i) => i.rule === "wire-lengths")
    .map((i) => i.message);

it("cuts a wire with no length typed to its branches, and one with a length to that", () => {
  expect(cutTo(wired("", "1000 mm"))).toEqual([1000]);
  expect(cutTo(wired("970", "1000 mm"))).toEqual([970]);
});

it("warns when the branches come to something else, and not when they come to nothing", () => {
  expect(problems(wired("970", "1000 mm"))).toEqual(["validate.lengthBranches"]);
  expect(problems(wired("1000", "1000 mm"))).toEqual([]);
  for (const len of ["", "0", "0 mm", "tbd"]) expect(problems(wired("970", len))).toEqual([]);
});
