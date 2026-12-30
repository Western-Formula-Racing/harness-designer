import { describe, expect, it } from "vitest";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { findNode } from "@/core/doc";
import { connectNodes, createJunction, deleteEntity, mateConnectors } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import {
  addSocket,
  applyPinList,
  checkModules,
  fillFromModule,
  moduleShape,
  moveModule,
  newModule,
  plugIn,
  socketNear,
  turnModule,
  unplug,
  wrongPins,
} from "@/core/modules";
import { deleteNet, renameNet } from "@/core/nets";
import { Store } from "@/core/store";
import type { HarnessDoc, Module } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { at, star } from "./nethelpers";

const NETS = [
  { name: "24V", color: "red" },
  { name: "GND", color: "black" },
  { name: "SIG", color: "purple" },
];

/** A two-pin connector A wired to B, and a module with one socket for each of the given pin nets. */
function plant(needs: string[] = ["24V", "GND"], type = ""): { doc: HarnessDoc; module: Module } {
  const doc = star(
    {
      A: [
        { cav: "1", net: "24V", to: "B", pin: "1" },
        { cav: "2", net: "GND", to: "B", pin: "2" },
      ],
      B: [
        { cav: "1", net: "24V", to: "A", pin: "1" },
        { cav: "2", net: "GND", to: "A", pin: "2" },
      ],
    },
    { nets: NETS },
  );
  const module = newModule("ECU");
  module.x = 1000;
  module.y = 200;
  const socket = addSocket(module, type, needs.length);
  needs.forEach((net, i) => (socket.pins[i]!.net = net));
  doc.modules = [module];
  return { doc, module };
}

const plug = (doc: HarnessDoc, module: Module, node = "nA"): boolean =>
  plugIn(doc, node, module.id, module.sockets[0]!.id);

const verdicts = (doc: HarnessDoc): string[] => checkModules(doc)[0]!.pins.map((p) => p.verdict);

