import { describe, expect, it } from "vitest";
import { isPictureOnly } from "@/core/connectorpins";
import { normalizeDoc } from "@/core/normalize";
import { pinInfo } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import { cellAt, cellRect, tableSize } from "@/render/tables";
import { star } from "./nethelpers";

const info = (doc: HarnessDoc, id: string, cavity: string) =>
  pinInfo(doc)(
    doc.tables.find((t) => t.id === id)!,
    cavity,
  );
const splice = (id: string, name: string) => ({ id, x: 40, y: 40, kind: "junction", name, style: "splice" });
const withNodes = (doc: HarnessDoc, ...nodes: object[]): HarnessDoc =>
  normalizeDoc({ ...doc, nodes: [...doc.nodes, ...nodes] });

describe("what a pin is and where it goes", () => {
  it("names the net and the connector, from either end of the wire", () => {
    const doc = star({
      C1: [{ cav: "1", net: "24V", to: "ECU", pin: "3" }, { cav: "2" }],
      ECU: [{ cav: "3", net: "24V" }],
    });
    expect(info(doc, "tC1", "1")).toMatchObject({ what: "24V", to: ["ECU"], ends: ["ECU.3"] });
    expect(info(doc, "tECU", "3")).toMatchObject({ what: "24V", to: ["C1"], ends: ["C1.1"] });
    expect(info(doc, "tC1", "2")).toEqual({ what: "", to: [], ends: [], size: "" });
  });

  it("keeps splice notes on their original rows when a pin has several wires", () => {
    const doc = star({
      A: [
        { cav: "1", to: "S1" },
        { cav: "2", to: "S1" },
        { cav: "1", to: "S2" },
      ],
    });
    const table = doc.tables[0]!;
    table.beyond = { 0: { to: "B" }, 1: { to: "C" }, 2: { to: "D" } };
    const read = pinInfo(doc);
    expect(read(table, "2").ends).toEqual(["S1 → C"]);
    expect(read(table, "1").ends).toEqual(["S1 → B", "S2 → D"]);
  });

  it("follows the wire through splices, even one after another or in a ring", () => {
    const doc = withNodes(
      star({
        C1: [{ cav: "1", net: "24V", to: "S1" }],
        ECU: [
          { cav: "1", net: "24V", to: "S1" },
          { cav: "1", net: "24V", to: "S2" },
        ],
        PUMP: [{ cav: "1", net: "24V", to: "S2" }],
      }),
      splice("s1", "S1"),
      splice("s2", "S2"),
    );
    expect(info(doc, "tC1", "1")).toMatchObject({ to: ["ECU"], ends: ["S1 → ECU.1"] });
    expect(info(doc, "tECU", "1").to.sort()).toEqual(["C1", "PUMP"]);
  });

  it("says the splice when nothing else is on it yet, and a ring by its own name", () => {
    const doc = withNodes(
      star({
        C1: [
          { cav: "1", to: "S1" },
          { cav: "2", to: "GND1" },
        ],
        C2: [{ cav: "1", to: "GND1" }],
      }),
      splice("s1", "S1"),
      { id: "g", x: 9, y: 9, kind: "connector", name: "GND1", style: "ring" },
    );
    expect(info(doc, "tC1", "1").to).toEqual(["S1"]);
    expect(info(doc, "tC1", "2").to).toEqual(["GND1"]);
  });

  it("keeps a destination the drawing does not have", () => {
    const doc = star({ C1: [{ cav: "1", net: "SIG", to: "LINPOT" }] });
    expect(info(doc, "tC1", "1")).toMatchObject({ what: "SIG", to: ["LINPOT"] });
  });

  it("reads a table left out of the wiring as it is written", () => {
    const doc = star({ C1: [{ cav: "1", to: "C2", pin: "1" }], C2: [{ cav: "1" }] });
    doc.tables[0]!.autoLink = false;
    expect(info(doc, "tC1", "1")).toMatchObject({ to: ["C2"], ends: ["C2.1"] });
  });

  it("uses the signal column when there is no net, and gives the size its unit", () => {
    const doc = normalizeDoc({
      tables: [
        {
          id: "t",
          kind: "table",
          title: "C1",
          x: 0,
          y: 0,
          head: ["Cavity", "Signal", "AWG"],
          rows: [["1", "BRAKE", "22"]],
        },
      ],
    });
    expect(info(doc, "t", "1")).toMatchObject({ what: "BRAKE", size: "22 AWG" });
  });
});

