import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { routedWireList } from "@/core/factories";
import { findTable } from "@/core/doc";
import { secondWireRow } from "@/core/doublecrimp";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { wireListCsv } from "@/core/wirelist";
import { t } from "@/i18n";
import type { MenuItem } from "@/ui/menu";
import { contextMenuItems } from "@/ui/menus/dispatch";
import { tableItems, tableViewItems } from "@/ui/menus/table";
import { at, goes, star, type PinRow } from "./nethelpers";

const opened = vi.hoisted(() => ({ items: null as MenuItem[] | null }));
vi.mock("@/ui/menu", async (original) => ({
  ...(await original<object>()),
  openMenu: (_x: number, _y: number, items: MenuItem[]) => {
    opened.items = items;
  },
}));

type Action = Extract<MenuItem, { run: () => void }>;
const LABEL = t("menu.doubleCrimp");

let store: Store;
let app: AppContext;
let choose: ReturnType<typeof vi.fn>;
let before: string;
let position: number;

function open(doc: HarnessDoc): void {
  store = new Store();
  store.doc = doc;
  // what an edit works out by itself is settled first, so that undo is compared with it
  store.edit(() => undefined);
  choose = vi.fn(() => Promise.resolve(null));
  app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    refreshProps: vi.fn(),
    dialogs: { choose },
    renderer: { entityBBox: () => null, worldToScreen: (p: object) => p },
    toast: { show: vi.fn(), error: vi.fn() },
  } as unknown as AppContext;
  before = JSON.stringify(store.doc);
  position = store.historyPosition;
}

/** ECU pin 12 goes to SA pin 1; SB has a free pin, and one wired to SC. */
const harness = (ecu: PinRow[] = [], sb: PinRow = { cav: "1" }): HarnessDoc =>
  star({
    ECU: [{ cav: "12", net: "5V", color: "Red", to: "SA", pin: "1" }, ...ecu, { cav: "13" }],
    SA: [{ cav: "1", net: "5V", color: "Red", to: "ECU", pin: "12" }],
    SB: [sb, { cav: "2", to: "SC", pin: "1" }],
    SC: [{ cav: "1", to: "SB", pin: "2" }],
  });

const labelled = (items: MenuItem[] | null, find: string): Action => {
  const item = items?.find((i) => "label" in i && (i.find === find || i.label === find));
  if (!item || !("run" in item)) throw new Error(`no menu item "${find}"`);
  return item;
};
const offered = (table: string, row: number): boolean =>
  tableViewItems(app, table, { row, col: 0 }).some((i) => "label" in i && i.label === LABEL);
const start = (table = "tECU", row = 0): void =>
  labelled(tableViewItems(app, table, { row, col: 0 }), LABEL).run();
const settled = (): Promise<void> => new Promise((done) => setTimeout(done));
async function pick(connector: string, pin?: string): Promise<void> {
  labelled(opened.items, connector).run();
  if (pin) labelled(opened.items, pin).run();
  await settled();
}
const untouched = (): void => {
  expect(JSON.stringify(store.doc)).toBe(before);
  expect(store.historyPosition).toBe(position);
};

beforeEach(() => {
  opened.items = null;
  open(harness());
});

