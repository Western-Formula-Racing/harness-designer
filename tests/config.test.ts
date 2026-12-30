import { describe, expect, it } from "vitest";
import { applyConfig, isConfig, makeConfig, planConfig, readConfig, sameModule } from "@/core/config";
import type { ConfigParts } from "@/core/config";
import { emptyDoc } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { addSocket, copyModule, newModule, plugIn } from "@/core/modules";
import { findNet } from "@/core/nets";
import type { HarnessDoc } from "@/core/types";
import { at, star } from "./nethelpers";

const ALL: ConfigParts = { nets: true, wires: true, cables: true, modules: [] };

/** A wired drawing with everything a setup is made of, and things about its own wiring too. */
function project(): HarnessDoc {
  const doc = star(
    {
      A: [{ cav: "1", net: "24V", to: "B", pin: "1" }],
      B: [{ cav: "1", net: "24V", to: "A", pin: "1" }],
    },
    {
      nets: [
        { name: "24V", color: "red", type: "PWR_24V", size: "18", join: "separate", from: "A.1" },
        { name: "AIN", color: "purple", type: "5V_SIGNAL", join: "daisy", order: ["A", "B"] },
      ],
    },
  );
  doc.wireUnit = "awg";
  doc.defaults = { color: "black", size: "22" };
  doc.cables = [
    { name: "CAN", twisted: true, shielded: true, cores: 2, grounds: [{ end: "A", to: "chassis" }] },
  ];
  doc.meta.company = "WFR";
  doc.meta.title = "Front harness";
  const module = newModule("ECU");
  module.x = 500;
  addSocket(module, "", 2);
  doc.modules = [module];
  plugIn(doc, "nA", module.id, module.sockets[0]!.id);
  return doc;
}

const config = () => {
  const doc = project();
  return makeConfig(doc, "WFR27_HARNESS_CONFIG", { ...ALL, modules: doc.modules! });
};

describe("the setup of a project", () => {
  it("has the lists of the drawing and nothing of its wiring", () => {
    const made = config();
    expect(made).toMatchObject({
      kind: "harness-config",
      name: "WFR27_HARNESS_CONFIG",
      company: "WFR",
      wireUnit: "awg",
      defaults: { color: "black", size: "22" },
      nets: [
        { name: "24V", color: "red", join: "splice", size: "18", type: "PWR_24V" },
        { name: "AIN", color: "purple", join: "splice", type: "5V_SIGNAL" },
      ],
      cables: [{ name: "CAN", twisted: true, shielded: true, cores: 2 }],
    });
    const text = JSON.stringify(made);
    for (const word of ["nodes", "tables", "segments", "from", "order", "grounds", '"node"', "Front harness"])
      expect(text).not.toContain(word);
    expect(made.modules![0]).toMatchObject({ name: "ECU", x: 0, y: 0 });
  });

  it("leaves out what was not picked", () => {
    const made = makeConfig(project(), "X", { nets: false, wires: false, cables: false, modules: [] });
    expect(made).toEqual({ kind: "harness-config", version: 1, name: "X" });
  });

  it("reads back as it was written, and straight out of a harness", () => {
    const made = config();
    expect(readConfig(JSON.parse(JSON.stringify(made)))).toEqual(made);
    const fromHarness = readConfig(JSON.parse(JSON.stringify(project())))!;
    expect(fromHarness.nets).toEqual(made.nets);
    expect(fromHarness.modules).toHaveLength(1);
    for (const other of [null, [], "x", {}, { nodes: 1 }]) expect(readConfig(other)).toBeNull();
    expect([isConfig(made), isConfig(project())]).toEqual([true, false]);
  });
});

describe("reading a setup in", () => {
  it("gives a new drawing all of it", () => {
    const doc = emptyDoc();
    expect(planConfig(doc, config(), [])).toEqual({ nets: 2, cables: 1, modules: 1, conflicts: [] });
    applyConfig(doc, config(), false);
    expect(doc.nets).toEqual(config().nets);
    expect(doc.cables).toEqual(config().cables);
    expect(doc).toMatchObject({ wireUnit: "awg", defaults: { size: "22" }, meta: { company: "WFR" } });
    expect(doc.nodes).toEqual([]);
    expect(doc.modules).toBeUndefined();
    const again = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(planConfig(again, config(), config().modules!)).toEqual({
      nets: 0,
      cables: 0,
      modules: 0,
      conflicts: [],
    });
  });

  const other = (): HarnessDoc => {
    const doc = star(
      {
        A: [{ cav: "1", net: "24V", color: "orange", to: "B", pin: "1" }],
        B: [{ cav: "1", net: "24V", color: "orange", to: "A", pin: "1" }],
      },
      { nets: [{ name: "24v", color: "orange", join: "daisy" }, { name: "MINE" }] },
    );
    doc.wireUnit = "awg";
    return doc;
  };

  it("lists what differs, and fills in only what is missing when the drawing wins", () => {
    const doc = other();
    const { conflicts } = planConfig(doc, config(), []);
    expect(conflicts).toEqual([{ name: "24v", what: "color", mine: "orange", theirs: "red" }]);
    applyConfig(doc, config(), false);
    expect(findNet(doc, "24V")).toMatchObject({
      color: "orange",
      join: "daisy",
      size: "18",
      type: "PWR_24V",
    });
    expect(doc.nets!.map((n) => n.name)).toEqual(["24v", "MINE", "AIN"]);
  });

  it("recolours the wires of a net when the setup wins, and still takes nothing away", () => {
    const doc = other();
    applyConfig(doc, config(), true);
    expect(findNet(doc, "24V")).toMatchObject({ color: "red", join: "daisy" });
    expect(at(doc, "A", 0, "Colour")).toBe("red");
    expect(findNet(doc, "MINE")).toBeDefined();
  });

  it("carries its sizes over to the unit of a drawing that keeps its own", () => {
    const doc = other();
    doc.wireUnit = "mm2";
    expect(planConfig(doc, config(), []).conflicts.map((c) => c.what)).toContain("unit");
    applyConfig(doc, config(), false);
    expect(doc.wireUnit).toBe("mm2");
    expect(doc.defaults!.size).toBe("0.35");
    expect(findNet(doc, "24V")!.size).not.toBe("18");
  });

  it("tells a module that has changed from one that only has other ids", () => {
    const module = config().modules![0]!;
    const copy = copyModule(module);
    expect(sameModule(module, copy)).toBe(true);
    expect(planConfig(emptyDoc(), config(), [copy]).conflicts).toEqual([]);
    copy.sockets[0]!.pins[0]!.net = "24V";
    expect(planConfig(emptyDoc(), config(), [copy]).conflicts).toMatchObject([
      { name: "ECU", what: "module" },
    ]);
  });
});
