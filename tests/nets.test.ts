import { describe, expect, it } from "vitest";
import { autoLinkRow } from "@/core/autolink";
import { cloneDoc, findNode } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { renameNode } from "@/core/graphedit";
import {
  addNet,
  addNetColumn,
  adoptNets,
  assignNet,
  deleteNet,
  findNet,
  isOverride,
  netState,
  renameNet,
  resetOverrides,
  setNetColor,
  syncNets,
  unusedNetNames,
  wiredOtherwise,
} from "@/core/nets";
import { connectNet } from "@/core/netconnect";
import { buildNetGraph } from "@/core/netgraph";
import { connectEnds, moveWireEnd } from "@/core/rewire";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import { validateDoc } from "@/core/validate";
import { setWireColor } from "@/core/wirecolor";
import { buildWireList } from "@/core/wirelist";
import { at, goes, star, table } from "./nethelpers";

const RED = { name: "24V", color: "red", join: "splice" };
const t = (key: string, p?: Record<string, string | number>): string => `${key} ${JSON.stringify(p ?? {})}`;
const issues = (doc: Parameters<typeof validateDoc>[0], rule: string): string[] =>
  validateDoc(doc, t)
    .filter((i) => i.rule === rule)
    .map((i) => i.message);

describe("nets in the drawing", () => {
  it("has none unless the drawing says so", () => {
    expect(normalizeDoc({}).nets).toBeUndefined();
    expect(normalizeDoc({ nets: [] }).nets).toBeUndefined();
    expect(normalizeDoc({ nets: "24V" }).nets).toBeUndefined();
  });

  it("survives a save and a reopen", () => {
    const nets = [RED, { name: "CAN_H", color: "yellow", join: "daisy", order: ["A", "B"] }];
    const doc = normalizeDoc({ nets });
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).nets).toEqual(nets);
  });

  it("keeps one entry per name and drops what cannot be read", () => {
    const doc = normalizeDoc({
      nets: [
        { name: " 24V ", color: "red" },
        { name: "24v", color: "blue" },
        { name: "" },
        { name: "-" },
        null,
        { name: "GND", color: "nonsense", join: "x", order: [1, "A", "A"] },
      ],
    });
    expect(doc.nets).toEqual([
      { name: "24V", color: "red", join: "splice" },
      { name: "GND", color: "", join: "splice", order: ["A"] },
    ]);
  });

  it("leaves a drawing with no Net column exactly as it was", () => {
    const doc = sampleDoc(t);
    const before = JSON.stringify(normalizeDoc(doc));
    const again = normalizeDoc(JSON.parse(before));
    syncNets(again);
    expect(JSON.stringify(again)).toBe(before);
    expect(again.nets).toBeUndefined();
  });
});

