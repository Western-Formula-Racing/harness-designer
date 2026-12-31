import { describe, expect, it } from "vitest";
import { findNode, tableForNode } from "@/core/doc";
import { cavityTable } from "@/core/factories";
import { mateConnectors } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import {
  canMate,
  checkMateOf,
  checkMates,
  copyPins,
  facingTowards,
  mateChoices,
  mateHasProblem,
  mateName,
  mateNeeds,
  noseOf,
} from "@/core/mates";
import { syncNets } from "@/core/nets";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { t } from "@/i18n";

const HEAD = ["Cavity", "Net", "Colour", "AWG", "To", "PIN", "Notes"];
type Pin = [cavity: string, net?: string, to?: string, pin?: string];

/** Connectors in a row, each with its pins, and no branches. */
function doc(pins: Record<string, Pin[]>, types: Record<string, string> = {}): HarnessDoc {
  return normalizeDoc({
    nodes: Object.keys(pins).map((name, i) => ({
      id: name,
      x: i * 300,
      y: 0,
      kind: "connector",
      name,
      style: "plug",
    })),
    tables: Object.entries(pins).map(([name, rows]) => ({
      id: `t${name}`,
      x: 0,
      y: 0,
      kind: "table",
      title: name,
      node: name,
      head: HEAD,
      rows: rows.map(([cav, net = "", to = "", pin = ""]) => [cav, net, "", "", to, pin, ""]),
      connector: { type: types[name] ?? "" },
    })),
    nets: [{ name: "24V" }, { name: "GND" }, { name: "CAN_H" }],
  });
}
const mated = (...args: Parameters<typeof doc>): HarnessDoc => {
  const d = doc(...args);
  const [a, b] = d.nodes;
  mateConnectors(d, a!.id, b!.id);
  return d;
};
const errors = (d: HarnessDoc): string[] =>
  validateDoc(d, (key, params) => `${key} ${JSON.stringify(params ?? {})}`)
    .filter((i) => i.rule === "mates" || i.rule === "nets")
    .map((i) => `${i.severity} ${i.message.split(" ")[0]}`);

describe("the nets of a mated pair", () => {
  it("passes when every pin is on the same net, whatever case it is written in", () => {
    const d = mated({ A: [["1", "24V"], ["2"]], B: [["1", " 24v"], ["2"]] });
    expect(checkMates(d)).toHaveLength(1);
    expect(mateHasProblem(checkMates(d)[0]!)).toBe(false);
    expect(errors(d)).toEqual([]);
  });

  it("says which pin is on two nets, from either half, and only once in the check", () => {
    const d = mated({
      A: [
        ["1", "24V"],
        ["2", "GND"],
      ],
      B: [
        ["1", "GND"],
        ["2", "GND"],
      ],
    });
    // the pair is the same one whichever half it is asked of
    for (const half of ["A", "B"]) {
      const { wrong } = checkMateOf(d, half)!;
      expect(wrong.map((w) => w.pin)).toEqual(["1"]);
      const nets = Object.fromEntries(wrong[0]!.sides.map((s) => [s.node.name, s.nets]));
      expect(nets).toEqual({ A: ["24V"], B: ["GND"] });
    }
    expect(errors(d).filter((e) => e.startsWith("error"))).toEqual(["error validate.matePin"]);
    const needs = mateNeeds(checkMates(d));
    expect(needs.get("tA")?.get(0)).toMatchObject({ net: "GND", mate: "B" });
    expect(needs.get("tB")?.get(0)).toMatchObject({ net: "24V", mate: "A" });
    expect(needs.get("tA")?.has(1)).toBe(false);
  });

  it("still tells nets that are wired together on one side of the mate", () => {
    const d = mated({
      A: [["1", "24V", "C", "1"]],
      B: [["1", "GND"]],
      C: [["1", "CAN_H", "A", "1"]],
    });
    expect(
      errors(d)
        .filter((e) => e.startsWith("error"))
        .sort(),
    ).toEqual(["error validate.matePin", "error validate.netShort"]);
  });

  it("gives a pin with no net the one across from it, and is then content", () => {
    const d = mated({ A: [["1", "24V"]], B: [["1"]] });
    expect(mateHasProblem(checkMates(d)[0]!)).toBe(true);
    syncNets(d);
    expect(tableForNode(d, "B")!.rows[0]![1]).toBe("24V");
    expect(mateHasProblem(checkMates(d)[0]!)).toBe(false);
  });

  it("marks a net on a pin the other half does not have, and lets an unused one be", () => {
    const d = mated({ A: [["1", "24V"], ["2", "GND"], ["3"]], B: [["1", "24V"]] });
    const { wrong } = checkMateOf(d, "A")!;
    expect(wrong.map((w) => w.pin)).toEqual(["2"]);
    expect(mateNeeds(checkMates(d)).get("tA")?.get(1)).toMatchObject({ absent: true });
    expect(errors(d)).toContain("error validate.matePinMissing");
  });

  it("knows types that do not go into each other, and says nothing of one not picked", () => {
    const pins = { A: [["1"]] as Pin[], B: [["1"]] as Pin[] };
    expect(checkMates(mated(pins, { A: "dtm-4s", B: "dtm-4p" }))[0]!.wrongType).toBe(false);
    expect(checkMates(mated(pins, { A: "dtm-4s", B: "dtm-4s" }))[0]!.wrongType).toBe(true);
    expect(checkMates(mated(pins, { A: "dtm-4s" }))[0]!.wrongType).toBe(false);
  });

  it("has nothing to say of connectors that are apart, or have no table", () => {
    const d = doc({ A: [["1", "24V"]], B: [["1", "GND"]] });
    expect(checkMates(d)).toEqual([]);
    expect(checkMateOf(d, "A")).toBeUndefined();
    d.tables = d.tables.filter((t) => t.id !== "tB");
    mateConnectors(d, "A", "B");
    expect(mateHasProblem(checkMates(d)[0]!)).toBe(false);
  });
});

