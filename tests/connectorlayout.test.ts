import { describe, expect, it } from "vitest";
import { attachAngle, labelPlace, labelReach, mouthOf, tagPlace } from "@/render/connectorlayout";
import { star } from "./nethelpers";

const wired = () => star({ A: [{ cav: "1", color: "red" }], B: [{ cav: "1", color: "red" }] });

describe("the layout around a connector", () => {
  it("faces along its branch, unless it was told where to point", () => {
    const doc = wired();
    const node = doc.nodes.find((n) => n.name === "A")!;
    const along = attachAngle(doc, node);
    node.facing = "left";
    expect(attachAngle(doc, node)).toBeCloseTo(0);
    delete node.facing;
    expect(attachAngle(doc, node)).toBe(along);
  });

  it("puts the nose and the name on the side away from the bundle", () => {
    const doc = wired();
    const node = doc.nodes.find((n) => n.name === "A")!;
    node.facing = "left";
    expect(mouthOf(doc, node).at.x).toBeLessThan(node.x);
    expect(labelPlace(doc, node, false).x).toBeLessThan(node.x);
    // over the body and lifted, when something else needs the axis
    expect(labelPlace(doc, node, true).y).toBeLessThan(node.y);
  });

  it("asks for no room for a connector without a name", () => {
    const doc = wired();
    const node = doc.nodes.find((n) => n.name === "A")!;
    expect(labelReach(node)).toBeGreaterThan(0);
    node.name = "";
    node.refs = "";
    expect(labelReach(node)).toBe(0);
  });

  it("gives a folded table a tag only at a connector", () => {
    const doc = wired();
    const table = doc.tables[0]!;
    expect(tagPlace(doc, table)?.node.name).toBe("A");
    expect(tagPlace({ ...doc, nodes: [] }, table)).toBeNull();
  });
});
