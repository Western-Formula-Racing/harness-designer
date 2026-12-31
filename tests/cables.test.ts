import { describe, expect, it, vi } from "vitest";
import {
  addCable,
  addCableColumn,
  adoptCables,
  cableMismatches,
  cableStates,
  deleteCable,
  findCable,
  renameCable,
  setGround,
  setWireCable,
  unusedCableNames,
} from "@/core/cables";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { findNode } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { renameNode } from "@/core/graphedit";
import { cableLines, routedWireList, wireListHeadings } from "@/core/factories";
import { connectNet } from "@/core/netconnect";
import { connectEnds, disconnectWire, moveWireEnd } from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { buildWireList, wireListCsv, wireListRows } from "@/core/wirelist";
import { at, star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const t = (key: string, p?: Record<string, string | number>): string =>
  p?.["name"] ? `${key}:${p["name"]}` : key;
const two = [
  { cav: "1", net: "CAN_H" },
  { cav: "2", net: "CAN_L" },
];

/** A CAN bus through three devices, each leg a wire for H and one for L. */
function bus(): HarnessDoc {
  const doc = star(
    { A: two, B: two, C: two, D: [{ cav: "1" }] },
    {
      nets: ["CAN_H", "CAN_L"].map((name, i) => ({
        name,
        color: i ? "green" : "yellow",
        join: "daisy",
        order: ["A", "B", "C"],
      })),
    },
  );
  connectNet(doc, "CAN_H");
  connectNet(doc, "CAN_L");
  addCableColumn(doc, "Cable");
  return doc;
}
const issues = (doc: HarnessDoc): string[] =>
  validateDoc(doc, t)
    .filter((i) => i.rule === "cables")
    .map((i) => `${i.severity} ${i.message}`);

describe("cables in the drawing", () => {
  it("reads only what makes sense, and survives a save", () => {
    const doc = normalizeDoc({
      cables: [
        {
          name: "CAN1",
          twisted: true,
          shielded: true,
          cores: 2,
          grounds: [{ end: "A", to: "A.5" }, { end: "A", to: "x" }, { to: "y" }, 3],
        },
        { name: "can1" },
        { name: "X", cores: -1 },
        { name: " " },
        "no",
      ],
    });
    expect(doc.cables).toEqual([
      { name: "CAN1", twisted: true, shielded: true, cores: 2, grounds: [{ end: "A", to: "A.5" }] },
      { name: "X", twisted: false, shielded: false, cores: 0 },
    ]);
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).cables).toEqual(doc.cables);
  });

  it("changes nothing in a drawing without them", () => {
    const doc = normalizeDoc(sampleDoc(t));
    expect(doc.cables).toBeUndefined();
    const rows = wireRowsWithLength(doc);
    expect(wireListRows(rows, cableLines(t as never, doc))).toEqual(wireListRows(rows));
  });
});

describe("putting wires in a cable", () => {
  it("writes both ends of the right leg, where a pin has two wires", () => {
    const doc = bus();
    expect(setWireCable(doc, ["A.1", "B.1"], "CAN1")).toBe(2);
    expect(setWireCable(doc, ["B.1", "C.1"], "CAN2")).toBe(2);
    expect([0, 1].map((r) => at(doc, "B", r, "Cable"))).toEqual(["CAN1", "CAN2"]);
    expect(at(doc, "C", 0, "Cable")).toBe("CAN2");
    expect(setWireCable(doc, ["A.1", "B.1"], "")).toBe(2);
    expect(at(doc, "A", 0, "Cable")).toBe("");
  });

  it("reaches a wire that ends at a splice", () => {
    const doc = star({
      A: [{ cav: "1", net: "N" }],
      B: [{ cav: "1", net: "N" }],
      C: [{ cav: "1", net: "N" }],
    });
    connectNet(doc, "N");
    addCableColumn(doc, "Cable");
    expect(setWireCable(doc, ["A.1", "S1"], "X")).toBe(1);
    expect(cableStates(doc)[0]!.ends).toEqual(["A", "S1"]);
  });

  it("fills the other end from the one that is written, and makes a cable it does not know", () => {
    const store = new Store();
    store.load(bus());
    store.edit((doc) => {
      const table = doc.tables.find((x) => x.title === "A")!;
      table.rows[0]![table.head!.indexOf("Cable")] = "NEW";
    });
    // until the drawing uses cables, a column called that is only text
    expect(at(store.doc, "B", 0, "Cable")).toBe("");
    expect(store.doc.cables).toBeUndefined();
    expect(buildWireList(store.doc).some((w) => w.cable)).toBe(false);
    expect(unusedCableNames(store.doc)).toEqual(["NEW"]);
    store.edit(adoptCables);
    expect(at(store.doc, "B", 0, "Cable")).toBe("NEW");
    expect(findCable(store.doc, "new")).toEqual({ name: "NEW", twisted: false, shielded: false, cores: 0 });
  });

  it("goes with a wire that is moved, and is cleared when it is deleted", () => {
    const doc = bus();
    setWireCable(doc, ["B.1", "C.1"], "CAN2");
    moveWireEnd(doc, ["B.1", "C.1"], 1, "D.1");
    expect([at(doc, "D", 0, "Cable"), at(doc, "C", 0, "Cable")]).toEqual(["CAN2", ""]);
    disconnectWire(doc, ["B.1", "D.1"]);
    expect(at(doc, "D", 0, "Cable")).toBe("");
    connectEnds(doc, "D.1", "C.1");
    expect(at(doc, "C", 0, "Cable")).toBe("");
  });

  it("is left by the wires of a net that is wired afresh", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    connectNet(doc, "CAN_H", true);
    expect(wireRowsWithLength(doc).some((w) => w.cable)).toBe(false);
  });
});

