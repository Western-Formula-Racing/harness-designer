import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { normalizeDoc } from "@/core/normalize";
import type { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { openColorPicker, pickFreeColor } from "@/ui/colorpicker";
import { attachInteraction } from "@/ui/interaction";
import { isMenuOpen, openMenu } from "@/ui/menu";
import { tableViewItems } from "@/ui/menus/table";
import { insertModule } from "@/ui/modules";
import { openModule } from "@/ui/moduleWindow";
import { closePanel, followDocument, initPanels, openPanel } from "@/ui/panel";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, openApp, pick, press } from "./liveapp";
import { LiveElement, openPage, page } from "./livedom";

/** What is opened over a shared drawing says from when on it was open, whatever others do meanwhile. */

let store: Store;
let app: AppContext;
let shared: FakeShared;
/** the number the drawing was at when the test began */
let began: number;

beforeEach(() => {
  openPage();
  ({ store, app, shared } = openApp(
    normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 100, y: 0 },
      ],
      segments: [{ id: "s", a: "a", b: "b" }],
      modules: [{ id: "M", x: 300, y: 300, name: "Logger", sockets: [] }],
      tables: [{ id: "T", x: 0, y: 0, kind: "table", head: ["A"], rows: [["1"], ["2"], ["3"]] }],
    }),
    true,
  ));
  began = shared.seq;
});
afterEach(() => {
  closeApp();
  vi.unstubAllGlobals();
});

const others = (): void => shared.theirs((doc) => void (doc.meta.company += "x"));
let n = 0;
const write = (): void => void store.edit((doc: HarnessDoc) => void (doc.meta.title = `mine ${n++}`));
/** From when on the last edit says it was decided. */
const since = (): number | null | undefined => shared.taken.at(-1)?.since;
const nextTask = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe("a menu", () => {
  const open = (run: () => void = write): void => openMenu(0, 0, [{ label: "do it", run }]);

  it("is about the drawing it was opened on, and so is what its entry opens", async () => {
    const ask = async (): Promise<void> => {
      if (await app.dialogs.confirm({ title: "sure?", body: "" })) write();
    };
    open(() => open(() => void ask()));
    others();
    pick("do it");
    await nextTask();
    others();
    pick("do it");
    await nextTask();
    others();
    press(t("dialog.confirm"));
    await vi.waitFor(() => expect(since()).toBe(began));
    await nextTask();
    write();
    expect(since()).toBeNull();
  });

  it.each([
    ["a click elsewhere", () => void page.body.fire("pointerdown")],
    ["the wheel", () => void page.body.fire("wheel")],
    ["Escape", () => void page.active.key("Escape")],
    ["another key", () => void page.active.key("x")],
    ["another window", () => void page.window.fire("blur")],
  ])("left by %s has no part in what comes next", (_name, leave) => {
    open();
    others();
    leave();
    expect(isMenuOpen()).toBe(false);
    write();
    expect(since()).toBeNull();
    open();
    pick("do it");
    expect(since()).toBe(shared.seq - 1);
  });
});

describe("a palette", () => {
  it("gives every colour that is tried to what it was opened for, until it is closed", () => {
    openColorPicker({ value: "", onPick: write });
    for (const cell of all(".picker__cell").slice(0, 2)) {
      others();
      cell.fire("click");
      expect(since()).toBe(began);
    }
    press(t("dialog.ok"));
    write();
    expect(since()).toBeNull();
  });

  it("does so when it is the one of the system", () => {
    pickFreeColor("", write);
    others();
    all("input").at(-1)!.fire("change");
    expect(since()).toBe(began);
  });
});

describe("a file chosen for a table", () => {
  it("is for the table it was asked for on", async () => {
    let chosen: (text: string) => void = () => undefined;
    app.pickCsv = () => new Promise((done) => (chosen = done));
    openMenu(0, 0, tableViewItems(app, "T", { row: 0, col: 0 }));
    pick(t("props.table.importCsv"));
    await nextTask();
    others();
    chosen("A\n9\n");
    await vi.waitFor(() => expect(since()).toBe(began));
  });
});