describe("the other half", () => {
  it("has the same pins on the same nets, and none of the wires", () => {
    const d = doc({ A: [["1", "24V", "C", "7"], ["1", "24V", "D", "8"], ["2"]] }, { A: "dtm-12s-a" });
    const from = tableForNode(d, "A")!;
    from.rows[0]![2] = "red";
    from.rows[0]![6] = "620 mm";
    const to = { ...from, rows: [], head: [] };
    expect(copyPins(from, to)).toBe(2);
    expect(to.rows).toEqual([
      ["1", "24V", "red", "", "", "", ""],
      ["2", "", "", "", "", "", ""],
    ]);
    expect(to.connector).toEqual({ type: "dtm-12p-a" });
    expect(from.rows).toHaveLength(3);
  });

  it("has a Length column even when the first half has none, and none of its lengths", () => {
    const made = (head: string[], row: string[]) => {
      const from = { ...cavityTable(t, 0, 0), head, rows: [row] };
      const to = cavityTable(t, 0, 0);
      copyPins(from, to);
      return { head: to.head, rows: to.rows };
    };
    const length = t("table.head.wireLength");
    // where a table that is given the column gets it: after the wire size, or before the destination
    expect(made(HEAD, ["1", "24V", "red", "16", "C", "7", "seal"])).toEqual({
      head: ["Cavity", "Net", "Colour", "AWG", length, "To", "PIN", "Notes"],
      rows: [["1", "24V", "red", "16", "", "", "", ""]],
    });
    expect(made(["Cavity", "To"], ["1", "C.7"])).toEqual({
      head: ["Cavity", length, "To"],
      rows: [["1", "", ""]],
    });
    // one that is there stays where it is, under the heading it has
    expect(made(["Cavity", "To", "Length"], ["1", "C.7", "620"])).toEqual({
      head: ["Cavity", "To", "Length"],
      rows: [["1", "", ""]],
    });
  });

  it("has a name nothing else has", () => {
    const d = doc({ BSPD: [["1"]], bspd_mate: [["1"]] });
    expect(mateName(d, "BSPD")).toBe("BSPD_MATE2");
    expect(mateName(d, "")).toBe("C_MATE");
  });

  it("does not have the name of one that was deleted while wires still go to it", () => {
    const d = doc({ A: [["1", "", "B_MATE", "1"]], B: [["1"]] });
    expect(mateName(d, "B")).toBe("B_MATE2");
  });

  it("goes in front of the connector, facing it", () => {
    const d = doc({ A: [["1"]] });
    const a = findNode(d, "A")!;
    expect(noseOf(d, a)).toEqual({ x: -1, y: 0 });
    a.facing = "down";
    expect(noseOf(d, a)).toMatchObject({ y: 1 });
    expect(facingTowards({ x: 0, y: -1 })).toBe("up");
    expect(facingTowards({ x: 0.9, y: 0.4 })).toBe("right");
  });
});

describe("what a connector can be mated with", () => {
  it("offers the type that goes into it first, and says which are taken", () => {
    const d = doc({ A: [["1"]], X: [["1"]], B: [["1"]], Y: [["1"]] }, { A: "dtm-4s", B: "dtm-4p" });
    mateConnectors(d, "X", "Y");
    expect(mateChoices(d, "A").map((c) => [c.node.name, c.fits, c.taken])).toEqual([
      ["B", true, undefined],
      ["X", false, "Y"],
      ["Y", false, "X"],
    ]);
    findNode(d, "B")!.style = "splice";
    expect(canMate(d, "B")).toBe(false);
  });
});
