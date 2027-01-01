import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { cell, destLabel, tableColumns } from "@/core/cavity";
import { isLineSplice } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import type { Store } from "@/core/store";
import type { HarnessDoc, HNode } from "@/core/types";
import { t } from "@/i18n";
import { isDialogOpen } from "@/ui/dialogs";
import { openMenu, type MenuItem } from "@/ui/menu";
import { segmentItems } from "@/ui/menus/branch";
import { connectSpliceFlow } from "@/ui/cansplice";
import { deleteConnectorFlow, nodeItems } from "@/ui/menus/connector";
import { tableItems, tableViewItems } from "@/ui/menus/table";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, openApp, pick, press } from "./liveapp";
import { LiveElement, openPage, page } from "./livedom";
import { table, type PinRow } from "./nethelpers";

/** The menus of a branch and of a splice, and the small windows they open. */

let store: Store;
let app: AppContext;
let shared: FakeShared;
let said: () => string[];
let wrong: () => string[];

function open(doc: HarnessDoc, isShared = false): void {
  const opened = isShared ? openApp(doc, true) : openApp(doc);
  ({ store, app } = opened);
  if ("shared" in opened) shared = opened.shared as FakeShared;
  said = () => opened.show.mock.calls.map(([message]) => message);
  wrong = () => opened.error.mock.calls.map(([message]) => message);
}

beforeEach(() => {
  openPage();
  vi.stubGlobal(
    "Option",
    class extends LiveElement {
      constructor(text = "", value = "") {
        super("option");
        this.textContent = text;
        this.value = value;
      }
    },
  );
});
afterEach(() => {
  if (isDialogOpen()) press(t("dialog.cancel"));
  closeApp();
  vi.unstubAllGlobals();
});

const WIRES: [PinRow[], PinRow[]] = [
  [{ cav: "1", net: "5V", color: "red/white", to: "DASH", pin: "1" }],
  [{ cav: "1", net: "5V", color: "red/white", to: "ECU", pin: "1" }],
];
const CAN = (net = "CAN", first = 2): [PinRow[], PinRow[]] => {
  const rows = (to: string): PinRow[] => [
    { cav: `${first}`, net: `${net}_H`, color: "white", to, pin: `${first}` },
    { cav: `${first + 1}`, net: `${net}_L`, color: "blue", to, pin: `${first + 1}` },
  ];
  return [rows("DASH"), rows("ECU")];
};
const MORE: [PinRow[], PinRow[]] = [
  [
    { cav: "7", net: "5V", color: "green", to: "DASH", pin: "7" },
    { cav: "8", net: "GND", color: "black", to: "DASH", pin: "8" },
  ],
  [
    { cav: "7", net: "5V", color: "green", to: "ECU", pin: "7" },
    { cav: "8", net: "GND", color: "black", to: "ECU", pin: "8" },
  ],
];

/** ECU, a junction and DASH in a row, with branches `a` and `b`, and a FAN that hangs loose. */
function bundle(wires: [PinRow[], PinRow[]][], [a, b] = ["1000 mm", "500 mm"]): HarnessDoc {
  const node = (id: string, x: number, y = 0) => ({ id: `n${id}`, x, y, kind: "connector", name: id });
  const withLength = (made: Record<string, unknown>) => ({
    ...made,
    head: [...(made.head as string[]), "Length"],
    rows: (made.rows as string[][]).map((row) => [...row, ""]),
  });
  return normalizeDoc({
    nodes: [
      node("ECU", 0),
      { id: "J", x: 1000, y: 0, kind: "junction" },
      node("DASH", 1500),
      node("FAN", 400, 400),
    ],
    segments: [
      { id: "a", a: "nECU", b: "J", len: a },
      { id: "b", a: "J", b: "nDASH", len: b },
    ],
    tables: [
      table(
        "ECU",
        wires.flatMap(([rows]) => rows),
      ),
      table(
        "DASH",
        wires.flatMap(([, rows]) => rows),
      ),
      table("FAN", [
        { cav: "1", net: "GND" },
        { cav: "2", net: "5V" },
        { cav: "3", net: "CAN_H" },
        { cav: "4", net: "CAN_L" },
      ]),
    ].map(withLength),
    nets: ["5V", "GND", "CAN_H", "CAN_L", "CAN2_H", "CAN2_L"].map((name) => ({ name, join: "splice" })),
  });
}