describe("plugging in", () => {
  it("puts the connector in its socket, facing up, and moves it with the module", () => {
    const { doc, module } = plant();
    expect(plug(doc, module)).toBe(true);
    const node = findNode(doc, "nA")!;
    const { spot } = moduleShape(doc, module).sockets[0]!;
    expect(node).toMatchObject({ ...spot, facing: "up" });
    moveModule(doc, module.id, { x: 1100, y: 250 });
    expect([node.x - spot.x, node.y - spot.y]).toEqual([100, 50]);
  });

  it("finds the socket a connector is held over, and none further off", () => {
    const { doc, module } = plant();
    const { spot } = moduleShape(doc, module).sockets[0]!;
    expect(socketNear(doc, "nA", { x: spot.x + 5, y: spot.y + 20 })?.fit).toBe("yes");
    expect(socketNear(doc, "nA", { x: spot.x, y: spot.y + 200 })).toBeUndefined();
  });

  it("refuses a connector of another type, a taken socket and a splice", () => {
    const { doc, module } = plant(["24V", "GND"], "dtm-2s");
    doc.tables[0]!.connector = { type: "dtm-3s" };
    expect(plug(doc, module)).toBe(false);
    doc.tables[0]!.connector = { type: "dtm-2s" };
    expect(plug(doc, module)).toBe(true);
    expect(plug(doc, module, "nB")).toBe(false);
    findNode(doc, "nB")!.style = "splice";
    const other = addSocket(module, "", 2);
    expect(plugIn(doc, "nB", module.id, other.id)).toBe(false);
  });

  it("takes a mated connector out of its pair, and a connector mated later out of the module", () => {
    const { doc, module } = plant();
    mateConnectors(doc, "nA", "nB");
    expect(plug(doc, module)).toBe(true);
    expect(findNode(doc, "nB")!.mate).toBeUndefined();
    const store = new Store();
    store.load(doc);
    store.edit((d) => void mateConnectors(d, "nA", "nB"));
    expect(store.doc.modules![0]!.sockets[0]!.node).toBeUndefined();
  });

  it("lets go of a connector that is deleted, or that a branch now runs through", () => {
    for (const change of [
      (d: HarnessDoc) => deleteEntity(d, "node", "nA"),
      (d: HarnessDoc) => void connectNodes(d, "nA", createJunction(d, 0, 900).id),
    ]) {
      const { doc, module } = plant();
      plug(doc, module);
      const store = new Store();
      store.load(doc);
      store.edit(change);
      expect(store.doc.modules![0]!.sockets[0]!.node).toBeUndefined();
    }
  });

  it("frees its connectors when the module is deleted", () => {
    const { doc, module } = plant();
    plug(doc, module);
    deleteEntity(doc, "module", module.id);
    expect(doc.modules).toBeUndefined();
    expect(findNode(doc, "nA")!.facing).toBeUndefined();
  });

  it("stays where it is however often the document is settled, to scale too", () => {
    const { doc, module } = plant();
    plug(doc, module);
    doc.scale = { on: true, mmPerSquare: 50 };
    const once = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    const { spot } = moduleShape(once, once.modules![0]!).sockets[0]!;
    expect(findNode(once, "nA")).toMatchObject(spot);
    expect(normalizeDoc(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });
});

describe("turning a module", () => {
  it("takes what is plugged in round with it, facing the module, and is back after four turns", () => {
    const { doc, module } = plant();
    addSocket(module, "", 34);
    plug(doc, module);
    const before = JSON.stringify(doc);
    for (const [side, facing] of [
      ["left", "right"],
      ["up", "down"],
      ["right", "left"],
      [undefined, "up"],
    ]) {
      turnModule(doc, module.id);
      expect(module.side).toBe(side);
      const { body, box, sockets } = moduleShape(doc, module);
      const { spot, rect } = sockets[0]!;
      expect(findNode(doc, "nA")).toMatchObject({ ...spot, facing });
      expect([spot.x % 10, spot.y % 10, module.x % 10, module.y % 10].map(Math.abs)).toEqual([0, 0, 0, 0]);
      const inside = (x: number, y: number, r: typeof box): boolean =>
        x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
      expect(inside(spot.x, spot.y, box)).toBe(true);
      expect(inside(spot.x, spot.y, body)).toBe(false);
      expect(inside(rect.x + rect.w / 2, rect.y + rect.h / 2, box)).toBe(true);
      expect(socketNear(doc, "nA", spot)?.socket).toBe(module.sockets[0]);
      expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).modules![0]!.side).toBe(side);
    }
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("lets a connector out on the side it went in", () => {
    const { doc, module } = plant();
    plug(doc, module);
    turnModule(doc, module.id);
    const { x, y } = findNode(doc, "nA")!;
    unplug(doc, "nA", true);
    expect(findNode(doc, "nA")).toMatchObject({ x: x - 60, y });
  });
});

describe("the check", () => {
  it("passes a connector wired as the module needs, whatever case the net is written in", () => {
    const { doc, module } = plant(["24v", "GND"]);
    plug(doc, module);
    expect(verdicts(doc)).toEqual(["match", "match"]);
    expect(validateDoc(doc, (k) => k).filter((i) => i.rule === "modules")).toEqual([]);
  });

  it("tells a wrong net, a pin with no wire, and one the module says nothing about", () => {
    const { doc, module } = plant(["SIG", "", "24V", ""]);
    plug(doc, module);
    expect(verdicts(doc)).toEqual(["different", "unset", "missing", "unused"]);
    expect(wrongPins(checkModules(doc)[0]!).map((p) => p.pin)).toEqual(["1", "3"]);
    const found = validateDoc(doc, (k, p) => `${k} ${JSON.stringify(p)}`).filter((i) => i.rule === "modules");
    expect(found.map((i) => i.severity)).toEqual(["error", "warning"]);
    expect(found[0]!.message).toContain('"need":"SIG","has":"24V"');
  });

  it("counts a pin that has its net and no wire as not wired", () => {
    const { doc, module } = plant();
    const row = doc.tables[0]!.rows[0]!;
    row[5] = "";
    row[6] = "";
    plug(doc, module);
    expect(verdicts(doc)[0]).toBe("missing");
  });

  it("says nothing of a connector that is not plugged in", () => {
    const { doc, module } = plant(["SIG", "SIG"]);
    plug(doc, module);
    unplug(doc, "nA");
    expect(checkModules(doc)).toEqual([]);
  });

  it("follows a net that is renamed, and lets go of one that is deleted", () => {
    const { doc, module } = plant();
    plug(doc, module);
    renameNet(doc, "24V", "BATT");
    expect(verdicts(doc)).toEqual(["match", "match"]);
    deleteNet(doc, "GND");
    expect(module.sockets[0]!.pins.map((p) => p.net)).toEqual(["BATT", ""]);
  });
});

describe("filling in", () => {
  it("gives the module's nets only to pins that have none", () => {
    const { doc, module } = plant(["SIG", "GND"]);
    for (const table of doc.tables) table.rows[1]![1] = "";
    plug(doc, module);
    expect(fillFromModule(doc, module.id, module.sockets[0]!.id, "Net")).toBe(1);
    expect([at(doc, "A", 0, "Net"), at(doc, "A", 1, "Net"), at(doc, "B", 1, "Net")]).toEqual([
      "24V",
      "GND",
      "GND",
    ]);
  });

  it("reads a pasted list, and never makes up a net", () => {
    const { doc, module } = plant(["", "", ""]);
    const socket = module.sockets[0]!;
    const result = applyPinList(doc, socket, "Pin\tBoard\tNet\n1\tVBAT\t24v\n2;CAN_TX\n3,sig\r\n9,GND\n");
    expect(result).toEqual({ set: 3, unknown: ["9"] });
    expect(socket.pins).toEqual([
      { pin: "1", net: "24V", board: "VBAT" },
      { pin: "2", net: "", board: "CAN_TX" },
      { pin: "3", net: "SIG" },
    ]);
  });
});

describe("the file", () => {
  it("keeps a module as it is", () => {
    const { doc, module } = plant();
    plug(doc, module);
    const saved = JSON.parse(JSON.stringify(normalizeDoc(doc))) as HarnessDoc;
    expect(normalizeDoc(saved).modules).toEqual(saved.modules);
    expect(saved.modules![0]!.sockets[0]!.node).toBe("nA");
  });

  it("has none in a drawing without them, and throws nothing at one that is broken", () => {
    expect("modules" in normalizeDoc({})).toBe(false);
    const broken = [
      null,
      3,
      { id: "m", sockets: [null, { pins: [{ pin: 4 }, { pin: "4" }, {}], node: "gone" }] },
    ];
    const [module] = normalizeDoc({ modules: broken }).modules!;
    expect(module!.sockets).toHaveLength(1);
    expect(module!.sockets[0]).toMatchObject({ pins: [{ pin: "4", net: "" }] });
    expect(module!.sockets[0]!.node).toBeUndefined();
  });

  it("copies with what is plugged in when that is copied too, and empty otherwise", () => {
    const { doc, module } = plant();
    plug(doc, module);
    const alone = pasteClipping(
      doc,
      copySelection(doc, [{ type: "module", id: module.id }]),
      { x: 0, y: 0 },
      true,
    );
    const both = pasteClipping(
      doc,
      copySelection(doc, [
        { type: "module", id: module.id },
        { type: "node", id: "nA" },
      ]),
      { x: 0, y: 500 },
      true,
    );
    const made = (id: string): Module => doc.modules!.find((m) => m.id === id)!;
    expect(made(alone[0]!.id).sockets[0]!.node).toBeUndefined();
    expect(made(both.find((s) => s.type === "module")!.id).sockets[0]!.node).toBe(
      both.find((s) => s.type === "node")!.id,
    );
  });

  it("is one undo step to delete, connectors and all", () => {
    const { doc, module } = plant();
    plug(doc, module);
    const store = new Store();
    store.load(doc);
    const before = JSON.stringify(store.doc);
    store.edit((d) => deleteEntity(d, "module", module.id));
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });
});
