import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { findNode, findTable } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import { t } from "@/i18n";
import { TITLE_ROW } from "@/render/tables";
import { setCellView } from "@/ui/cellview";
import { contextMenuItems } from "@/ui/menus/dispatch";
import type { InlineEditOptions } from "@/ui/inline-edit";
import { editOnSheet } from "@/ui/sheet-edit";

// the field and the lists need a DOM: the test types straight into the field, and picks the table called "free"
const editor = vi.hoisted(() => ({ options: null as InlineEditOptions | null }));
vi.mock("@/ui/inline-edit", () => ({
  openInlineEditor: (options: InlineEditOptions) => {
    editor.options = options;
  },
}));
vi.mock("@/ui/wireto", async (original) => ({
  ...(await original<object>()),
  openWireToMenu: (_app: AppContext, at: { type: () => void }) => {
    at.type();
    return true;
  },
}));
vi.mock("@/ui/catalog", async (original) => ({
  ...(await original<object>()),
  pickFreeTable: () => Promise.resolve({ type: "pick", key: "free" }),
}));

const HEAD = ["Cavity", "To", "Function", "Color", "Section"];
let store: Store;
let said: string[];
let answer: string;
let app: AppContext;

/** C1 and C2 with a table each, a splice, a ring with no table and an unnamed junction. */
const drawing = (extra: object = {}): unknown => ({
  nodes: [
    { id: "a", x: 0, y: 0, kind: "connector", name: "C1" },
    { id: "b", x: 100, y: 0, kind: "connector", name: "C2" },
    { id: "s", x: 50, y: 50, kind: "connector", name: "S1", style: "splice" },
    { id: "g", x: 50, y: 90, kind: "connector", name: "G1", style: "ring" },
    { id: "j", x: 50, y: 0, kind: "junction", name: "" },
  ],
  tables: [
    {
      id: "ta",
      node: "a",
      x: 0,
      y: 200,
      kind: "table",
      title: "C1 Main",
      head: HEAD,
      rows: [["1", "", "", "", ""]],
    },
    {
      id: "tb",
      node: "b",
      x: 400,
      y: 200,
      kind: "table",
      title: "C2",
      head: HEAD,
      rows: [["1", "C1.9", "", "", ""]],
    },
  ],
  ...extra,
});

const load = (raw: unknown): void => store.load(normalizeDoc(raw));

beforeEach(() => {
  store = new Store();
  said = [];
  const say = (text: string): number => said.push(text);
  app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    toast: { show: say, error: say },
    refreshProps: () => undefined,
    renderer: { worldToScreen: (p: object) => p },
    dialogs: { prompt: () => Promise.resolve(answer) },
  } as unknown as AppContext;
  load(drawing());
});

afterEach(() => setCellView({ shown: () => false, rectOf: () => null, goTo: () => undefined }));

const typeCell = (table: string, row: number, col: number, value: string): void => {
  editOnSheet(app, { selection: { type: "table", id: table }, row, col });
  editor.options!.onCommit(value, "none");
};

const menuRun = async (id: string, label: string): Promise<void> => {
  const items = contextMenuItems(app, { type: "node", id }, { x: 0, y: 0 });
  const item = items.find((i) => "label" in i && i.label.endsWith(label));
  if (!item || !("run" in item)) throw new Error(`no ${label}`);
  item.run();
  await new Promise((done) => setTimeout(done));
};

const renamers: [string, (id: string, value: string) => Promise<void> | void][] = [
  [
    "on the board",
    (id, value) => {
      editOnSheet(app, { selection: { type: "node", id } });
      editor.options!.onCommit(value, "none");
    },
  ],
  [
    "from the menu",
    (id, value) => {
      answer = value;
      return menuRun(id, t("menu.rename"));
    },
  ],
  [
    "from the title of its table",
    (id, value) => {
      setCellView({ shown: () => true, rectOf: () => null, goTo: () => undefined });
      typeCell(id === "a" ? "ta" : "tb", TITLE_ROW, 0, value);
    },
  ],
];