describe("adding a double crimp", () => {
  it("is offered after Clear row, on the sheet and in the table view", () => {
    const target = { type: "table", id: "tECU" } as const;
    for (const items of [
      tableItems(app, "tECU", 0, 0),
      tableViewItems(app, "tECU", { row: 0, col: 0 }),
      contextMenuItems(app, target, { x: 0, y: 0 }, { row: 0 }),
    ]) {
      const labels = items.map((i) => ("label" in i ? i.label : ""));
      expect(labels.indexOf(LABEL)).toBe(labels.indexOf(t("menu.clearPin")) + 1);
    }
  });

  it("makes a row under the first wire, writes both ends, and is one step to undo", async () => {
    const first = [...findTable(store.doc, "tECU")!.rows[0]!];
    start();
    untouched();
    await pick("SB", "1");
    expect(goes(store.doc, "ECU")).toEqual(["SA.1", "SB.1", ""]);
    expect(findTable(store.doc, "tECU")!.rows[0]).toEqual(first);
    expect([at(store.doc, "ECU", 1, "Cavity"), at(store.doc, "ECU", 1, "Net")]).toEqual(["12", "5V"]);
    expect(goes(store.doc, "SA")).toEqual(["ECU.12"]);
    expect(goes(store.doc, "SB")).toEqual(["ECU.12", "SC.1"]);
    expect(store.historyPosition).toBe(position + 1);
    const after = JSON.stringify(store.doc);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
  });

  it("works on a connector whose type fixes its pins, and can be taken out again", async () => {
    const doc = harness();
    const pins = Array.from({ length: 12 }, (_, i) => String(i + 1));
    const ecu = findTable(doc, "tECU")!;
    const wired = ecu.rows[0]!;
    ecu.rows = pins.map((pin) => (pin === "12" ? wired : wired.map((_, col) => (col ? "" : pin))));
    ecu.connector = { type: "dtm-12s-a" };
    open(doc);
    const cavities = (): string[] => findTable(store.doc, "tECU")!.rows.map((row) => row[0]!);

    start("tECU", 11);
    await pick("SB", "1");
    expect(cavities()).toEqual([...pins, "12"]);
    expect(goes(store.doc, "ECU").slice(11)).toEqual(["SA.1", "SB.1"]);

    labelled(tableViewItems(app, "tECU", { row: 12, col: 0 }), t("menu.removeWireTo", { to: "SB.1" })).run();
    expect(cavities()).toEqual(pins);
    expect(goes(store.doc, "ECU")[11]).toBe("SA.1");
    expect(goes(store.doc, "SA")).toEqual(["ECU.12"]);
    expect(goes(store.doc, "SB")).not.toContain("ECU.12");
  });

  it("gives two wires in the wire list and its CSV", async () => {
    start();
    await pick("SB", "1");
    const { wires, headings, cables } = routedWireList(t, store.doc);
    const ends = wires.map((w) => [w.from, w.to].sort().join(" "));
    expect(ends.filter((e) => e.includes("ECU.12")).sort()).toEqual(["ECU.12 SA.1", "ECU.12 SB.1"]);
    const csv = wireListCsv(wires, headings, cables).split("\n");
    expect(csv.filter((line) => line.includes("ECU.12"))).toHaveLength(2);
  });

  it("does not take the first wire's own details", async () => {
    const doc = harness();
    const row = findTable(doc, "tECU")!.rows[0]!;
    row[3] = "1.5";
    row[4] = "GXL";
    open(doc);
    start();
    await pick("SB", "1");
    expect(at(store.doc, "ECU", 1, "Section") + at(store.doc, "ECU", 1, "Wire type")).toBe("");
    expect(at(store.doc, "ECU", 0, "Section") + at(store.doc, "ECU", 0, "Wire type")).toBe("1.5GXL");
  });

  it("uses an empty row of the pin, with what is written in it", async () => {
    open(harness([{ cav: "12", color: "Blue" }]));
    start("tECU", 1);
    await pick("SB", "1");
    expect(goes(store.doc, "ECU")).toEqual(["SA.1", "SB.1", ""]);
    expect([at(store.doc, "ECU", 1, "Colour"), at(store.doc, "ECU", 1, "Net")]).toEqual(["Blue", "5V"]);
  });

  it("leaves a dash in the row it is in", async () => {
    open(harness([{ cav: "12", to: "-" }]));
    start("tECU", 1);
    await pick("SB", "1");
    expect(goes(store.doc, "ECU")).toEqual(["SA.1", "SB.1", "-", ""]);
  });

  it.each(["S2 → W1", "see note"])("counts %j as a wire, though it names no pin", (to) => {
    open(harness([{ cav: "12", to }]));
    expect([offered("tECU", 0), offered("tECU", 1)]).toEqual([false, false]);
    expect(secondWireRow(store.doc, "tECU", 0)).toBeNull();
    untouched();
    // on its own it is not a wire a second one can be put beside
    findTable(store.doc, "tECU")!.rows.shift();
    expect(offered("tECU", 0)).toBe(false);
  });

  it("is only for a pin with one wire", async () => {
    expect(offered("tECU", 1)).toBe(false);
    start();
    await pick("SB", "1");
    expect([offered("tECU", 0), offered("tECU", 1)]).toEqual([false, false]);
    // one of the two written at its other end alone is still a wire in the pin
    const doc = harness();
    findTable(doc, "tSB")!.rows[0]!.splice(5, 2, "ECU", "12");
    open(doc);
    expect(offered("tECU", 0)).toBe(false);
  });

  it("writes nothing when the pin got its second wire while the list was open", async () => {
    start();
    labelled(opened.items, "SB").run();
    const list = opened.items;
    start();
    await pick("SB", "1");
    const after = JSON.stringify(store.doc);
    labelled(list, "1").run();
    await settled();
    expect(JSON.stringify(store.doc)).toBe(after);
    expect(app.toast.error).toHaveBeenCalled();
  });
});