describe("colours from the net", () => {
  it("gives an empty pin the colour of its net, and not one that has a colour", () => {
    const doc = star(
      { A: [{ cav: "1", net: "24V" }], B: [{ cav: "1", net: "24V", color: "blue" }] },
      { nets: [RED] },
    );
    expect(at(doc, "A", 0, "Colour")).toBe("red");
    expect(at(doc, "B", 0, "Colour")).toBe("blue");
  });

  it("carries the net and colour to the pin at the other end, across a splice and through a joint", () => {
    const doc = star(
      {
        A: [{ cav: "1", net: "24V", to: "S1" }],
        B: [{ cav: "1", to: "S1" }],
        C: [{ cav: "3", to: "B", pin: "2" }],
        D: [{ cav: "3" }],
      },
      { nets: [RED] },
    );
    expect(at(doc, "B", 0, "Net")).toBe(""); // S1 is not on the sheet, so it joins nothing
    doc.nodes.push({ id: "nS1", x: 1, y: 1, kind: "connector", name: "S1", style: "splice", refs: "" });
    syncNets(doc);
    expect([at(doc, "B", 0, "Net"), at(doc, "B", 0, "Colour")]).toEqual(["24V", "red"]);
    findNode(doc, "nC")!.mate = "nD";
    findNode(doc, "nD")!.mate = "nC";
    assignNet(doc, "tC", 0, "24V");
    expect([at(doc, "D", 0, "Net"), at(doc, "D", 0, "Colour")]).toEqual(["24V", "red"]);
  });

  it("does not join through a connector that has no pin-out", () => {
    const doc = star({ A: [{ cav: "1", net: "24V", to: "X" }], B: [{ cav: "1", to: "X" }] }, { nets: [RED] });
    doc.nodes.push({ id: "nX", x: 1, y: 1, kind: "connector", name: "X", style: "plug", refs: "" });
    syncNets(doc);
    expect(at(doc, "B", 0, "Net")).toBe("");
  });

  it("adds a net it meets in a table to the list, and writes names one way", () => {
    const doc = star({
      A: [{ cav: "1", net: "CAN_H" }],
      B: [{ cav: "1", net: "can_h" }],
      C: [{ cav: "1", net: "-" }],
    });
    expect(doc.nets).toEqual([{ name: "CAN_H", color: "", join: "splice" }]);
    expect(at(doc, "B", 0, "Net")).toBe("CAN_H");
    expect(at(doc, "C", 0, "Net")).toBe("-");
  });

  it("leaves an isolated table alone", () => {
    const doc = star(
      { A: [{ cav: "1", net: "24V", to: "B", pin: "1" }], B: [{ cav: "1", to: "A", pin: "1" }] },
      { nets: [RED] },
    );
    const fresh = star(
      { A: [{ cav: "1", to: "B", pin: "1" }], B: [{ cav: "1", to: "A", pin: "1" }] },
      { nets: [RED] },
    );
    fresh.tables.find((x) => x.title === "B")!.autoLink = false;
    assignNet(fresh, "tA", 0, "24V");
    expect(at(doc, "B", 0, "Net")).toBe("24V");
    expect(at(fresh, "B", 0, "Net")).toBe("");
  });
});

describe("putting pins on a net", () => {
  const pair = () =>
    star(
      {
        A: [{ cav: "1", color: "blue", to: "B", pin: "1" }],
        B: [{ cav: "1", color: "blue", to: "A", pin: "1" }],
        C: [{ cav: "1" }],
      },
      { nets: [RED, { name: "12V", color: "orange" }] },
    );

  it("recolours the wire at both ends", () => {
    const doc = pair();
    expect(assignNet(doc, "tA", 0, "24v")).toEqual({ pins: 2, joinedTo: [] });
    for (const c of ["A", "B"])
      expect([at(doc, c, 0, "Net"), at(doc, c, 0, "Colour")]).toEqual(["24V", "red"]);
  });

  it("moves joined pins together, and keeps an override", () => {
    const doc = pair();
    assignNet(doc, "tA", 0, "24V");
    setWireColor(doc, ["A.1", "B.1"], "violet");
    assignNet(doc, "tB", 0, "12V");
    expect([at(doc, "A", 0, "Net"), at(doc, "A", 0, "Colour")]).toEqual(["12V", "violet"]);
    expect(isOverride(findNet(doc, "12V"), "violet")).toBe(true);
  });

  it("takes the whole wire off the net, keeping its colour", () => {
    const doc = pair();
    assignNet(doc, "tA", 0, "24V");
    assignNet(doc, "tA", 0, "");
    syncNets(doc);
    expect([at(doc, "A", 0, "Net"), at(doc, "B", 0, "Net"), at(doc, "B", 0, "Colour")]).toEqual([
      "",
      "",
      "red",
    ]);
  });

  it("makes a net it does not know", () => {
    const doc = pair();
    assignNet(doc, "tC", 0, "HVIL");
    expect(findNet(doc, "hvil")?.name).toBe("HVIL");
    expect(at(doc, "C", 0, "Net")).toBe("HVIL");
  });

  it("does not touch pins of another net it is wired to, and says so", () => {
    const doc = star(
      { A: [{ cav: "1", net: "24V", to: "B", pin: "1" }], B: [{ cav: "1", net: "12V", to: "A", pin: "1" }] },
      { nets: [RED, { name: "12V", color: "orange" }, { name: "5V", color: "blue" }] },
    );
    expect(assignNet(doc, "tA", 0, "5V")).toEqual({ pins: 1, joinedTo: ["12V"] });
    expect(at(doc, "B", 0, "Net")).toBe("12V");
    expect(issues(doc, "nets").some((m) => m.startsWith("validate.netShort"))).toBe(true);
  });
});

