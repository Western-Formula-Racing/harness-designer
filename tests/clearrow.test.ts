import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { connectNet } from "@/core/netconnect";
import { netsByName } from "@/core/nets";
import { clearRow, deleteFromSheet } from "@/core/rewire";
import { syncDerived } from "@/core/settle";
import type { HarnessDoc } from "@/core/types";
import { goes, star } from "./nethelpers";

const spliced = (): HarnessDoc => {
  const doc = star({
    ECU: [{ cav: "18", net: "5V" }, { cav: "19" }],
    APPS: [
      { cav: "2", net: "5V" },
      { cav: "5", net: "5V" },
    ],
  });
  connectNet(doc, "5V");
  return doc;
};

describe("clearing a pin", () => {
  it("leaves only the cavity, lets go at the other end, and stays empty with defaults set", () => {
    const doc = star({
      C1: [{ cav: "1", net: "24V", color: "red", to: "C2", pin: "1" }],
      C2: [{ cav: "1", net: "24V", color: "red", to: "C1", pin: "1" }],
    });
    doc.defaults = { color: "blue", size: "22" };
    clearRow(doc, "tC1", 0);
    syncDerived(doc);
    expect(doc.tables[0]!.rows[0]).toEqual(["1", "", "", "", "", "", ""]);
    expect(goes(doc, "C2")).toEqual([""]);
    expect(doc.tables[1]!.rows[0]![1]).toBe("24V");
  });

  it("clears a wire that only the other end has written", () => {
    const doc = star({ C1: [{ cav: "1", net: "X" }], C2: [{ cav: "4", to: "C1", pin: "1" }] });
    clearRow(doc, "tC1", 0);
    expect(goes(doc, "C2")).toEqual([""]);
  });

  it("leaves the other wire of a cavity with two", () => {
    const doc = star({
      C1: [
        { cav: "1", to: "C2", pin: "1" },
        { cav: "1", to: "C3", pin: "1" },
      ],
      C2: [{ cav: "1", to: "C1", pin: "1" }],
      C3: [{ cav: "1", to: "C1", pin: "1" }],
    });
    clearRow(doc, "tC1", 0);
    expect([goes(doc, "C1"), goes(doc, "C2"), goes(doc, "C3")]).toEqual([["", "C3.1"], [""], ["C1.1"]]);
  });

  it("takes one wire off a splice and not the others", () => {
    const doc = spliced();
    clearRow(doc, "tAPPS", 1);
    expect(goes(doc, "APPS")).toEqual(["S1", ""]);
    expect(goes(doc, "ECU")).toEqual(["S1", ""]);
  });
});

describe("deleting a splice on the sheet", () => {
  it("takes its name out of the tables and keeps the nets", () => {
    const doc = spliced();
    deleteFromSheet(doc, "node", doc.nodes.find((n) => n.style === "splice")!.id);
    expect([goes(doc, "ECU"), goes(doc, "APPS")]).toEqual([
      ["", ""],
      ["", ""],
    ]);
    expect(doc.tables[0]!.rows[0]![1]).toBe("5V");
    expect(normalizeDoc(doc).nodes.some((n) => n.style === "splice")).toBe(false);
  });

  it("leaves wires to a connector alone", () => {
    const doc = star({ C1: [{ cav: "1", to: "C2", pin: "1" }], C2: [{ cav: "1", to: "C1", pin: "1" }] });
    deleteFromSheet(doc, "node", "nC2");
    expect(goes(doc, "C1")).toEqual(["C2.1"]);
  });
});

describe("the list of nets", () => {
  it("is by name, whatever the case, with numbers in order, and does not reorder the file", () => {
    const nets = ["TSSI OK", "APPS 10", "can H", "APPS 2"].map((name) => ({
      name,
      color: "",
      join: "splice",
    }));
    const doc = normalizeDoc({ nets });
    expect(netsByName(doc).map((n) => n.name)).toEqual(["APPS 2", "APPS 10", "can H", "TSSI OK"]);
    expect(doc.nets!.map((n) => n.name)).toEqual(nets.map((n) => n.name));
  });
});