describe("editing a cable", () => {
  it("renames it on its wires, and refuses a taken or empty name", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    addCable(doc, "OTHER");
    expect(renameCable(doc, "CAN1", "other")).toBe("taken");
    expect(renameCable(doc, "CAN1", "")).toBe("empty");
    expect(renameCable(doc, "CAN1", "CAN-A")).toBeNull();
    expect(at(doc, "B", 0, "Cable")).toBe("CAN-A");
  });

  it("deletes it and keeps the wires", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    const wires = wireRowsWithLength(doc).length;
    deleteCable(doc, "CAN1");
    expect(doc.cables).toBeUndefined();
    expect(wireRowsWithLength(doc)).toHaveLength(wires);
    expect(at(doc, "A", 0, "Cable")).toBe("");
  });

  it("follows a connector that is renamed", () => {
    const doc = bus();
    addCable(doc, "CAN1", "twistedShielded");
    setGround(doc, "CAN1", "A", "A.2");
    renameNode(doc, findNode(doc, "nA")!, "ECU");
    expect(findCable(doc, "CAN1")!.grounds).toEqual([{ end: "ECU", to: "ECU.2" }]);
    setGround(doc, "CAN1", "ECU", null);
    expect(findCable(doc, "CAN1")!.grounds).toBeUndefined();
  });
});

describe("the check", () => {
  it("is content with a complete shielded pair grounded at one end", () => {
    const doc = bus();
    addCable(doc, "CAN1", "twistedShielded");
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    expect(issues(doc)).toEqual(["warning validate.cableCores:CAN1", "warning validate.shieldOpen:CAN1"]);
    setWireCable(doc, ["A.2", "B.2"], "CAN1");
    setGround(doc, "CAN1", "A", "shell");
    expect(issues(doc)).toEqual([]);
    setGround(doc, "CAN1", "B", "");
    expect(issues(doc)).toEqual(["warning validate.shieldBoth:CAN1", "warning validate.shieldTo:CAN1"]);
    setGround(doc, "CAN1", "B", null);
    setGround(doc, "CAN1", "C", "x");
    expect(issues(doc)).toEqual(["error validate.shieldEnd:CAN1"]);
  });

  it("refuses wires that go to different places, and too many of them", () => {
    const doc = bus();
    addCable(doc, "CAN1", "twisted");
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    setWireCable(doc, ["B.2", "C.2"], "CAN1");
    expect(issues(doc)).toEqual(["error validate.cableEnds:CAN1"]);
    setWireCable(doc, ["A.2", "B.2"], "CAN1");
    expect(issues(doc)).toContain("error validate.cableCores:CAN1");
  });

  it("reports ends that disagree, and a cable with nothing in it", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "X");
    const table = doc.tables.find((x) => x.title === "B")!;
    table.rows[0]![table.head!.indexOf("Cable")] = "Y";
    addCable(doc, "Y");
    expect(cableMismatches(doc)).toEqual([{ from: "A.1", to: "B.1", a: "X", b: "Y" }]);
    expect(issues(doc)).toContain("error validate.cableMismatch");
    expect(issues(doc)).toContain("warning validate.cableEmpty:Y");
  });
});