const labels = (items: MenuItem[]): string[] =>
  items.flatMap((item) => ("label" in item ? [item.label] : []));
const settle = (): Promise<void> => new Promise((next) => setTimeout(next, 0));
/** Opens the menu of a branch where it was clicked, and picks an entry. */
function choose(label: string, segment = "a", x = 390): void {
  openMenu(0, 0, segmentItems(app, segment, { x, y: 0 }));
  pick(label);
}
const ADD = t("menu.wireSplice");
const ADD_CAN = t("menu.canSplice");
const title = (): string => all(".dialog__title")[0]?.textContent ?? "";
const problem = (): string => all(".splice__problem")[0]?.textContent ?? "";
const buttons = (): string[] => all("button").map((el) => el.attrs["aria-label"] ?? el.textContent);
const listed = (): LiveElement[] => all(".picker__item");
const shown = (): string[] =>
  listed().map((el) =>
    el.children
      .map((c) => c.textContent)
      .filter(Boolean)
      .join(" | "),
  );
const distance = (): LiveElement => all("#splice-distance")[0]!;
const whole = (): LiveElement | undefined => all("#splice-whole")[0];
/** The fields of a row: connector, stub and pins. */
const fields = (row = 0): LiveElement[] =>
  (all("tbody")[0]!.children[row] as LiveElement).querySelectorAll("input");
const values = (row = 0): string[] => fields(row).map((el) => el.value);
function fill(row: number, ...texts: (string | undefined)[]): void {
  texts.forEach((text, i) => text !== undefined && fields(row)[i]!.enter(text));
}
async function save(): Promise<void> {
  press(t("splice.save"));
  await settle();
}
const splices = (doc = store.doc): HNode[] => doc.nodes.filter((n) => isLineSplice(n));
const tableOf = (name: string) => store.doc.tables.find((x) => x.title === name)!;
/** Where the wire of each row goes, such as `1 > DASH.1`. */
const wiresOf = (name: string): string[] => {
  const cols = tableColumns(tableOf(name));
  return tableOf(name).rows.map((row) => `${cell(row, cols.cavity)} > ${destLabel(row, cols)}`);
};
const lengthsOf = (name: string): string[] =>
  tableOf(name).rows.map((row) => cell(row, tableColumns(tableOf(name)).length));
const lens = (): string[] => store.doc.segments.map((s) => s.len);

describe("the menu of a branch", () => {
  it("offers a splice for what runs through it, and nothing for what does not", () => {
    const offered = (...wires: [PinRow[], PinRow[]][]): string[] => {
      open(bundle(wires));
      return labels(segmentItems(app, "a", { x: 390, y: 0 })).filter((label) => /splice/i.test(label));
    };
    expect(offered(WIRES)).toEqual([ADD]);
    expect(offered(CAN())).toEqual([ADD_CAN]);
    expect(offered(WIRES, CAN())).toEqual([ADD_CAN, ADD]);
    expect(offered()).toEqual([]);
  });
});

