import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { normalizeDoc } from "@/core/normalize";
import type { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { initViewMode, setViewMode } from "@/ui/viewmode";
import { isInlineEditing } from "@/ui/inline-edit";
import { attachTableView } from "@/ui/tableview";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, openApp } from "./liveapp";
import { LiveElement, openPage, page } from "./livedom";

/** The cell the keyboard acts on in the table view, alone and while others change the tables. */

const REMARK = 1;
const drawing = (): HarnessDoc =>
  normalizeDoc({
    tables: [
      {
        id: "T",
        kind: "table",
        title: "A",
        head: ["Cavity", "Remark", "To", "PIN"],
        rows: ["1", "2", "3"].map((pin) => [pin, `on ${pin}`, "", ""]),
      },
    ],
  });

let store: Store;
let app: AppContext;
let shared: FakeShared;

function open(isShared: boolean): void {
  const made = isShared ? openApp(drawing(), true) : openApp(drawing());
  ({ store, app } = made);
  if ("shared" in made) shared = made.shared as FakeShared;
  app.focusNet = () => undefined;
  const host = new LiveElement("div");
  page.body.append(host);
  // as in the application, where every view is drawn again in the next frame
  store.on("doc", () => view.requestRedraw());
  const view = attachTableView(app, host as unknown as HTMLElement);
  view.requestRedraw();
  page.frame();
}
beforeEach(() => {
  openPage();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
  initViewMode(new LiveElement("div") as unknown as HTMLElement);
  setViewMode("tables");
});
afterEach(() => {
  setViewMode("board");
  closeApp();
  vi.unstubAllGlobals();
});

const at = (row: number, col = REMARK): LiveElement =>
  all(`[data-id="T"][data-row="${row}"]`).find((el) => el.dataset["col"] === String(col))!;
const key = (name: string): void => page.body.key(name);
const remarks = (): string[] => store.doc.tables[0]!.rows.map((row) => row[REMARK]!);
const under = (): string[] => all(".is-cursor").map((el) => el.textContent);

describe("the current cell of the table view", () => {
  it.each([false, true])("is moved, written in and emptied by the keys (shared: %s)", (isShared) => {
    open(isShared);
    at(0).fire("click");
    key("ArrowDown");
    expect(under()).toEqual(["on 2"]);
    key("x");
    expect(page.active.value).toBe("x");
    page.active.enter("xy");
    page.active.key("Enter");
    expect(remarks()).toEqual(["on 1", "xy", "on 3"]);
    page.frame();
    expect(under()).toEqual(["on 3"]);
    key("Delete");
    expect(remarks()).toEqual(["on 1", "xy", ""]);
  });

  it("keeps its number when one's own edit moves the rows", () => {
    open(true);
    at(1).fire("click");
    store.edit((doc) => void doc.tables[0]!.rows.unshift(["0", "on 0", "", ""]));
    page.frame();
    expect(under()).toEqual(["on 1"]);
    // and stays on that row when others move it
    shared.theirs((doc) => void doc.tables[0]!.rows.unshift(["00", "on 00", "", ""]));
    expect(under()).toEqual(["on 1"]);
  });

  it("stays on its row when others move it, and is drawn there at once", () => {
    open(true);
    at(1).fire("click");
    shared.theirs((doc) => void doc.tables[0]!.rows.unshift(["0", "on 0", "", ""]));
    expect(under()).toEqual(["on 2"]);
    expect(at(2).textContent).toBe("on 2");
    key("Delete");
    expect(remarks()).toEqual(["on 0", "on 1", "", "on 3"]);
  });

  it.each([
    ["its row is gone", (doc: HarnessDoc) => void doc.tables[0]!.rows.splice(1, 1)],
    ["its row is another pin", (doc: HarnessDoc) => void (doc.tables[0]!.rows[1]![0] = "7")],
    ["its table is gone", (doc: HarnessDoc) => void doc.tables.shift()],
  ])("is none when %s, and the keys do nothing", (_name, change) => {
    open(true);
    at(1).fire("click");
    shared.theirs(change);
    expect(under()).toEqual([]);
    const before = JSON.stringify(store.doc);
    key("Delete");
    key("x");
    expect(isInlineEditing()).toBe(false);
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("types nothing into a field that was left with a refused text", () => {
    open(true);
    at(1).fire("click");
    key("x");
    const field = page.active;
    field.enter("mine");
    shared.refusing = true;
    field.blur();
    key("ArrowDown");
    key("y");
    expect(field.value).toBe("mine");
    expect(all(".inline-edit")).toHaveLength(1);
  });
});