describe("the wire list with cables", () => {
  const list = (doc: HarnessDoc): string[][] => {
    const { wires, cables } = routedWireList(t, doc);
    return wireListRows(wires, cables);
  };

  it("keeps an empty drawing with a declared cable free of wire and cable rows", () => {
    const doc = normalizeDoc({ cables: [{ name: "CAN1" }] });
    expect(routedWireList(t, doc)).toEqual({ wires: [], headings: wireListHeadings(t), cables: [] });
  });

  it("has the cable as one line with one length, and its wires under it", () => {
    const doc = bus();
    addCable(doc, "CAN1", "twisted");
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    setWireCable(doc, ["A.2", "B.2"], "CAN1");
    const rows = list(doc);
    expect(rows.map((r) => [r[0], r[1], r[2], r[6], r[8]])).toEqual([
      ["1", "A", "B", "300 mm", "CAN1"],
      ["1a", "A.1", "B.1", "wirelist.inCable:CAN1", "CAN1"],
      ["1b", "A.2", "B.2", "wirelist.inCable:CAN1", "CAN1"],
      ["2", "B.1", "C.1", "500 mm", ""],
      ["3", "B.2", "C.2", "500 mm", ""],
    ]);
    const { wires, headings, cables } = routedWireList(t, doc);
    expect(rows.every((r) => r.length === headings.length)).toBe(true);
    expect(wireListCsv(wires, headings, cables).split("\r\n")).toHaveLength(6);
  });

  it("keeps the length of every wire of a cable that cannot be made", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "BAD");
    setWireCable(doc, ["B.2", "C.2"], "BAD");
    const rows = list(doc);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r[6])).toEqual(["300 mm", "300 mm", "500 mm", "500 mm"]);
  });

  it("leaves the length of the cable blank when it is not known", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "X");
    doc.segments[0]!.len = "";
    expect(list(doc)[0]![6]).toBe("");
  });
});

describe("copies, shields and columns of its own", () => {
  it("leaves the cable behind when a connector is copied", () => {
    const doc = bus();
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    const clip = copySelection(doc, [
      { type: "node", id: "nA" },
      { type: "table", id: "tA" },
    ]);
    pasteClipping(doc, clip, { x: 900, y: 900 }, false);
    const copy = doc.tables[doc.tables.length - 1]!;
    expect(copy.rows[0]![copy.head!.indexOf("Cable")]).toBe("");
    expect(at(doc, "A", 0, "Cable")).toBe("CAN1");
  });

  it("says in the wire list what to do with the shield at each end", () => {
    const doc = bus();
    addCable(doc, "CAN1", "twistedShielded");
    setWireCable(doc, ["A.1", "B.1"], "CAN1");
    setWireCable(doc, ["A.2", "B.2"], "CAN1");
    const words = (key: string, p?: Record<string, string | number>): string =>
      [key, p?.["to"], p?.["end"]].filter(Boolean).join(" ");
    const kind = (): string => cableLines(words, doc)[0]!.kind;
    expect(kind()).toBe("cables.kind.twistedShielded, wirelist.shieldOpen A, wirelist.shieldOpen B");
    setGround(doc, "CAN1", "A", "shell");
    setGround(doc, "CAN1", "B", "");
    expect(kind()).toBe("cables.kind.twistedShielded, wirelist.shieldTo shell A, wirelist.shieldGround B");
  });

  it("leaves a column called Cable alone when wires are moved in a drawing with no cables", () => {
    const doc = bus();
    const text = (name: string): string => at(doc, name, 0, "Cable");
    for (const x of doc.tables) x.rows[0]![x.head!.indexOf("Cable")] = `LAPP ${x.title}`;
    moveWireEnd(doc, ["A.1", "B.1"], 1, "D.1");
    disconnectWire(doc, ["A.1", "D.1"]);
    expect(["A", "B", "D"].map(text)).toEqual(["LAPP A", "LAPP B", "LAPP D"]);
  });

  it("puts no cable on the list for a wire that is not there", () => {
    const doc = bus();
    expect(setWireCable(doc, ["A.1", "C.1"], "X")).toBe(0);
    expect(doc.cables).toBeUndefined();
  });
});
