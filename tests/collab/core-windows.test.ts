/**
 * A window or a field that was open while somebody changed what it is about,
 * though in another place than it writes in: at the mate of a connector, on the
 * way of a wire, in the heading that says which unit a size is in.
 */
import { expect, it } from "vitest";
import { setGround, setWireCable } from "@/core/cables";
import { canTrunks, spliceLine } from "@/core/cansplice";
import { writeCell, writeHeading } from "@/core/celledit";
import { setConnectorType } from "@/core/connectorpins";
import { findTable } from "@/core/doc";
import { setNetSize } from "@/core/filldefaults";
import { connectNodes, mateConnectors, renameNode, spliceNode } from "@/core/graphedit";
import { checkMateOf } from "@/core/mates";
import { checkModules, plugIn } from "@/core/modules";
import { buildNetGraph } from "@/core/netgraph";
import { assignNet, findNet, netState, sourceConnector } from "@/core/nets";
import { connectEnds, deleteFromSheet } from "@/core/rewire";
import { routeWires } from "@/core/routing";
import { Store } from "@/core/store";
import { importTableRows } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { wireUnitOf } from "@/core/wiresize";
import { t } from "@/i18n";
import { workshop } from "./core-drawings";
import { Project, quiet, Someone } from "./core-people";

type Change = (doc: HarnessDoc) => unknown;

/** Bo keeps a menu or field open while Ada's edit arrives, then accepts it. */
function held(doc: HarnessDoc, first: Change, second: Change) {
  const project = new Project(doc);
  const ada = new Someone(project, "Ada");
  const { live, gone } = new Someone(project, "Bo");
  const store = new Store();
  store.share(
    {
      get seq() {
        return live.moment;
      },
      paused: false,
      canUndo: false,
      canRedo: false,
      undo: () => false,
      redo: () => false,
      revert: () => live.revert(),
      commit(reason, { since, ...how }) {
        const outcome = live.commit(reason, { since: since ?? live.moment, ...how });
        if (!outcome.ok) return "refused";
        return outcome.changed ? "made" : "nothing";
      },
    },
    live.doc,
  );
  const release = store.hold();
  expect(ada.do(first)).toEqual({ ok: true, changed: true });
  quiet(project);
  expect(live.moment).toBe(1);
  store.changedOutside(gone);
  release();
  store.edit(second);
  quiet(project);
  return { doc: project.doc, refused: store.refused };
}

it("checks the mate behind a shield drain", () => {
  const doc = workshop();
  Object.assign(doc.cables![0]!, { shielded: true, grounds: [{ end: "C4", to: "" }] });
  // C4 has no Net column. Its mate is what tells us where pin 2 goes.
  writeHeading(doc, "tC4", 2, "Notes");
  expect(connectEnds(doc, "C4.3", "C5.3").ok).toBe(true);
  setWireCable(doc, ["C4.3", "C5.3"], "W1");
  expect(connectEnds(doc, "C3.2", "S1").ok).toBe(true);
  expect(findTable(doc, "tC3")!.rows[1]![2]).toBe("GND");
  assignNet(doc, "tC6", 1, "5V");
  expect(mateConnectors(doc, "nC4", "nC3")).toBe(true);
  const before = buildNetGraph(doc);
  expect(before.rootOf("C4.2")).toBe(before.rootOf("S1"));
  const after = held(
    doc,
    (d) => mateConnectors(d, "nC4", "nC6"),
    (d) => setGround(d, "W1", "C4", "C4.2"),
  );
  const graph = buildNetGraph(after.doc);
  expect(graph.rootOf("C4.2")).toBe(graph.rootOf("C6.2"));
  expect(findTable(after.doc, "tC6")!.rows[1]![2]).toBe("5V");
  expect(after.doc.cables![0]!.grounds).toEqual([{ end: "C4", to: "" }]);
  expect(after.refused).toBe(true);
});

it("checks the socket added while choosing a CSV pinout", () => {
  const doc = workshop();
  expect(connectEnds(doc, "C3.1", "S1").ok).toBe(true);
  expect(spliceNode(doc, "j0")).toBe(true);
  doc.modules![0]!.sockets[0]!.pins[0]!.net = "GND";
  const table = findTable(doc, "tC3")!;
  const rows = structuredClone(table.rows);
  rows[0]![2] = "5V";
  rows[0]![3] = "RD";
  rows[0]![8] = "S2";
  const after = held(
    doc,
    (d) => plugIn(d, "nC3", "m1", "k1"),
    (d) => {
      expect(checkModules(d)[0]!.pins[0]!.verdict).toBe("match");
      expect(importTableRows(d, "tC3", [table.head!, ...rows]).refused).toBeUndefined();
    },
  );
  expect(checkModules(after.doc)[0]!.pins[0]).toMatchObject({ verdict: "match", has: ["GND"] });
  expect(after.refused).toBe(true);
});

