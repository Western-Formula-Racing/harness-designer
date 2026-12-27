import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/doc";
import { findNet } from "@/core/nets";

describe("nets in the drawing", () => {
  it("has none unless the drawing says so", () => {
    expect(normalizeDoc({}).nets).toBeUndefined();
    expect(normalizeDoc({ nets: [] }).nets).toBeUndefined();
  });

  it("survives a save and a reopen", () => {
    const nets = [
      { name: "24V", color: "red", join: "splice" },
      { name: "CAN_H", color: "yellow", join: "daisy" },
    ];
    const doc = normalizeDoc({ nets });
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).nets).toEqual(nets);
  });

  it("keeps one entry per name and drops what cannot be read", () => {
    const doc = normalizeDoc({
      nets: [
        { name: " 24V ", color: "red" },
        { name: "24v", color: "blue" },
        { name: "" },
        null,
        { name: "GND", color: "nonsense", join: "x" },
      ],
    });
    expect(doc.nets).toEqual([
      { name: "24V", color: "red", join: "splice" },
      { name: "GND", color: "", join: "splice" },
    ]);
    expect(findNet(doc, "24v")?.color).toBe("red");
  });
});