describe("editing a net", () => {
  const doc3 = () =>
    star(
      {
        A: [{ cav: "1", net: "24V" }],
        B: [{ cav: "1", net: "24V", color: "blue" }],
        C: [{ cav: "1", net: "24V" }],
      },
      { nets: [RED] },
    );

  it("recolours its wires and leaves the overrides", () => {
    const doc = doc3();
    setNetColor(doc, "24V", "orange");
    expect(["A", "B", "C"].map((c) => at(doc, c, 0, "Colour"))).toEqual(["orange", "blue", "orange"]);
    expect(netState(doc, "24V")?.overrides).toBe(1);
    expect(resetOverrides(doc, "24V")).toBe(1);
    expect(at(doc, "B", 0, "Colour")).toBe("orange");
  });

  it("reads one colour in two languages as the same colour", () => {
    expect(isOverride({ name: "24V", color: "red", join: "splice" }, "rosso")).toBe(false);
    expect(isOverride({ name: "24V", color: "red", join: "splice" }, "RD")).toBe(false);
    expect(isOverride({ name: "24V", color: "", join: "splice" }, "blue")).toBe(false);
  });

  it("keeps colours already written when the net is given its first one", () => {
    const doc = star({ A: [{ cav: "1", net: "X", color: "blue" }], B: [{ cav: "1", net: "X" }] });
    setNetColor(doc, "X", "red");
    expect([at(doc, "A", 0, "Colour"), at(doc, "B", 0, "Colour")]).toEqual(["blue", "red"]);
  });

  it("renames everywhere, and refuses a name that is taken or empty", () => {
    const doc = doc3();
    addNet(doc, "12V");
    expect(renameNet(doc, "24V", "12v")).toBe("taken");
    expect(renameNet(doc, "24V", " ")).toBe("empty");
    expect(renameNet(doc, "24V", "GLV+")).toBeNull();
    expect(at(doc, "C", 0, "Net")).toBe("GLV+");
    expect(findNet(doc, "24V")).toBeUndefined();
  });

  it("is taken off its pins when deleted, and does not come back", () => {
    const doc = doc3();
    deleteNet(doc, "24V");
    syncNets(doc);
    expect(doc.nets).toBeUndefined();
    expect(at(doc, "A", 0, "Net")).toBe("");
    expect(at(doc, "A", 0, "Colour")).toBe("red");
  });

  it("follows a connector that is renamed", () => {
    const doc = star(
      { A: [{ cav: "1", net: "24V" }] },
      { nets: [{ ...RED, join: "separate", from: "A.1", order: ["A"] }] },
    );
    renameNode(doc, findNode(doc, "nA")!, "FUSE");
    expect(doc.nets![0]).toMatchObject({ from: "FUSE.1", order: ["FUSE"] });
  });

  it("adds the column once, next to the cavity, to cavity tables only", () => {
    const doc = normalizeDoc({
      tables: [
        { id: "a", kind: "table", title: "A", head: ["Cavity", "To"], rows: [["1", "B.1"]] },
        { id: "n", kind: "table", title: "Notes", head: ["#", "Note"], rows: [["1", "x"]] },
        { ...table("Z", [{ cav: "1" }]) },
      ],
    });
    expect(addNetColumn(doc, "Net")).toEqual(["a"]);
    expect(doc.tables[0]!.rows[0]).toEqual(["1", "", "B.1"]);
    expect(addNetColumn(doc, "Net")).toEqual([]);
  });
});

