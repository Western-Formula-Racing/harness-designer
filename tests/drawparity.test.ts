import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/doc";
import { routeWires } from "@/core/routing";
import { wiresFor } from "@/render/wires";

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
