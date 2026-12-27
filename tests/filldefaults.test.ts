import { describe, expect, it } from "vitest";
import { renameEntry, unassignEntry } from "@/core/catalog";
import { catalogOf } from "@/core/catalog";
import { findTable, normalizeDoc } from "@/core/doc";
import { changeDefaults, otherSizePins, otherSizeRows, resetNetSize, setNetSize } from "@/core/filldefaults";
import { assignNet } from "@/core/nets";
import { connectNet } from "@/core/netconnect";
import { syncDerived } from "@/core/settle";
import { validateDoc } from "@/core/validate";
import { setWireUnit } from "@/core/wiresize";
import type { HarnessDoc } from "@/core/types";

const HEAD = ["Cavity", "Net", "Colour", "AWG", "Termination", "To", "PIN"];
type Row = [cavity: string, net?: string, size?: string, to?: string, pin?: string, contact?: string];

const drawing = (tables: Record<string, Row[]>, extra: Record<string, unknown> = {}): HarnessDoc =>
  normalizeDoc({
    wireUnit: "awg",
    nets: [
      { name: "24V", color: "red", join: "separate" },
      { name: "GND", color: "black", join: "separate" },
    ],
    nodes: Object.keys(tables).map((name, i) => ({
      id: `n${name}`,
      x: i * 400,
      y: 0,
      kind: "connector",
      name,
      style: "plug",
    })),
    segments: Object.keys(tables)
      .slice(1)
      .map((name, i) => ({ id: `s${i}`, a: `n${Object.keys(tables)[i]}`, b: `n${name}`, len: "1 m" })),
    tables: [
      ...Object.entries(tables).map(([name, rows]) => ({
        id: `t${name}`,
        kind: "table",
        title: name,
        node: `n${name}`,
        head: HEAD,
        rows: rows.map(([c, net = "", size = "", to = "", pin = "", contact = ""]) => [
          c,
          net,
          "",
          size,
          contact,
          to,
          pin,
        ]),
      })),
      {
        id: "terms",
        kind: "terminations",
        title: "Terminations",
        rows: [["Size 20 pin"], ["Size 16 pin"]],
        symbols: { "Size 20 pin": "pin" },
      },
    ],
    ...extra,
  });

const column = (doc: HarnessDoc, name: string, heading: string): string[] =>
  findTable(doc, `t${name}`)!.rows.map((r) => r[HEAD.indexOf(heading)] ?? "");
const edit = (doc: HarnessDoc, change: () => void): void => {
  change();
  syncDerived(doc);
};