describe("a table shown as its connector alone", () => {
  const picture = (type: string, title = "C1") =>
    normalizeDoc({
      tables: [
        {
          id: "t",
          kind: "table",
          title,
          x: 0,
          y: 0,
          head: ["Cavity", "Net", "To"],
          rows: [["1", "", ""]],
          connector: { type, only: true },
        },
      ],
    }).tables[0]!;
  const size = (t: ReturnType<typeof picture>) => tableSize(t, normalizeDoc({}).meta, (k) => k);

  it("is kept in the file, has no cells but its title, and is no bigger for more rows", () => {
    const t = picture("dtm-4s");
    expect(isPictureOnly(t)).toBe(true);
    expect(cellAt(t, { x: 5, y: 5 })).toEqual({ row: -2, col: 0 });
    expect(cellAt(t, { x: 5, y: 60 })).toBeNull();
    expect(cellRect(t, 0, 0)).toBeNull();
    expect(cellRect(t, -2, 0)).toMatchObject({ w: size(t).w });
    const before = size(t);
    t.rows.push(["2", "A very long name for a net indeed", ""]);
    expect(size(t)).toEqual(before);
  });

  it("keeps its rows when the type is not known here", () => {
    const t = picture("somebody-elses");
    expect(isPictureOnly(t)).toBe(false);
    expect(cellAt(t, { x: 5, y: 45 })).not.toBeNull();
  });
});

describe("a wire that goes to a splice", () => {
  const ends = (doc: HarnessDoc, id: string) => doc.tables.find((t) => t.id === id)!.beyond;
  const one = (extra: Parameters<typeof star>[0] = {}) =>
    withNodes(
      star({
        APPS: [
          { cav: "2", to: "S1" },
          { cav: "5", to: "S1" },
          { cav: "6", to: "ECU", pin: "1" },
        ],
        ECU: [
          { cav: "1", to: "APPS", pin: "6" },
          { cav: "18", to: "S1" },
        ],
        ...extra,
      }),
      splice("s1", "S1"),
    );

  it("says the pins it comes out at, and not the connector's own", () => {
    const doc = one();
    expect(ends(doc, "tAPPS")).toEqual({ 0: { to: "ECU", pins: "18" }, 1: { to: "ECU", pins: "18" } });
    expect(ends(doc, "tECU")).toEqual({ 1: { to: "APPS", pins: "2, 5" } });
    expect(doc.tables[0]!.rows[0]).toContain("S1");
    expect(info(doc, "tAPPS", "2").to).toEqual(["ECU"]);
    expect(info(doc, "tECU", "18").ends).toEqual(["S1 → APPS.2, APPS.5"]);
  });

  it("counts the ones there is no room for, and says its own pins when there are no others", () => {
    const doc = one({ X: ["1", "2"].map((cav) => ({ cav, to: "S1" })) });
    expect(ends(doc, "tECU")![1]).toEqual({ to: "APPS.2, APPS.5, X.1 +1" });
    const loop = withNodes(star({ C1: ["1", "2"].map((cav) => ({ cav, to: "S1" })) }), splice("s1", "S1"));
    expect(ends(loop, "tC1")).toEqual({ 0: { to: "C1", pins: "2" }, 1: { to: "C1", pins: "1" } });
  });

  it("goes with the splice, and is not believed when a file has it", () => {
    const doc = one();
    doc.nodes = doc.nodes.filter((n) => n.style !== "splice");
    doc.tables[0]!.beyond = { 0: { to: "LIES.1" } };
    expect(normalizeDoc(doc).tables.every((t) => !t.beyond)).toBe(true);
  });
});