describe("the list of nets", () => {
  it("has an entry for each wire, with its colours and its ends, and none for the wires of a bus", () => {
    open(bundle([WIRES, CAN(), MORE]));
    choose(ADD);
    expect(title()).toBe(t("splice.whichWire"));
    expect(shown()).toEqual(["5V | ECU.1 – DASH.1", "5V | ECU.7 – DASH.7", "GND | ECU.8 – DASH.8"]);
    const [twoColours, green] = all(".swatch").map((el) => String(el.style.background));
    expect(twoColours).toContain("linear-gradient");
    expect(green).not.toContain("gradient");
  });

  it("answers nothing by itself, and is walked through with the arrows", async () => {
    open(bundle([WIRES, MORE]));
    choose(ADD);
    expect(listed().includes(page.active)).toBe(false);
    page.active.key("Enter");
    await settle();
    expect(title()).toBe(t("splice.whichWire"));
    page.active.key("ArrowDown");
    page.active.key("ArrowDown");
    expect(page.active === listed()[1]).toBe(true);
    page.active.key("ArrowUp");
    page.active.key("ArrowUp");
    expect(page.active === listed()[2]).toBe(true);
    page.active.click();
    await settle();
    expect(title()).toBe(t("splice.title", { line: "GND, ECU.8 – DASH.8" }));
  });

  it("says what a wire does when it has no net, and only its ends when nothing is said", () => {
    const doc = bundle([WIRES, MORE]);
    for (const at of doc.tables) for (const row of at.rows) row[1] = "";
    open(doc);
    choose(ADD);
    expect(shown()).toEqual(["ECU.1 – DASH.1", "ECU.7 – DASH.7", "ECU.8 – DASH.8"]);
  });

  it("does nothing when it is closed", async () => {
    open(bundle([WIRES, MORE]));
    const before = JSON.stringify(store.doc);
    choose(ADD);
    press(t("dialog.cancel"));
    await settle();
    expect(isDialogOpen()).toBe(false);
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("is gone back to from the second window, and is not asked about a single wire", async () => {
    open(bundle([WIRES, MORE]));
    choose(ADD);
    listed()[2]!.click();
    await settle();
    press(t("splice.back"));
    await settle();
    expect(title()).toBe(t("splice.whichWire"));
    listed()[0]!.click();
    await settle();
    expect(title()).toBe(t("splice.title", { line: "5V, ECU.1 – DASH.1" }));
    press(t("dialog.cancel"));
    await settle();

    open(bundle([WIRES]));
    choose(ADD);
    expect(title()).toBe(t("splice.title", { line: "5V, ECU.1 – DASH.1" }));
    expect(buttons()).not.toContain(t("splice.back"));
  });

  it("tells two buses between the same connectors apart", async () => {
    open(bundle([CAN(), CAN("CAN2", 4)]));
    choose(ADD_CAN);
    expect(title()).toBe(t("splice.whichBus"));
    expect(shown()).toEqual(["CAN_H / CAN_L | ECU – DASH", "CAN2_H / CAN2_L | ECU – DASH"]);
    listed()[1]!.click();
    await settle();
    expect(title()).toBe(t("splice.title", { line: "CAN2_H / CAN2_L, ECU – DASH" }));
    await save();
    expect(wiresOf("ECU").slice(0, 2)).toEqual(["2 > DASH.2", "3 > DASH.3"]);
    expect(wiresOf("ECU").slice(2)).toEqual(["4 > S1.H", "5 > S1.L"]);
  });
});

describe("the window of a new splice", () => {
  it("puts a splice alone where the branch was clicked, as one undo step", async () => {
    open(bundle([WIRES]));
    const before = JSON.stringify(store.doc);
    choose(ADD);
    expect(distance().value).toBe("390");
    expect(page.active).toBe(distance());
    expect(fields()[0]!.value).toBe("");
    await save();
    expect(splices()).toMatchObject([{ name: "S1", style: "wiresplice" }]);
    expect(store.selection).toEqual({ type: "node", id: splices()[0]!.id });
    expect(wiresOf("S1")).toEqual(["1 > ECU.1", "1 > DASH.1"]);
    expect(lens()).toEqual(["390 mm", "500 mm", "610 mm", "0 mm"]);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain(t("toast.splice.alone", { name: "S1" }));
    expect(said()[0]).toContain(t("toast.splice.noLength", { name: "S1" }));
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("connects what is typed in the rows, and leaves out the empty ones", async () => {
    open(bundle([WIRES]));
    const before = JSON.stringify(store.doc);
    choose(ADD);
    press(t("splice.add"));
    press(t("splice.add"));
    fill(0, "FAN", "120");
    fill(2, "LAMP", undefined, "A");
    expect(values(0)).toEqual(["FAN", "120", "2"]);
    await save();
    expect(wiresOf("S1")).toEqual(["1 > ECU.1", "1 > DASH.1", "1 > FAN.2", "1 > LAMP.A"]);
    expect(lengthsOf("S1")).toEqual(["", "", "120", ""]);
    expect(lengthsOf("FAN")[1]).toBe("120");
    expect(said()[0]).toContain(t("toast.splice.joined", { node: "FAN, LAMP", name: "S1" }));
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("fills in the free pin of a connector, and never over one that was typed", () => {
    open(bundle([WIRES]));
    choose(ADD);
    fill(0, "FAN");
    expect(values()).toEqual(["FAN", "", "2"]);
    fill(0, "FA");
    expect(values()).toEqual(["FA", "", ""]);
    fill(0, undefined, undefined, "9");
    fill(0, "FAN");
    expect(values()).toEqual(["FAN", "", "9"]);
    // the pin that is free is not offered twice
    press(t("splice.add"));
    fill(0, undefined, undefined, "2");
    fill(1, "FAN");
    expect(values(1)).toEqual(["FAN", "", ""]);
  });

  it("takes no stub for a connector that is reached through the bundle", async () => {
    open(bundle([WIRES, MORE]));
    choose(ADD);
    listed()[0]!.click();
    await settle();
    const stub = (): LiveElement => fields()[1]!;
    fill(0, "FAN", "120");
    expect(stub().disabled).toBe(false);
    fill(0, "DASH");
    expect([stub().disabled, stub().value]).toEqual([true, ""]);
    // the name on the way to another one takes nothing that was typed
    fill(0, "DASH2");
    expect([stub().disabled, stub().value]).toEqual([false, "120"]);
  });

  it("does not go on about a row that was taken away, and tells one pin typed twice", async () => {
    open(bundle([WIRES]));
    choose(ADD);
    fill(0, "FAN");
    press(t("splice.add"));
    fill(1, "FAN", undefined, "2");
    await save();
    expect(problem()).toBe(t("splice.no.twice", { pin: "FAN.2" }));
    press(t("splice.remove"));
    expect(problem()).toBe("");
    await save();
    expect(wiresOf("S1")).toContain("1 > FAN.2");
  });

  it("says each connector once when it is done", async () => {
    open(bundle([WIRES]));
    choose(ADD);
    fill(0, "LAMP", undefined, "1");
    press(t("splice.add"));
    fill(1, "LAMP", undefined, "2");
    await save();
    expect(said()[0]).toContain(t("toast.splice.joined", { node: "LAMP", name: "S1" }));
  });

  it("is not offered on the branch that only shows a splice", async () => {
    open(bundle([WIRES]));
    choose(ADD);
    await save();
    const show = store.doc.segments.find((x) => x.len === "0 mm")!;
    const offered = labels(segmentItems(app, show.id, { x: 390, y: 20 }));
    expect(offered).not.toContain(ADD);
    expect(offered.length).toBeGreaterThan(0);
  });

  it("offers the connectors of the drawing, and says which ones will be made", async () => {
    open(bundle([WIRES]));
    choose(ADD);
    await save();
    choose(ADD, "b", 1200);
    expect(all("option").map((el) => el.value)).toEqual(["ECU", "DASH", "FAN"]);
    const made = (): string => all(".splice__made")[0]!.textContent;
    fill(0, "FAN");
    expect(made()).toBe("");
    fill(0, "LAMP");
    expect(made()).toBe(t("splice.made", { names: "LAMP" }));
    press(t("splice.remove"));
    expect(made()).toBe("");
  });

  it("takes a row away, and always has one to type in", () => {
    open(bundle([WIRES]));
    choose(ADD);
    fill(0, "FAN");
    press(t("splice.add"));
    fill(1, "LAMP");
    press(t("splice.remove"));
    expect(values(0)).toEqual(["LAMP", "", ""]);
    press(t("splice.remove"));
    expect(values(0)).toEqual(["", "", ""]);
    expect(page.active).toBe(fields()[0]);
  });

  it("stays open with everything typed when something cannot be done", async () => {
    open(bundle([WIRES]));
    const before = JSON.stringify(store.doc);
    choose(ADD);
    distance().enter("400");
    fill(0, "DASH", undefined, "1");
    const refused = async (text: string, field: () => LiveElement): Promise<void> => {
      await save();
      expect(problem()).toBe(text);
      expect(page.active).toBe(field());
      expect(all('[aria-invalid="true"]')).toEqual([field()]);
      expect(distance().value).not.toBe("");
      expect(JSON.stringify(store.doc)).toBe(before);
    };
    await refused(t("splice.no.occupied", { pin: "DASH.1" }), () => fields()[2]!);
    expect(values()).toEqual(["DASH", "", "1"]);
    fill(0, "FAN", "soon", "2");
    await refused(t("splice.no.length", { text: "soon" }), () => fields()[1]!);
    fill(0, undefined, "150", "1");
    await refused(t("splice.no.net", { pin: "FAN.1" }), () => fields()[2]!);
    fill(0, undefined, undefined, "");
    await refused(t("splice.no.pins", { name: "FAN" }), () => fields()[2]!);
    fill(0, "", "150", "2");
    await refused(t("splice.no.connector"), () => fields()[0]!);
    fill(0, "A fan");
    await refused(t("splice.no.name", { name: "A fan" }), () => fields()[0]!);
    fill(0, "FAN");
    distance().enter("halfway");
    await refused(t("splice.no.length", { text: "halfway" }), distance);
    distance().enter("1500");
    await refused(t("splice.no.place", { a: "ECU", b: "DASH", total: "1500" }), distance);

    distance().enter("400");
    expect(problem()).toBe("");
    await save();
    expect(isDialogOpen()).toBe(false);
    expect(wrong()).toEqual([]);
    expect(wiresOf("S1")).toEqual(["1 > ECU.1", "1 > DASH.1", "1 > FAN.2"]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });
});

describe("how far along the splice goes", () => {
  const LAST = ["0 mm"];
  it("is measured from the first end, on whichever branch that is", async () => {
    open(bundle([WIRES]));
    choose(ADD);
    distance().enter("120 cm");
    await save();
    expect(lens()).toEqual(["1000 mm", "200 mm", "300 mm", ...LAST]);
  });

  it("is the place that was clicked when nobody changed it", async () => {
    open(bundle([WIRES]));
    choose(ADD, "a", 393);
    await save();
    const anchor = store.doc.segments.find((s) => s.id === "a")!.b;
    expect(store.doc.nodes.find((n) => n.id === anchor)!.x).toBe(393);
  });

  it("can be told with the whole length when only the clicked branch is not measured", async () => {
    const fresh = (): void => {
      open(bundle([WIRES], ["", "500 mm"]));
      choose(ADD);
      expect([distance().value, whole()!.value]).toEqual(["", ""]);
    };
    fresh();
    await save();
    expect(lens()).toEqual(["", "500 mm", "", ...LAST]);
    fresh();
    whole()!.enter("450");
    await save();
    expect(problem()).toBe(t("splice.no.whole", { len: "500" }));
    expect(page.active).toBe(whole());
    whole()!.enter("1300");
    distance().enter("300");
    await save();
    expect(lens()).toEqual(["300 mm", "500 mm", "500 mm", ...LAST]);
  });

  it("is not asked when it cannot be measured, and the splice goes where it was clicked", async () => {
    open(bundle([WIRES], ["", ""]));
    choose(ADD);
    expect(all("#splice-distance")).toEqual([]);
    expect(all("p").map((el) => el.textContent)).toContain(t("splice.atClick"));
    expect(page.active).toBe(fields()[0]);
    await save();
    expect(splices()).toHaveLength(1);
    expect(lens()).toEqual(["", "", "", ...LAST]);
  });

  it("says so when a branch on the way is not measured", async () => {
    open(bundle([WIRES], ["1000 mm", ""]));
    choose(ADD);
    expect(distance().value).toBe("390");
    expect(whole()).toBeUndefined();
    distance().enter("1200");
    await save();
    expect(problem()).toBe(t("splice.no.unmeasured", { name: "ECU" }));
  });
});

describe("a splice on a CAN bus", () => {
  it("has a pin for each wire, which are filled in together", async () => {
    open(bundle([CAN()]));
    choose(ADD_CAN);
    fill(0, "FAN", "80");
    expect(values()).toEqual(["FAN", "80", "3", "4"]);
    fill(0, undefined, undefined, "3", "3");
    await save();
    expect(problem()).toBe(t("splice.no.pinPair", { name: "FAN" }));
    fill(0, undefined, undefined, "3", "4");
    await save();
    expect(splices()).toMatchObject([{ style: "cansplice" }]);
    expect(wiresOf("FAN").slice(2)).toEqual(["3 > S1.H", "4 > S1.L"]);
    expect(lengthsOf("FAN")).toEqual(["", "", "80", "80"]);
  });
});

describe("a splice that is there", () => {
  async function spliced(wires: [PinRow[], PinRow[]], label: string): Promise<HNode> {
    open(bundle([wires]));
    choose(label);
    await save();
    return splices()[0]!;
  }
  const connect = (id: string): void => {
    openMenu(0, 0, nodeItems(app, id));
    pick(t("menu.connectSplice"));
  };

  it.each([
    ["wire", WIRES, ADD, ["FAN", "", "2"], ["1 > FAN.2"]],
    ["CAN", CAN(), ADD_CAN, ["FAN", "", "3", "4"], ["H > FAN.3", "L > FAN.4"]],
  ] as const)("is connected later, on a %s", async (_kind, wires, label, filled, made) => {
    const { id, name } = await spliced(wires, label);
    connect(id);
    expect(title()).toBe(t("splice.connectTitle", { name }));
    expect(all("#splice-distance")).toEqual([]);
    await save();
    expect(problem()).toBe(t("splice.no.connector"));
    fill(0, "FAN");
    expect(values()).toEqual(filled);
    await save();
    expect(wiresOf(name)).toEqual(expect.arrayContaining([...made]));
    expect(said().at(-1)).toContain(t("toast.splice.joined", { node: "FAN", name }));
  });

  it("can be renamed and folded, and is not offered what makes something else of it", async () => {
    const { id } = await spliced(WIRES, ADD);
    const offered = labels(nodeItems(app, id));
    expect(offered).toEqual(
      expect.arrayContaining([t("menu.connectSplice"), t("menu.rename"), t("menu.noteRefs")]),
    );
    expect(offered.join()).not.toContain(t("menu.junction"));
    expect(offered).not.toContain(t("menu.addMate"));
  });

  it("has a table that is no connector's", async () => {
    await spliced(WIRES, ADD);
    const { id } = store.doc.tables.find((x) => x.title === "S1")!;
    for (const items of [tableItems(app, id, 0, 0), tableViewItems(app, id, { row: 0, col: 0 })]) {
      expect(labels(items)).not.toContain(t("menu.connectorType"));
      expect(labels(items)).not.toContain(t("menu.housing"));
      expect(labels(items).some((label) => label.startsWith("CAN"))).toBe(false);
    }
  });

  it("is asked about before it is deleted, and the wire is whole again", async () => {
    const { id, name } = await spliced(WIRES, ADD);
    const confirm = vi.fn(() => Promise.resolve(true));
    app.dialogs.confirm = confirm;
    Object.assign(app, { schematic: { focusedWire: null, requestRedraw: vi.fn() } });
    await deleteConnectorFlow(app, name, id, true, true);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ body: t("dialog.deleteLineSplice.body", { name }) }),
    );
    expect(wiresOf("ECU")).toEqual(["1 > DASH.1"]);
    expect(splices()).toEqual([]);
  });
});

describe("with others in the project", () => {
  const elsewhere = (doc: HarnessDoc): void => void (doc.meta.title += "theirs");

  it("is about the drawing the menu was opened on, through both windows", async () => {
    open(bundle([WIRES, MORE]), true);
    openMenu(0, 0, segmentItems(app, "a", { x: 390, y: 0 }));
    shared.theirs(elsewhere);
    pick(ADD);
    shared.theirs(elsewhere);
    listed()[1]!.click();
    await settle();
    press(t("splice.back"));
    await settle();
    shared.theirs(elsewhere);
    // the list shows the drawing as it is, and this is where it is chosen from it
    const { seq } = shared;
    listed()[0]!.click();
    await settle();
    shared.theirs(elsewhere);
    await save();
    expect(shared.taken.map(({ since }) => since)).toEqual([seq]);
  });

  it("is about the drawing the menu was opened on when there is nothing to choose", async () => {
    open(bundle([WIRES]), true);
    const { seq } = shared;
    openMenu(0, 0, segmentItems(app, "a", { x: 390, y: 0 }));
    shared.theirs(elsewhere);
    pick(ADD);
    shared.theirs(elsewhere);
    await save();
    expect(shared.taken.map(({ since }) => since)).toEqual([seq]);
  });

  /** Sends every wire that goes to one name to another, or nowhere. */
  const sendOn = (doc: HarnessDoc, from: string, to: string): void => {
    for (const at of doc.tables) {
      const { dest, destPin } = tableColumns(at);
      for (const row of at.rows) {
        if (row[dest!] !== from) continue;
        row[dest!] = to;
        if (!to) row[destPin!] = "";
      }
    }
  };
  const onNet = (net: string) => (doc: HarnessDoc) => {
    for (const at of doc.tables) for (const row of at.rows) if (row[0] === "1" && row[1]) row[1] = net;
  };

  it("lists the wires that are there now", () => {
    open(bundle([WIRES, MORE]), true);
    choose(ADD);
    const before = shown();
    shared.theirs(onNet("12V"));
    expect(shown()).not.toEqual(before);
    expect(shown().join()).toContain("12V | ECU.1");
    shared.theirs((doc) => ["ECU", "DASH"].forEach((name) => sendOn(doc, name, "")));
    expect(shown()).toEqual([]);
    expect(all(".picker__empty")[0]!.textContent).toBe(t("splice.none"));
  });

  it("shows the net and the names there are now before anything is saved under the old ones", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    fill(0, "FAN", "120");
    expect(values()).toEqual(["FAN", "120", "2"]);
    shared.theirs((doc) => {
      onNet("12V")(doc);
      doc.nodes.find((n) => n.name === "ECU")!.name = "ECM";
      doc.tables.find((x) => x.title === "ECU")!.title = "ECM";
      sendOn(doc, "ECU", "ECM");
    });
    await save();
    expect(shared.taken).toEqual([]);
    expect(splices()).toEqual([]);
    expect(title()).toBe(t("splice.title", { line: "12V, ECM.1 – DASH.1" }));
    expect(problem()).toBe(t("splice.changed"));
    expect(all(".splice__place").map((el) => el.textContent)).toEqual([
      t("splice.distance", { name: "ECM" }),
    ]);
    // what was typed stays, and the pin that was offered is one of the net it is now
    expect(values()).toEqual(["FAN", "120", "1"]);
    const { seq } = shared;
    await save();
    expect(shared.taken.map(({ since }) => since)).toEqual([seq]);
    expect(wiresOf("S1")).toEqual(["1 > ECM.1", "1 > DASH.1", "1 > FAN.1"]);
  });

  it("names the splice as it is called now when it is connected to more", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    await save();
    const { id } = splices()[0]!;
    void connectSpliceFlow(app, id);
    shared.theirs((doc) => {
      doc.nodes.find((n) => n.id === id)!.name = "SP9";
      doc.tables.find((x) => x.node === id)!.title = "SP9";
      sendOn(doc, "S1", "SP9");
    });
    fill(0, "FAN");
    await save();
    expect(title()).toBe(t("splice.connectTitle", { name: "SP9" }));
    await save();
    expect(wiresOf("SP9")).toContain("1 > FAN.2");
  });

  it("keeps what was typed when somebody else was first, and is tried again on the drawing as it is then", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    fill(0, "FAN", "120");
    shared.refusing = true;
    await save();
    expect([...said(), ...wrong()]).toEqual([]);
    expect(splices()).toEqual([]);
    expect(values()).toEqual(["FAN", "120", "2"]);
    shared.refusing = false;
    shared.theirs((doc) => void (doc.segments[0]!.len = "2000 mm"));
    const { seq } = shared;
    await save();
    expect(shared.taken.map(({ since }) => since)).toEqual([seq - 1]);
    expect(wiresOf("S1")).toContain("1 > FAN.2");
  });

  it("measures again after a refusal, unless a distance was typed", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    shared.theirs((doc) => void (doc.segments[0]!.len = "2000 mm"));
    shared.refusing = true;
    await save();
    expect(distance().value).toBe("780");
    distance().enter("50");
    await save();
    expect(distance().value).toBe("50");
  });

  it("asks for no stub any more when somebody has drawn a branch to the connector meanwhile", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    fill(0, "FAN", "120");
    shared.theirs((doc) => void doc.segments.push({ id: "f", a: "J", b: "nFAN", len: "900 mm", refs: "" }));
    shared.refusing = true;
    await save();
    expect([fields()[1]!.disabled, ...values()]).toEqual([true, "FAN", "", "2"]);
    shared.refusing = false;
    await save();
    expect(wiresOf("S1")).toContain("1 > FAN.2");
    expect(lengthsOf("S1").join("")).toBe("");
  });

  it("closes and says so when the wire is gone", async () => {
    open(bundle([WIRES]), true);
    choose(ADD);
    shared.theirs((doc) => {
      for (const at of doc.tables) for (const row of at.rows) row[5] = row[6] = "";
    });
    await save();
    expect(isDialogOpen()).toBe(false);
    expect(wrong()).toEqual([t("toast.splice.gone")]);
    expect(shared.taken).toEqual([]);
  });
});