describe("through the store", () => {
  it("fills in as part of the edit, in one undo step", () => {
    const store = new Store();
    store.load(star({ A: [{ cav: "1", net: "24V" }], B: [{ cav: "1" }] }, { nets: [RED] }));
    const before = JSON.stringify(store.doc);
    store.edit((doc) => void connectEnds(doc, "A.1", "B.1"));
    expect([at(store.doc, "B", 0, "Net"), at(store.doc, "B", 0, "Colour")]).toEqual(["24V", "red"]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("puts the net's colour back in a colour cell that is emptied", () => {
    const store = new Store();
    store.load(star({ A: [{ cav: "1", net: "24V", color: "blue" }] }, { nets: [RED] }));
    store.edit((doc) => void setWireColor(doc, ["A.1"], ""));
    expect(at(store.doc, "A", 0, "Colour")).toBe("red");
  });

  it("leaves a pin on its net when its wire is moved away", () => {
    const store = new Store();
    store.load(
      star(
        {
          A: [{ cav: "1", net: "24V", to: "B", pin: "1" }],
          B: [{ cav: "1", to: "A", pin: "1" }],
          C: [{ cav: "1" }],
        },
        { nets: [RED] },
      ),
    );
    store.edit((doc) => void moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1"));
    expect([at(store.doc, "B", 0, "Net"), at(store.doc, "C", 0, "Net")]).toEqual(["24V", "24V"]);
    expect(goes(store.doc, "B")).toEqual([""]);
  });
});

describe("two wires in one pin", () => {
  const chain = () =>
    star({
      A: [{ cav: "1", to: "B", pin: "1" }],
      B: [
        { cav: "1", to: "A", pin: "1" },
        { cav: "1", to: "C", pin: "1" },
      ],
      C: [{ cav: "1", to: "B", pin: "1" }],
      D: [{ cav: "1" }],
    });

  it("reads each row as its own wire, without a false cross-reference error", () => {
    const doc = chain();
    expect(buildWireList(doc).map((w) => [w.from, w.to])).toEqual([
      ["A.1", "B.1"],
      ["B.1", "C.1"],
    ]);
    expect(issues(doc, "cross-references")).toEqual([]);
    expect(autoLinkRow(doc, "tC", 0).status).toBe("already");
  });

  it("moves and colours only the wire that was asked for", () => {
    const doc = chain();
    expect(moveWireEnd(doc, ["B.1", "C.1"], 1, "D.1").ok).toBe(true);
    expect(goes(doc, "B")).toEqual(["A.1", "D.1"]);
    expect(goes(doc, "C")).toEqual([""]);
    setWireColor(doc, ["B.1", "D.1"], "green");
    expect([at(doc, "B", 0, "Colour"), at(doc, "B", 1, "Colour")]).toEqual(["", "green"]);
  });
});

describe("what the check says about nets", () => {
  it("does not mind one net's colour in many connectors, nor two nets of one colour", () => {
    const pins = (net: string, cav: string) => ({ cav, net });
    const doc = star(
      {
        A: [pins("24V", "1"), pins("12V", "2")],
        B: [pins("24V", "1"), pins("12V", "2")],
        C: [pins("24V", "1"), pins("12V", "2")],
      },
      { nets: [RED, { name: "12V", color: "red" }] },
    );
    expect(issues(doc, "wire-ends")).toEqual([]);
  });

  it("still counts the colours of wires on no net", () => {
    const doc = star({
      A: [{ cav: "1", color: "red" }],
      B: [{ cav: "1", color: "red" }],
      C: [{ cav: "1", color: "red" }],
    });
    expect(issues(doc, "wire-ends")).toHaveLength(1);
  });

  it("reports pins not joined and colours that differ", () => {
    const doc = star(
      {
        A: [{ cav: "1", net: "24V", to: "B", pin: "1" }],
        B: [{ cav: "1", to: "A", pin: "1" }],
        C: [{ cav: "1", net: "24V", color: "blue" }],
      },
      { nets: [RED] },
    );
    const found = issues(doc, "nets");
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('"n":2');
    expect(found[1]).toContain('"list":"C.1"');
  });

  it("copes with a net that has no pins", () => {
    expect(issues(star({ A: [{ cav: "1" }] }, { nets: [RED] }), "nets")).toEqual([]);
    expect(netState(cloneDoc(star({ A: [] }, { nets: [RED] })), "24V")?.islands).toEqual([]);
  });
});

describe("a drawing that has not asked for nets", () => {
  const old = () =>
    normalizeDoc({
      nodes: [{ id: "nA", x: 0, y: 0, kind: "connector", name: "A" }],
      tables: [
        table("A", [
          { cav: "1", net: "whatever", color: "red" },
          { cav: "2", net: "Whatever" },
        ]),
      ],
    });

  it("keeps a column called Net as the text it is", () => {
    const store = new Store();
    store.load(old());
    store.edit((doc) => (doc.meta.title = "x"));
    expect(store.doc.nets).toBeUndefined();
    expect(at(store.doc, "A", 1, "Net")).toBe("Whatever");
    expect(buildWireList(store.doc).every((w) => w.net === undefined)).toBe(true);
  });

  it("takes the names up when it does", () => {
    const doc = old();
    expect(unusedNetNames(doc)).toEqual(["whatever"]);
    adoptNets(doc);
    expect(doc.nets).toEqual([{ name: "whatever", color: "", join: "splice" }]);
    expect(at(doc, "A", 1, "Net")).toBe("whatever");
    expect(unusedNetNames(doc)).toEqual([]);
  });
});

describe("destinations in every spelling", () => {
  it("finds the other end of a wire however the two tables write it", () => {
    for (const [to, pinCell] of [
      ["B.1", ""],
      ["B", "1"],
      ["B.1", "-"],
      ["B.1", "1"],
    ]) {
      const doc = star(
        {
          A: [{ cav: "1", net: "24V", to: to!, pin: pinCell! }],
          B: [{ cav: "1", color: "blue", to: "A", pin: "1" }],
        },
        { nets: [RED] },
      );
      expect([to, pinCell, at(doc, "A", 0, "Colour")]).toEqual([to, pinCell, "blue"]);
    }
  });

  it("renames a splice and a ring in the wires that go to them", () => {
    const doc = star({
      A: [{ cav: "1", to: "S1" }],
      B: [{ cav: "1", to: "S1 → W1" }],
      C: [{ cav: "1", to: "S11" }],
    });
    doc.nodes.push({ id: "s", x: 1, y: 1, kind: "connector", name: "S1", style: "splice", refs: "" });
    expect(renameNode(doc, findNode(doc, "s")!, "SPL")).toBe(2);
    expect(["A", "B", "C"].map((c) => at(doc, c, 0, "To"))).toEqual(["SPL", "SPL → W1", "S11"]);
  });
});

describe("dragging wires on nets", () => {
  it("prefers the net's colour to the drawing's default one", () => {
    const doc = star(
      { A: [{ cav: "1", net: "24V", to: "S1" }], B: [{ cav: "1" }] },
      { nets: [RED], defaults: { color: "black", size: "", type: "" } },
    );
    doc.nodes.push({ id: "s", x: 1, y: 1, kind: "connector", name: "S1", style: "splice", refs: "" });
    connectEnds(doc, "B.1", "S1");
    expect(at(doc, "B", 0, "Colour")).toBe("red");
  });

  it("does not lay a wire on top of the one already between two pins", () => {
    const doc = star({
      A: [
        { cav: "1", to: "B", pin: "1" },
        { cav: "1", to: "C", pin: "1" },
      ],
      B: [{ cav: "1", to: "A", pin: "1" }],
      C: [{ cav: "1", to: "A", pin: "1" }],
    });
    const before = JSON.stringify(doc);
    expect(moveWireEnd(doc, ["A.1", "C.1"], 1, "B.1")).toMatchObject({ ok: false, reason: "occupied" });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe("telling the person", () => {
  it("reports a row on a net that has no cavity", () => {
    const doc = star({ A: [{ cav: "", net: "24V" }], B: [{ cav: "1", net: "24V" }] }, { nets: [RED] });
    expect(issues(doc, "nets")).toEqual(['validate.netNoCavity {"net":"24V","owner":"A"}']);
  });

  it("knows a net wired some other way than it is set to be", () => {
    const pins = {
      A: [{ cav: "1", net: "24V" }],
      B: [{ cav: "1", net: "24V" }],
      C: [{ cav: "1", net: "24V" }],
    };
    const doc = star(pins, { nets: [RED] });
    connectNet(doc, "24V");
    const otherwise = (): boolean => wiredOtherwise(buildNetGraph(doc), netState(doc, "24V")!);
    expect(otherwise()).toBe(false);
    doc.nets![0]!.join = "daisy";
    expect(otherwise()).toBe(true);
    connectNet(doc, "24V", true);
    expect(otherwise()).toBe(false);
    doc.nets![0]!.join = "splice";
    expect(otherwise()).toBe(true);
  });
});
