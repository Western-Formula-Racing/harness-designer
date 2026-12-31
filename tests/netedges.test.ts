import { describe, expect, it, vi } from "vitest";

import { findNode } from "@/core/doc";
import { deleteEntity, renameNode } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import { connectNet } from "@/core/netconnect";
import { assignNet, deleteNet, netsAt, netState, renameNet, setNetColor } from "@/core/nets";
import { connectEnds, moveWireEnd } from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";

import type { HarnessDoc } from "@/core/types";
import { buildWireList } from "@/core/wirelist";
import { at, goes, star } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const pin = { cav: "1", net: "N" };
const net = (join: string, more: object = {}) => ({ nets: [{ name: "N", color: "red", join, ...more }] });
const rowsOf = (doc: HarnessDoc, name: string): string[][] => doc.tables.find((x) => x.title === name)!.rows;
const terminal = (name: string, style: string) =>
  ({ id: `n${name}`, x: 9, y: 9, kind: "connector", name, style, refs: "" }) as HarnessDoc["nodes"][number];
const nodeNamed = (doc: HarnessDoc, name: string) => doc.nodes.find((n) => n.name === name)!;

describe("nets at the edges", () => {
  it("wires a net again after its splice is deleted on the sheet", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    deleteEntity(doc, "node", nodeNamed(doc, "S1").id);
    expect(netState(doc, "N")!.islands).toHaveLength(3);
    expect(connectNet(doc, "N", true)).toMatchObject({ added: 3, left: 1, blocked: false });
  });

  it.each(["splice", "separate"])("never leaves a %s net worse off by wiring it afresh", (join) => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ cav: "1" }] }, net(join));
    connectNet(doc, "N");
    // a pin whose wire goes to a connector the drawing does not have
    rowsOf(doc, "D")[0]!.splice(1, 6, "N", "red", "", "", "GONE", "4");
    expect(netState(doc, "N")!.islands).toHaveLength(2);
    expect(connectNet(doc, "N", true).left).toBeLessThanOrEqual(2);
  });

  it("keeps a net wired when its splice is renamed", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    connectNet(doc, "N");
    renameNode(doc, nodeNamed(doc, "S1"), "SPL1");
    expect(goes(doc, "A")).toEqual(["SPL1"]);
    expect(netState(doc, "N")!.islands).toHaveLength(1);
  });

  it("reads a joined destination beside a dash in the PIN column", () => {
    const doc = star({ A: [{ cav: "1", to: "B.1", pin: "-" }], B: [{ cav: "1", to: "A", pin: "1" }] });
    expect(buildWireList(doc).map((w) => [w.from, w.to])).toEqual([["A.1", "B.1"]]);
  });

  it("adds only the missing leg of a chain", () => {
    const doc = star({ A: [pin], B: [pin], C: [{ cav: "1" }] }, net("daisy", { order: ["A", "B", "C"] }));
    connectNet(doc, "N");
    rowsOf(doc, "C")[0]![1] = "N";
    expect(connectNet(doc, "N")).toMatchObject({ added: 1, removed: 0, left: 1 });
    expect(goes(doc, "B")).toEqual(["A.1", "C.1"]);
  });

  it("wired afresh, keeps the splice another net uses, the wire to a ring, and no spare rows", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ cav: "1", net: "M" }] }, net("splice"));
    connectNet(doc, "N");
    rowsOf(doc, "D")[0]![5] = "S1"; // a short, which rewiring N takes apart
    expect(netsAt(doc, "A.1").sort()).toEqual(["M", "N"]);
    expect(connectNet(doc, "N", true)).toMatchObject({
      removed: 3,
      added: 3,
      splices: [{ name: "S2" }],
      left: 1,
    });
    expect(goes(doc, "D")).toEqual(["S1"]);
    expect(nodeNamed(doc, "S1")).toBeDefined();
    expect(netsAt(doc, "A.1")).toEqual(["N"]);
    // its own splice it uses again
    const id = nodeNamed(doc, "S2").id;
    expect(connectNet(doc, "N", true)).toMatchObject({ removed: 3, added: 3, splices: [], left: 1 });
    expect(nodeNamed(doc, "S2").id).toBe(id);

    const ring = star({ A: [{ ...pin, to: "W1" }], B: [pin] }, net("daisy"));
    ring.nodes.push(terminal("W1", "ring"));
    connectNet(ring, "N");
    expect(goes(ring, "A")).toEqual(["W1", "B.1"]);
    expect(connectNet(ring, "N", true)).toMatchObject({ removed: 1, added: 1, left: 1 });
    expect(goes(ring, "A")).toEqual(["W1", "B.1"]);
  });

  it("puts the splice where it takes the least wire, and prefers one to a ring", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("splice"));
    // J is 2 m from K, where all three connectors are
    doc.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    for (const s of doc.segments) s.b = "K";
    doc.segments.push({ id: "JK", a: "J", b: "K", len: "2 m", refs: "" });
    connectNet(doc, "N");
    expect(wireRowsWithLength(doc).map((w) => w.lengthMm)).toEqual([100, 200, 300]);

    // two pins of one connector cannot be joined by a wire between them
    const same = star({ A: [pin, { cav: "2", net: "N" }] }, net("splice"));
    expect(connectNet(same, "N")).toMatchObject({ added: 2, splices: [{ name: "S1" }], left: 1 });

    const both = star(
      {
        A: [
          { ...pin, to: "W1" },
          { ...pin, to: "S9" },
        ],
        B: [pin],
      },
      net("splice"),
    );
    both.nodes.push(terminal("W1", "ring"), terminal("S9", "splice"));
    expect(connectNet(both, "N")).toMatchObject({ added: 1, left: 1 });
    expect(goes(both, "B")).toEqual(["S9"]);
  });

  it("starts separate wires from the pin chosen, or from the joint on the far side of one", () => {
    const two = [pin, { cav: "2", net: "N" }];
    const doc = star({ F: two, A: [pin] }, net("separate", { from: "F.2" }));
    connectNet(doc, "N");
    expect(goes(doc, "F")).toEqual(["", "A.1"]);

    const joint = star({ F: two, M: [pin], B: [pin], C: [pin], P: [pin] }, net("separate", { from: "F.1" }));
    findNode(joint, "nM")!.mate = "nP";
    findNode(joint, "nP")!.mate = "nM";
    joint.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    for (const s of joint.segments) if (["nP", "nB", "nC"].includes(s.a)) s.b = "K";
    expect(connectNet(joint, "N")).toMatchObject({ added: 3, left: 1 });
    expect([goes(joint, "B"), goes(joint, "C")]).toEqual([["P.1"], ["P.1"]]);
  });

  it("keeps two nets apart when they share a colour or are shorted together", () => {
    const doc = star(
      {
        A: [{ cav: "1", net: "N", to: "S1" }],
        B: [{ cav: "1", net: "M", to: "S1" }],
        C: [{ cav: "1", to: "S1" }],
      },
      {
        nets: [
          { name: "N", color: "red" },
          { name: "M", color: "red" },
        ],
      },
    );
    doc.nodes.push(terminal("S1", "splice"));
    const again = normalizeDoc(doc);
    expect(at(again, "C", 0, "Net")).toBe(""); // which of the two is not for us to say
    setNetColor(again, "n", "blue");
    expect([at(again, "A", 0, "Colour"), at(again, "B", 0, "Colour")]).toEqual(["blue", "red"]);
    // the unnamed pin comes along, the other net does not, and one already there is no clash
    expect(assignNet(again, "tA", 0, "M")).toEqual({ pins: 2, joinedTo: [] });
    expect([at(again, "C", 0, "Net"), at(again, "A", 0, "Colour")]).toEqual(["M", "red"]);
    expect(renameNet(again, "m", "m")).toBeNull();
    expect(at(again, "B", 0, "Net")).toBe("m");
    deleteNet(again, "M");
    expect(again.nets!.map((n) => n.name)).toEqual(["N"]);
  });

  it("moves the right one of two wires in a pin, whichever row it is in", () => {
    const doc = star(
      { A: [pin], B: [pin], C: [pin], D: [{ cav: "1" }] },
      net("daisy", { order: ["A", "B", "C"] }),
    );
    connectNet(doc, "N");
    // the end picked up is the pin with two wires: the other wire stays
    expect(moveWireEnd(doc, ["B.1", "C.1"], 0, "D.1").ok).toBe(true);
    expect(goes(doc, "B")).toEqual(["A.1", ""]);
    expect([goes(doc, "C"), goes(doc, "D")]).toEqual([["D.1"], ["C.1"]]);
    // and the end can go back to the row it left free
    expect(moveWireEnd(doc, ["D.1", "C.1"], 0, "B.1").ok).toBe(true);
    expect(goes(doc, "B")).toEqual(["A.1", "C.1"]);
    expect([goes(doc, "A"), goes(doc, "C"), goes(doc, "D")]).toEqual([["B.1"], ["B.1"], [""]]);
    expect(netState(doc, "N")!.islands).toHaveLength(1);
    // a third wire has no row to go in
    connectEnds(doc, "C.1", "D.1");
    expect(moveWireEnd(doc, ["A.1", "B.1"], 0, "C.1").ok).toBe(false);
  });

  it("still refuses a pin that a wire written at its other end only goes to", () => {
    const doc = star({
      A: [{ cav: "1", to: "B.1" }],
      B: [{ cav: "1" }],
      C: [{ cav: "1", to: "D.1" }],
      D: [{ cav: "1", to: "C.1" }],
    });
    for (const x of doc.tables) if (x.title === "B") x.rows[0]!.fill("", 1);
    expect(moveWireEnd(doc, ["C.1", "D.1"], 1, "B.1")).toMatchObject({
      ok: false,
      reason: "occupied",
      other: "A.1",
    });
  });
});
