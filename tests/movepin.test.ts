import { describe, expect, it } from "vitest";
import { movePin, pinContentName, pinHasContent } from "@/core/movepin";
import { Store } from "@/core/store";
import type { Cable, HarnessDoc } from "@/core/types";
import { at, goes, star } from "./nethelpers";

const cavities = (doc: HarnessDoc, name: string): string[] =>
  doc.tables.find((t) => t.title === name)!.rows.map((r) => r[0]!);
const nets = (doc: HarnessDoc, name: string): string[] =>
  cavities(doc, name).map((_, i) => at(doc, name, i, "Net"));

const brakes = (): HarnessDoc =>
  star({
    Brakes: [
      { cav: "1", net: "BPS_5V", color: "blue", to: "ECU", pin: "24" },
      { cav: "2", net: "BPS_F", color: "violet", to: "ECU", pin: "8" },
      { cav: "3", net: "BPS_GND", color: "green", to: "ECU", pin: "32" },
      { cav: "4" },
    ],
    ECU: [
      { cav: "8", net: "BPS_F", color: "violet", to: "Brakes", pin: "2" },
      { cav: "24", net: "BPS_5V", color: "blue", to: "Brakes", pin: "1" },
      { cav: "32", net: "BPS_GND", color: "green", to: "Brakes", pin: "3" },
    ],
  });

describe("moving what is on a pin", () => {
  it("shifts the pins between, takes the whole row along and tells the other ends", () => {
    const doc = brakes();
    const t = doc.tables[0]!;
    t.head!.push("Notes");
    t.rows.forEach((row, i) => row.push(`note ${i + 1}`));
    expect(movePin(doc, t.id, "1", "3")).toEqual({});
    expect(cavities(doc, "Brakes")).toEqual(["1", "2", "3", "4"]);
    expect(nets(doc, "Brakes").slice(0, 3)).toEqual(["BPS_F", "BPS_GND", "BPS_5V"]);
    expect(t.rows.map((r) => r[7])).toEqual(["note 2", "note 3", "note 1", "note 4"]);
    expect(at(doc, "Brakes", 2, "Colour")).toBe("blue");
    expect(goes(doc, "Brakes").slice(0, 3)).toEqual(["ECU.8", "ECU.32", "ECU.24"]);
    expect(goes(doc, "ECU")).toEqual(["Brakes.1", "Brakes.3", "Brakes.2"]);
  });

  it("moves nothing else when the pin is free, and goes back to where it was", () => {
    const doc = brakes();
    const before = JSON.stringify(doc);
    movePin(doc, doc.tables[0]!.id, "1", "4");
    expect(nets(doc, "Brakes")).toEqual(["", "BPS_F", "BPS_GND", "BPS_5V"]);
    expect(goes(doc, "ECU")).toEqual(["Brakes.2", "Brakes.4", "Brakes.3"]);
    movePin(doc, doc.tables[0]!.id, "4", "1");
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("makes room on a taken pin only as far as the first free one", () => {
    const row = (cav: string, net = "") => ({ cav, net });
    const doc = star({ A: [row("1", "P"), row("2", "Q"), row("3"), row("4", "R"), row("5", "S")] });
    movePin(doc, "tA", "1", "5");
    expect(nets(doc, "A")).toEqual(["", "Q", "R", "S", "P"]);
    movePin(doc, "tA", "5", "2");
    expect(nets(doc, "A")).toEqual(["", "P", "Q", "R", "S"]);
  });

  it("does not take a pin for free when a wire is written to go there", () => {
    const doc = star({ A: [{ cav: "1", net: "P" }, { cav: "2" }], B: [{ cav: "1", to: "A", pin: "2" }] });
    movePin(doc, "tA", "1", "2");
    expect(nets(doc, "A")[1]).toBe("P");
    expect(goes(doc, "B")).toEqual(["A.1"]);
  });

  it("keeps two wires of one pin together", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X" },
        { cav: "2", net: "P", to: "B", pin: "1" },
        { cav: "2", net: "P", to: "C", pin: "1" },
        { cav: "3", net: "Z" },
      ],
      B: [{ cav: "1", to: "A", pin: "2" }],
      C: [{ cav: "1", to: "A", pin: "2" }],
    });
    movePin(doc, "tA", "2", "1");
    expect(cavities(doc, "A")).toEqual(["1", "1", "2", "3"]);
    expect(nets(doc, "A")).toEqual(["P", "P", "X", "Z"]);
    expect([goes(doc, "B")[0], goes(doc, "C")[0]]).toEqual(["A.1", "A.1"]);
  });

  it("moves the starting pin of a net and the ground of a shield", () => {
    const doc = brakes();
    doc.nets!.find((n) => n.name === "BPS_5V")!.from = "Brakes.1";
    const cable: Cable = {
      name: "W1",
      cores: 0,
      twisted: false,
      shielded: true,
      grounds: [{ end: "Brakes", to: "Brakes.3" }],
    };
    doc.cables = [cable];
    movePin(doc, "tBrakes", "1", "3");
    expect(doc.nets!.find((n) => n.name === "BPS_5V")!.from).toBe("Brakes.3");
    expect(doc.cables[0]!.grounds![0]!.to).toBe("Brakes.2");
  });

  it("moves the other half of a mated pair the same way, unless it lacks one of the pins", () => {
    const pair = (pins: string[]): HarnessDoc => {
      const doc = star({
        A: [
          { cav: "1", net: "X" },
          { cav: "2", net: "Y" },
          { cav: "3", net: "Z" },
        ],
        B: pins.map((cav, i) => ({ cav, net: "XYZ"[i]! })),
      });
      doc.nodes.find((n) => n.name === "A")!.mate = "nB";
      doc.nodes.find((n) => n.name === "B")!.mate = "nA";
      return doc;
    };
    const both = pair(["1", "2", "3"]);
    expect(movePin(both, "tA", "3", "1")).toEqual({ mate: "B" });
    expect([nets(both, "A"), nets(both, "B")]).toEqual([
      ["Z", "X", "Y"],
      ["Z", "X", "Y"],
    ]);
    const short = pair(["1", "2"]);
    expect(movePin(short, "tA", "3", "1")).toEqual({});
    expect(nets(short, "B")).toEqual(["X", "Y"]);
  });

  it("adds a pin only the picture had, and does nothing for one that is not there", () => {
    const doc = brakes();
    movePin(doc, "tBrakes", "1", "5");
    expect(cavities(doc, "Brakes")).toEqual(["1", "2", "3", "4", "5"]);
    expect(nets(doc, "Brakes")[4]).toBe("BPS_5V");
    expect(movePin(doc, "tBrakes", "9", "1")).toBeNull();
    expect(movePin(doc, "tBrakes", "2", "2")).toBeNull();
  });

  it("is one step to undo", () => {
    const store = new Store();
    store.load(brakes());
    const before = JSON.stringify(store.doc);
    store.edit((d) => void movePin(d, "tBrakes", "3", "1"));
    expect(nets(store.doc, "Brakes").slice(0, 3)).toEqual(["BPS_GND", "BPS_5V", "BPS_F"]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("knows a pin with nothing on it, and what to call one with something", () => {
    const [t] = brakes().tables;
    expect([pinHasContent(t!, "1"), pinHasContent(t!, "4")]).toEqual([true, false]);
    expect(pinContentName(t!, "1")).toBe("BPS_5V");
  });
});