describe("the drawing's defaults", () => {
  it("go to every pin in use of every table, wired or not, and to no other", () => {
    const doc = drawing({ C1: [["1", "24V"], ["2", "GND"], ["3"]], C2: [["1", "24V"], ["2"]] });
    edit(doc, () => changeDefaults(doc, { size: "22", termination: "Size 20 pin" }));
    expect(column(doc, "C1", "AWG")).toEqual(["22", "22", ""]);
    expect(column(doc, "C1", "Termination")).toEqual(["Size 20 pin", "Size 20 pin", ""]);
    expect(column(doc, "C2", "AWG")).toEqual(["22", ""]);
    edit(doc, () => void assignNet(doc, "tC2", 1, "GND"));
    expect(column(doc, "C2", "AWG")).toEqual(["22", "22"]);
    const again = structuredClone(doc);
    syncDerived(doc);
    expect(doc).toEqual(again);
  });

  it("change with the default, and leave what was written by hand and what was dashed out", () => {
    const doc = drawing({
      C1: [
        ["1", "24V"],
        ["2", "24V", "18"],
        ["3", "24V", "-"],
      ],
    });
    edit(doc, () => changeDefaults(doc, { size: "22", termination: "Size 20 pin" }));
    findTable(doc, "tC1")!.rows[1]![4] = "Size 16 pin";
    edit(doc, () => changeDefaults(doc, { size: "20", termination: "Size 16 pin" }));
    expect(column(doc, "C1", "AWG")).toEqual(["20", "18", "-"]);
    expect(column(doc, "C1", "Termination")).toEqual(["Size 16 pin", "Size 16 pin", "Size 16 pin"]);
    edit(doc, () => changeDefaults(doc, { size: "" }));
    expect(column(doc, "C1", "AWG")).toEqual(["20", "18", "-"]);
  });

  it("give way to the size at the other end of the wire", () => {
    const doc = drawing(
      { C1: [["1", "", "16", "C2", "1"]], C2: [["1", "", "", "C1", "1"]] },
      { defaults: { size: "22" } },
    );
    expect(column(doc, "C2", "AWG")).toEqual(["16"]);
  });

  it("are there when the file is opened", () => {
    const doc = drawing({ C1: [["1", "24V"]] }, { defaults: { size: "22", termination: "Size 20 pin" } });
    expect(column(doc, "C1", "AWG")).toEqual(["22"]);
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});

describe("the default termination", () => {
  it("does not turn a connector into a pin, nor give a ring a contact", () => {
    const doc = drawing({ C1: [["1", "24V"]], R1: [["1", "GND"]] });
    doc.nodes[1]!.style = "ring";
    edit(doc, () => changeDefaults(doc, { termination: "Size 20 pin" }));
    expect(doc.nodes.map((n) => n.style)).toEqual(["plug", "ring"]);
    expect(column(doc, "R1", "Termination")).toEqual([""]);
  });

  it("follows its entry when that is renamed, and goes when it is deleted", () => {
    const doc = drawing({ C1: [["1", "24V"]] }, { defaults: { termination: "Size 20 pin" } });
    const table = catalogOf(doc, "terminations")!;
    edit(doc, () => {
      renameEntry(doc, table, "Size 20 pin", "0460-202");
      table.rows[0]![0] = "0460-202";
    });
    expect(doc.defaults?.termination).toBe("0460-202");
    expect(column(doc, "C1", "Termination")).toEqual(["0460-202"]);
    edit(doc, () => {
      unassignEntry(doc, "terminations", "0460-202");
      table.rows.shift();
    });
    expect(doc.defaults).toBeUndefined();
    expect(column(doc, "C1", "Termination")).toEqual([""]);
  });
});

describe("the size of a net", () => {
  const sized = (): HarnessDoc => {
    const doc = drawing({
      C1: [
        ["1", "24V"],
        ["2", "GND"],
      ],
      C2: [["1", "24V"], ["2", "GND"], ["3"]],
    });
    edit(doc, () => changeDefaults(doc, { size: "22" }));
    edit(doc, () => setNetSize(doc, "24V", "14 AWG"));
    return doc;
  };

  it("is used instead of the drawing's, and going back to that is one step", () => {
    const doc = sized();
    expect(doc.nets![0]!.size).toBe("14");
    expect(column(doc, "C1", "AWG")).toEqual(["14", "22"]);
    edit(doc, () => changeDefaults(doc, { size: "20" }));
    expect(column(doc, "C1", "AWG")).toEqual(["14", "20"]);
    edit(doc, () => setNetSize(doc, "24V", ""));
    expect(column(doc, "C2", "AWG")).toEqual(["20", "20", ""]);
    expect(doc.nets![0]).not.toHaveProperty("size");
  });

  it("goes with the pin that is put on the net, and with the wires it makes", () => {
    const doc = sized();
    edit(doc, () => void assignNet(doc, "tC2", 2, "24V"));
    expect(column(doc, "C2", "AWG")).toEqual(["14", "22", "14"]);
    edit(doc, () => void assignNet(doc, "tC2", 2, "GND"));
    expect(column(doc, "C2", "AWG")).toEqual(["14", "22", "22"]);
    edit(doc, () => void connectNet(doc, "24V"));
    expect(column(doc, "C1", "AWG")[0]).toBe("14");
  });

  it("marks and reports a pin in another size, and gives it back", () => {
    const doc = sized();
    findTable(doc, "tC2")!.rows[0]![3] = "18";
    syncDerived(doc);
    expect(otherSizePins(doc, doc.nets![0]!)).toEqual(["C2.1"]);
    expect([...otherSizeRows(doc)]).toEqual([["tC2", new Set([0])]]);
    const t = (key: string): string => key;
    expect(validateDoc(doc, t as never).some((i) => i.message === "validate.netSize")).toBe(true);
    edit(doc, () => resetNetSize(doc, "24V"));
    expect(otherSizeRows(doc).size).toBe(0);
    expect(column(doc, "C2", "AWG")[0]).toBe("14");
  });

  it("is converted with the unit of the drawing", () => {
    const doc = sized();
    edit(doc, () => void setWireUnit(doc, "mm2"));
    expect(doc.nets![0]!.size).toBe("2");
    expect(findTable(doc, "tC1")!.rows[0]![3]).toBe("2");
    expect(otherSizeRows(doc).size).toBe(0);
  });
});
