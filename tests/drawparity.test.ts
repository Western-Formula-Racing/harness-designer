import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { routeWires } from "@/core/routing";
import { tracerStrokes } from "@/render/schematic";
import { bandMarks, wiresFor } from "@/render/wires";

const FOUR = ["#ffffff", "#e6c700", "#c62828", "#111111"];

describe("bands of a wire", () => {
  it("has no marks on a plain or colourless wire", () => {
    expect(bandMarks([])).toEqual([]);
    expect(bandMarks(["#ffffff"])).toEqual([]);
  });

  it("marks every colour after the first, side by side and inside one repeat", () => {
    const marks = bandMarks(FOUR);
    expect(marks.map((m) => m.color)).toEqual(FOUR.slice(1));
    marks.forEach((m, i) => {
      const next = marks[i + 1];
      expect(m.start + m.length).toBeCloseTo(next ? next.start : 15);
    });
    expect(marks[0]?.start).toBeCloseTo(7.5);
  });

  it("leaves a two-colour wire mostly its own colour", () => {
    const [mark] = bandMarks(["#ffffff", "#111111"]);
    expect(mark?.start).toBeCloseTo(10.5);
    expect(mark?.length).toBeCloseTo(4.5);
  });

  it("dashes every one of them in the schematic, each in its own place", () => {
    const strokes = tracerStrokes(FOUR);
    expect(strokes.map((s) => s.stroke)).toEqual(FOUR.slice(1));
    bandMarks(FOUR).forEach((m, i) => {
      const [on, off] = strokes[i]!["stroke-dasharray"].split(" ").map(Number);
      expect(on).toBeCloseTo(m.length);
      expect(on! + off!).toBeCloseTo(15);
      // the offset is how far into the pattern the path begins
      expect((m.start + strokes[i]!["stroke-dashoffset"]) % 15).toBeCloseTo(0);
      // a round cap would run each mark over its neighbours
      expect(strokes[i]!["stroke-linecap"]).toBe("butt");
    });
  });
});

describe("strands of a selected table", () => {
  const doc = normalizeDoc({
    nodes: [
      { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
      { id: "b", x: 200, y: 0, kind: "connector", name: "B" },
    ],
    segments: [{ id: "s", a: "a", b: "b", len: "" }],
    tables: [
      {
        id: "ta",
        x: 0,
        y: 0,
        kind: "table",
        title: "A main",
        head: ["Cavity", "To", "Colour"],
        rows: [["1", "B.1", "red"]],
      },
    ],
  });

  it("shows them when only the title ties the table to its connector", () => {
    const shown = wiresFor(doc, { type: "table", id: "ta" }, routeWires(doc));
    expect(shown.map((r) => r.wire.from)).toEqual(["A.1"]);
  });
});