it("keeps a net size in the unit shown while typing", () => {
  const doc = workshop();
  delete doc.wireUnit;
  expect(wireUnitOf(doc)).toBe("mm2");
  const after = held(
    doc,
    (d) => writeHeading(d, "tC1", 4, "AWG"),
    (d) => setNetSize(d, "SIG", "16"),
  );
  expect(wireUnitOf(after.doc)).toBe("awg");
  expect(findNet(after.doc, "SIG")!.size).toBeUndefined();
  expect(after.refused).toBe(true);
});

it("keeps the branch that a new wire runs through", () => {
  const doc = workshop();
  expect(routeWires(doc).some((r) => r.path.includes("b2"))).toBe(false);
  const after = held(
    doc,
    (d) => connectEnds(d, "C3.3", "C6.3"),
    (d) => {
      expect(routeWires(d).find((r) => r.wire.from === "C3.3")!.path).toContain("b2");
      deleteFromSheet(d, "segment", "b2");
    },
  );
  expect(routeWires(after.doc).find((r) => r.wire.from === "C3.3")!.unreachable).toBe(false);
  expect(after.refused).toBe(true);
});

it("checks both halves when setting a connector type", () => {
  const doc = workshop();
  expect(mateConnectors(doc, "nC3", "nC6")).toBe(true);
  const type = (id: string) => (d: HarnessDoc) => setConnectorType(d, id, "dtm-6s");
  const after = held(doc, type("tC6"), type("tC3"));
  expect(checkMateOf(after.doc, "nC3")!.wrongType).toBe(false);
  expect(after.refused).toBe(true);
});

it("does not save a source that left the net while the list was open", () => {
  const doc = workshop();
  Object.assign(findNet(doc, "SIG")!, { join: "separate", from: "C2.3" });
  for (const id of ["tC1", "tC2", "tC3", "tC6"]) assignNet(doc, id, 2, "SIG");
  const from = netState(doc, "SIG")!.pins.find((p) => p.id === "C3.3")!.id;
  const after = held(
    doc,
    (d) => (findTable(d, "tC3")!.autoLink = false),
    (d) => (findNet(d, "SIG")!.from = from),
  );
  const { net, pins } = netState(after.doc, "SIG")!;
  expect([net.from, sourceConnector(net, pins)]).toEqual(["C2.3", "C2"]);
  expect(after.refused).toBe(true);
});

it("rechecks that the CAN trunk still crosses the cut", () => {
  const doc = workshop();
  for (const [pin, line] of [
    [3, "CAN_H"],
    [4, "CAN_L"],
  ] as const) {
    const ends = [`C1.${pin}`, `C6.${pin}`] as const;
    expect(connectEnds(doc, ...ends).ok).toBe(true);
    setWireCable(doc, ends, "W2", "twistedShielded");
    writeCell(doc, "tC1", pin - 1, 1, line);
  }
  setGround(doc, "W2", "C6", "C6.5");
  const trunk = canTrunks(doc, "b2")[0]!;
  expect(trunk.ends).toEqual(["C1", "C6"]);
  const after = held(
    doc,
    (d) => connectNodes(d, "j0", "j5"),
    (d) => {
      expect(canTrunks(d, "b2")).toHaveLength(0);
      const at = { segment: "b2", share: 0.5, lengths: ["100 mm", "100 mm"] } as const;
      expect(spliceLine(d, t, at, trunk, []).ok).toBe(true);
    },
  );
  expect(after.doc.cables!.map((c) => c.name)).toEqual(["W1", "W2"]);
  expect(after.refused).toBe(true);
});

it("allows a connector rename across an unrelated CAN function", () => {
  const project = new Project(workshop());
  const ada = new Someone(project, "Ada");
  const bo = new Someone(project, "Bo");
  ada.do((d) => writeCell(d, "tC4", 0, 1, "CAN_H"));
  bo.do((d) => renameNode(d, d.nodes[0]!, "X"));
  quiet(project);
  expect(bo.refusals).toEqual([]);
  expect(project.doc.nodes[0]!.name).toBe("X");
});