describe("a panel", () => {
  let drawn: number;
  /** a panel starts to follow the drawing once, so each test has its own */
  let id = "";
  let count = 0;
  beforeEach(() => {
    const host = page.document as unknown as Document;
    initPanels(host.body);
    drawn = 0;
    id = `panel ${count++}`;
    followDocument(app, id);
    openPanel({
      id,
      title: "Panel",
      render: (body) => {
        drawn++;
        const button = host.createElement("button");
        button.textContent = "do it";
        button.addEventListener("click", write);
        const field = host.createElement("input");
        field.id = "field";
        field.addEventListener("change", write);
        const search = host.createElement("input");
        search.id = "search";
        search.dataset["search"] = "";
        body.append(button, field, search, host.createElement("select"));
      },
    });
    expect(drawn).toBe(1);
  });
  afterEach(() => closePanel(id));
  const one = (selector: string): LiveElement => all(selector)[0]!;
  const button = (): LiveElement => all("button").find((el) => el.textContent === "do it")!;

  it("is about what it showed when the pointer went down on it", async () => {
    button().fire("pointerdown", { button: 0 });
    others();
    expect(drawn).toBe(1);
    button().fire("pointerup");
    button().fire("click");
    expect(since()).toBe(began);
    await nextTask();
    write();
    expect(since()).toBeNull();
  });

  it("keeps the field that is being filled in, for what it was when the filling in began", async () => {
    others();
    expect(drawn).toBe(2);
    one("#field").focus();
    others();
    expect(drawn).toBe(3);
    const field = one("#field");
    page.active = field;
    const from = shared.seq;
    field.enter("x");
    others();
    expect(drawn).toBe(3);
    expect(one("#field")).toBe(field);
    field.fire("change");
    expect(since()).toBe(from);
    await nextTask();
    expect(one("#field")).not.toBe(field);
    write();
    expect(since()).toBeNull();
  });

  it("catches up once a field is left as it was, and at once with what is looked for in it", async () => {
    one("#field").focus();
    one("#field").enter("x");
    others();
    page.active.blur();
    expect(drawn).toBe(1);
    await nextTask();
    expect(drawn).toBe(2);
    one("#search").focus();
    one("#search").enter("x");
    others();
    expect(drawn).toBe(3);
  });

  it("lets go of a list once something is picked in it, and of a field that is drawn again", async () => {
    one("select").fire("pointerdown", { button: 0 });
    one("select").fire("change");
    await nextTask();
    write();
    expect(since()).toBeNull();
    one("#field").enter("x");
    // an edit of one's own draws the panel again, and not every browser says that the field has gone
    write();
    await nextTask();
    write();
    expect(since()).toBeNull();
  });

  it("keeps a list that is open, and lets go of it when the panel is closed", async () => {
    one("select").fire("pointerdown", { button: 0 });
    others();
    expect(drawn).toBe(1);
    closePanel(id);
    await nextTask();
    write();
    expect(since()).toBeNull();
  });
});

describe("a drag on the sheet", () => {
  let svg: LiveElement;
  let node: LiveElement;
  let off: () => void;
  const at = (x: number, y: number, more = {}): Record<string, unknown> => ({
    pointerId: 1,
    button: 0,
    clientX: x,
    clientY: y,
    // long after the press before it, which would make it a double click
    timeStamp: 1000,
    ...more,
  });
  beforeEach(() => {
    svg = new LiveElement("svg");
    node = new LiveElement("g");
    node.attrs = { "data-ent": "node", "data-id": "a" };
    svg.append(node);
    page.body.append(svg);
    off = attachInteraction({
      store,
      renderer: app.renderer,
      svg: svg as unknown as SVGSVGElement,
      hint: new LiveElement("p") as unknown as HTMLElement,
      t,
      onContextMenu: () => undefined,
    });
  });
  afterEach(() => off());

  it("counts from when the pointer went down", async () => {
    node.fire("pointerdown", at(0, 0));
    others();
    node.fire("pointermove", at(50, 0));
    node.fire("pointerup", at(50, 0));
    expect(shared.taken.at(-1)!.reason).toBe("moved");
    expect(since()).toBe(began);
    await nextTask();
    write();
    expect(since()).toBeNull();
  });

  it("is over when the window is left", async () => {
    node.fire("pointerdown", at(0, 0));
    page.window.fire("blur");
    others();
    await nextTask();
    write();
    expect(since()).toBeNull();
  });
});

describe("a module", () => {
  it("is one edit from when its window was opened", async () => {
    openModule(app, "M");
    page.active.enter("Datalogger");
    press(t("module.done"));
    await vi.waitFor(() => expect(shared.taken).toHaveLength(1));
    expect(shared.taken[0]).toMatchObject({ reason: "module", since: began });
    expect(store.isLive).toBe(false);
  });

  it("that cannot be put on the sheet leaves nothing begun", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
    page.window.innerWidth = 100;
    app.renderer.contentBBox = () => ({ x: 0, y: 0, w: 1, h: 1 });
    shared.paused = true;
    await insertModule(app);
    expect(store.selection).toBeNull();
    shared.paused = false;
    store.beginLive();
    store.live((doc) => void (doc.meta.title = "live"));
    expect(store.endLive()).toBe(true);
  });
});