describe("the list a second wire is picked from", () => {
  it("has no wire yet: nothing is current, and there is no cell to type in or to empty", () => {
    start();
    const labels = opened.items!.flatMap((i) => ("label" in i ? [i.label] : []));
    expect(labels.some((l) => l.startsWith("●"))).toBe(false);
    expect(labels).not.toContain(t("wireTo.type"));
    expect(labels).not.toContain(t("wireTo.clear"));
    labelled(opened.items, "SA").run();
    expect(labelled(opened.items, "1")).toMatchObject({ disabled: true, shortcut: "5V → ECU.12" });
    labelled(opened.items, t("wireTo.back")).run();
    labelled(opened.items, "SB").run();
    expect(labelled(opened.items, "1").disabled).toBe(false);
    expect(labelled(opened.items, "2")).toMatchObject({ disabled: true, shortcut: "→ SC.1" });
    untouched();
  });

  it("refuses a pin that is taken, and does not crimp a second wire there", async () => {
    start();
    await pick("SB", "2");
    expect(app.toast.error).toHaveBeenCalledWith(t("toast.rewire.occupied", { to: "SB.2", other: "SC.1" }));
    untouched();
  });

  it("refuses the wire the pin has already, when the far pin has room for another", async () => {
    const doc = harness();
    findTable(doc, "tSA")!.rows.push(["1", "", "", "", "", "", ""]);
    open(doc);
    start();
    labelled(opened.items, "SA").run();
    expect(labelled(opened.items, "1").disabled).toBe(true);
    labelled(opened.items, "1").run();
    await settled();
    untouched();
  });

  it("asks when the details differ, and writes nothing if that is cancelled", async () => {
    open(harness([{ cav: "12", color: "Blue" }], { cav: "1", color: "Green" }));
    start();
    await pick("SB", "1");
    expect(choose).toHaveBeenCalledOnce();
    untouched();
    choose.mockResolvedValue("start");
    start();
    await pick("SB", "1");
    expect(at(store.doc, "SB", 0, "Colour")).toBe("Blue");
    expect(at(store.doc, "ECU", 0, "Colour")).toBe("Red");
    expect(store.historyPosition).toBe(position + 1);
  });
});

describe("a double crimp and places without a pin-out", () => {
  it.each(["splice", "ring"] as const)("goes to a %s by its name, once", async (style) => {
    const doc = harness();
    doc.nodes.push({ id: "x", x: 9, y: 9, kind: "connector", name: "X1", style, refs: "" });
    open(doc);
    start();
    await pick("X1");
    expect(goes(store.doc, "ECU")).toEqual(["SA.1", "X1", ""]);

    const wired = harness();
    wired.nodes.push({ id: "x", x: 9, y: 9, kind: "connector", name: "X1", style, refs: "" });
    findTable(wired, "tSB")!.rows[0]![5] = "X1";
    open(wired);
    start("tSB", 0);
    expect(labelled(opened.items, "X1")).toMatchObject({ disabled: true, shortcut: "→ SB.1" });
    await pick("X1");
    untouched();
    await pick("ECU", "13");
    expect(goes(store.doc, "SB")).toEqual(["X1", "ECU.13", "SC.1"]);
  });

  it("writes only its own table when that is not tracked, and not one that is not tracked", async () => {
    for (const [loose, far] of [
      ["tECU", ""],
      ["tSB", ""],
    ] as const) {
      const doc = harness();
      findTable(doc, loose)!.autoLink = false;
      open(doc);
      start();
      await pick("SB", "1");
      expect(goes(store.doc, "ECU")).toEqual(["SA.1", "SB.1", ""]);
      expect(goes(store.doc, "SB")[0]).toBe(far);
    }
  });
});