describe.each(renamers)("renaming a connector %s", (where, rename) => {
  const name = (id: string): string | undefined => findNode(store.doc, id)?.name;

  it("takes its table and the cells that name it along", async () => {
    await rename("a", " ECU ");
    expect(name("a")).toBe("ECU");
    expect(findTable(store.doc, "ta")?.title).toBe("ECU Main");
    expect(findTable(store.doc, "tb")?.rows[0]?.[1]).toBe("ECU.9");
    expect(said).toEqual([t("toast.renamedRefs", { n: 1 })]);
    expect(store.historyPosition).toBe(1);
  });

  it("writes a name a cell can refer to", async () => {
    await rename("a", "ECU 1.2");
    expect(name("a")).toBe("ECU_1_2");
    expect(findTable(store.doc, "tb")?.rows[0]?.[1]).toBe("ECU_1_2.9");
  });

  it.each(["C2", "c2", "s1", "G1"])("refuses %s, which is taken", async (value) => {
    await rename("a", value);
    expect(name("a")).toBe("C1");
    expect(said).toEqual([t("tables.nameTaken", { name: value })]);
    expect(store.canUndo).toBe(false);
  });

  it("refuses a name that would give two tables one title", async () => {
    load(drawing({ nodes: [{ id: "a", x: 0, y: 0, kind: "connector", name: "C1" }] }));
    store.doc.tables[1]!.title = "ecu main";
    await rename("a", "ECU");
    expect(name("a")).toBe("C1");
    expect(said).toEqual([t("tables.nameTaken", { name: "ECU" })]);
  });

  it("can change the case of the name", async () => {
    await rename("a", "c1");
    expect(name("a")).toBe("c1");
  });

  it("leaves names from an older file alone until they are changed", async () => {
    const old = drawing() as { nodes: { name: string }[]; tables: { title: string }[] };
    old.nodes[0]!.name = old.nodes[1]!.name = "C 1";
    old.tables[0]!.title = old.tables[1]!.title = "C 1";
    load(old);
    expect(name("a")).toBe("C 1");
    await rename("a", "C 1");
    expect(name("a")).toBe("C 1");
    expect(said).toEqual([]);
    expect(store.canUndo).toBe(false);
    await rename("a", "C3");
    expect(name("a")).toBe("C3");
    expect(name("b")).toBe("C 1");
  });

  it("clears a name only where that is not the table's own title", async () => {
    await rename("a", "");
    expect(name("a")).toBe(where.includes("title") ? "C1" : "");
    // a second one with no name is not a second one called the same
    if (!where.includes("title")) {
      await rename("b", " ");
      expect(name("b")).toBe("");
    }
    expect(said).toEqual([]);
  });
});

it("names a splice and an unnamed junction on the board by the same rule", () => {
  const [, rename] = renamers[0]!;
  void rename("s", "SPL 1");
  void rename("j", "J1");
  void rename("g", "j1");
  expect(["s", "j", "g"].map((id) => findNode(store.doc, id)?.name)).toEqual(["SPL_1", "J1", "G1"]);
});

describe("picking a free table for a connector", () => {
  it.each([
    ["c2 Spare", "G1", 1],
    ["C7 Spare", "C7", 0],
  ])("%s", async (title, expected, refusals) => {
    const raw = drawing() as { tables: object[] };
    raw.tables.push({
      id: "free",
      x: 0,
      y: 600,
      kind: "table",
      title,
      head: HEAD,
      rows: [["1", "", "", "", ""]],
    });
    load(raw);
    await menuRun("g", t("menu.connector"));
    expect(findTable(store.doc, "free")?.node).toBe("g");
    expect(findNode(store.doc, "g")?.name).toBe(expected);
    expect(said).toEqual(refusals ? [t("toast.connectorNameTaken", { name: "c2" })] : []);
  });
});

describe("typing a destination", () => {
  const row = (id: string, i = 0): string[] | undefined => findTable(store.doc, id)?.rows[i];

  it("links the other end in the same undo step", () => {
    const before = JSON.stringify(store.doc);
    typeCell("ta", 0, 1, "C2.2");
    expect(row("tb", 1)?.[1]).toBe("C1.1");
    expect(said).toEqual([t("toast.autoLinked", { target: "C2.2" })]);
    expect(store.historyPosition).toBe(1);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(row("ta")?.[1]).toBe("C2.2");
    expect(row("tb", 1)?.[1]).toBe("C1.1");
  });

  it("says when the other end is taken, and what an edit changed there", () => {
    typeCell("ta", 0, 1, "C2.1");
    expect(said).toEqual([t("toast.autoLinkConflict", { target: "C2.1", other: "C1.9" })]);
    typeCell("ta", 0, 1, "C2.2");
    said.length = 0;
    typeCell("ta", 0, 2, "Lamp");
    expect(said).toEqual([]);
  });

  it("records nothing when nothing is typed, even in a row shorter than its table", () => {
    store.doc.tables[0]!.rows[0] = ["1"];
    typeCell("ta", 0, 1, "");
    expect(store.canUndo).toBe(false);
    expect(said).toEqual([]);
  });

  it.each(["C2.2", "S1"])("starts a new wire to %s from the defaults, dashes included", (to) => {
    load(drawing({ defaults: { color: "Red", size: "1.5" } }));
    store.doc.tables[0]!.rows[0] = ["1", "", "", "-", "-"];
    typeCell("ta", 0, 1, to);
    expect(row("ta")?.slice(3)).toEqual(["Red", "1.5 mm²"]);
    expect(store.historyPosition).toBe(1);
  });

  it("keeps the dashes of a wire already at a splice", () => {
    load(drawing({ defaults: { color: "Red", size: "1.5" } }));
    store.doc.tables[0]!.rows[0] = ["1", "S1", "", "-", "-"];
    typeCell("ta", 0, 2, "Lamp");
    typeCell("ta", 0, 1, "S2");
    expect(row("ta")).toEqual(["1", "S2", "Lamp", "-", "-"]);
  });

  it("does not take a connector still waiting for its pin for a finished wire", () => {
    load(drawing({ defaults: { color: "Red", size: "" } }));
    store.doc.tables[0]!.rows[0] = ["1", "", "", "-", ""];
    typeCell("ta", 0, 1, "C2");
    expect(row("ta")?.[3]).toBe("-");
    typeCell("ta", 0, 1, "C2.2");
    expect(row("ta")?.[3]).toBe("Red");
  });
});
