import { describe, expect, it, vi } from "vitest";
import { findNode } from "@/core/doc";
import { cavityTables } from "@/core/cavity";
import { normalizeDoc } from "@/core/normalize";
import { wireListHeadings } from "@/core/factories";
import { connectNet } from "@/core/netconnect";
import { addNetColumn, adoptNets } from "@/core/nets";
import { netHighlight } from "@/core/netview";
import { wireRowsWithLength } from "@/core/routing";
import { sampleDoc } from "@/core/sample";
import { buildSchematic } from "@/core/schematic";
import type { HarnessDoc } from "@/core/types";
import { wireListCsv } from "@/core/wirelist";
import { star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const t = (key: string): string => key;
const pin = (cav: string, net: string) => ({ cav, net });
const lit = (doc: HarnessDoc, name: string) => netHighlight(doc, buildSchematic(doc), name)!;

describe("a net lit in both views", () => {
  const doc3 = () =>
    star(
      {
        A: [pin("1", "24V"), pin("2", "GND")],
        B: [pin("1", "24V")],
        C: [pin("7", "24V")],
        D: [pin("1", "GND")],
      },
      {
        nets: [
          { name: "24V", color: "red" },
          { name: "GND", color: "black" },
        ],
      },
    );

  it("takes in every pin, and shows the wires still missing", () => {
    const doc = doc3();
    const net = lit(doc, "24v");
    expect(net.name).toBe("24V");
    expect([...net.pins].sort()).toEqual(["A:0", "B:0", "C:0"]);
    expect([...net.boxes].sort()).toEqual(["A", "B", "C"]);
    expect(net.missing).toHaveLength(2);
    expect([...net.openNodes].sort()).toEqual(["nA", "nB", "nC"]);
    expect(net.wires.size).toBe(0);
    expect([...net.rows.get("tA")!]).toEqual([0]);
  });

  it("follows the wires through the splice, the branches included, and nothing else", () => {
    const doc = doc3();
    connectNet(doc, "24V");
    const net = lit(doc, "24V");
    expect(net.missing).toEqual([]);
    expect(net.openNodes.size).toBe(0);
    expect([...net.wires].sort()).toEqual(["A.1 S1", "B.1 S1", "C.7 S1"]);
    expect(net.boxes.has("S1")).toBe(true);
    expect(net.segments.has("sD")).toBe(false);
    expect(net.nodes.has("nD")).toBe(false);
    expect(net.segments.size).toBe(4);
  });

  it("carries on past a mated pair", () => {
    const doc = star({
      A: [pin("1", "N")],
      M: [{ cav: "3" }],
      F: [{ cav: "3" }],
      B: [{ cav: "1", to: "F", pin: "3" }],
    });
    findNode(doc, "nM")!.mate = "nF";
    findNode(doc, "nF")!.mate = "nM";
    const again = normalizeDoc(doc);
    again.tables.find((x) => x.title === "M")!.rows[0]![1] = "N";
    const net = lit(normalizeDoc(again), "N");
    expect([...net.boxes].sort()).toEqual(["A", "B", "F", "M"]);
    expect(net.wires.size).toBe(1);
  });

  it("is nothing for a net the drawing does not have", () => {
    expect(netHighlight(doc3(), buildSchematic(doc3()), "5V")).toBeNull();
  });
});

describe("a cavity with two wires", () => {
  it("is one cavity in the schematic, with both wires on it", () => {
    const doc = star(
      { A: [pin("1", "N")], B: [pin("1", "N")], C: [pin("1", "N")] },
      { nets: [{ name: "N", color: "red", join: "daisy", order: ["A", "B", "C"] }] },
    );
    connectNet(doc, "N");
    const model = buildSchematic(doc);
    expect(model.byName.get("B")!.pins).toHaveLength(1);
    expect(model.wires).toHaveLength(2);
  });
});

describe("the wire list", () => {
  it("has a Net column at the end, and only when a wire is on a net", () => {
    const doc = star(
      { A: [pin("1", "24V")], B: [pin("1", "24V")] },
      { nets: [{ name: "24V", color: "red" }] },
    );
    connectNet(doc, "24V");
    const rows = wireRowsWithLength(doc);
    const csv = wireListCsv(rows, wireListHeadings(t, undefined, true)).split("\r\n");
    expect(csv[0]!.endsWith("table.head.length;table.head.net")).toBe(true);
    expect(csv[1]).toBe("1;A.1;B.1;;red;;300 mm;24V");
    for (const row of rows) delete row.net;
    expect(wireListCsv(rows, wireListHeadings(t)).split("\r\n")[1]).toBe("1;A.1;B.1;;red;;300 mm");
  });

  it("gives the sample the same cut lengths with its pins on nets as without", () => {
    const plain = sampleDoc(t);
    const before = wireRowsWithLength(plain);
    const doc = sampleDoc(t);
    addNetColumn(doc, "Net");
    // every wire of one colour on a net of its own, the way a drawing gets its nets later
    for (const { table, cols } of cavityTables(doc)) {
      for (const row of table.rows) if (row[cols.dest]) row[cols.net!] = `N ${row[cols.color!]}`;
    }
    adoptNets(doc);
    const after = wireRowsWithLength(normalizeDoc(doc));
    expect(after.some((w) => w.net)).toBe(true);
    expect(after.map((w) => ({ ...w, net: undefined }))).toEqual(before);
    expect(before.some((w) => w.lengthMm !== undefined)).toBe(true);
  });
});
