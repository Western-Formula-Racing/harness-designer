import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { tableViewItems } from "@/ui/menus/table";
import type { MenuItem } from "@/ui/menu";
import { goes, star } from "./nethelpers";

function open(doc: HarnessDoc, csv = ""): { app: AppContext; store: Store } {
  const store = new Store();
  store.doc = doc;
  const app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    refreshProps: vi.fn(),
    pickCsv: () => Promise.resolve(csv),
    toast: { show: vi.fn(), error: vi.fn() },
  } as unknown as AppContext;
  return { app, store };
}

type Action = Extract<MenuItem, { run: () => void }>;

function action(app: AppContext, label: string, row = 0, col = 0): Action {
  const item = tableViewItems(app, "tC1", { row, col }).find((i) => "label" in i && i.label === label);
  if (!item || !("run" in item)) throw new Error(`no menu item "${label}"`);
  return item;
}

const wired = (): HarnessDoc =>
  star({
    C1: [{ cav: "1", to: "C2", pin: "1" }, { cav: "2" }],
    C2: [{ cav: "1", to: "C1", pin: "1" }],
  });

describe("the row and column actions of a table", () => {
  it("deletes a row and its wire at the other end, in one undo step", () => {
    const { app, store } = open(wired());
    // what an edit works out by itself is settled first, so that undo is compared with it
    store.edit(() => undefined);
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;
    action(app, t("props.table.deleteRow")).run();
    expect(goes(store.doc, "C1")).toEqual([""]);
    expect(goes(store.doc, "C2")).toEqual([""]);
    expect(store.historyPosition).toBe(position + 1);
    const after = JSON.stringify(store.doc);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
  });

  it("offers to delete a row only while another is left", () => {
    const { app } = open(wired());
    expect(action(app, t("props.table.deleteRow")).disabled).toBeFalsy();
    action(app, t("props.table.deleteRow")).run();
    expect(action(app, t("props.table.deleteRow")).disabled).toBe(true);
  });

  it.each([
    [t("menu.addRow"), 0, 0],
    [t("props.table.insertAbove"), 0, 0],
    [t("props.table.insertBelow"), 0, 0],
    [t("props.table.moveUp"), 1, 0],
    [t("props.table.moveDown"), 0, 0],
    [t("menu.insertColumn"), 0, 0],
    [t("props.table.deleteColumn", { n: 3 }), 0, 2],
  ])("undoes %s in one step", (label, row, col) => {
    const { app, store } = open(wired());
    store.edit(() => undefined);
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;
    action(app, label, row, col).run();
    expect(JSON.stringify(store.doc)).not.toBe(before);
    expect(store.historyPosition).toBe(position + 1);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("imports a CSV in one step, and leaves the table alone when the file is empty", async () => {
    const { app, store } = open(wired(), "Cavity,To\n7,C2.1\n");
    store.edit(() => undefined);
    const before = JSON.stringify(store.doc);
    action(app, t("props.table.importCsv")).run();
    await vi.waitFor(() => expect(app.toast.show).toHaveBeenCalledWith(t("toast.csvImported", { n: 1 })));
    expect(store.doc.tables[0]!.rows).toEqual([["7", "C2.1"]]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);

    const empty = open(wired());
    const untouched = JSON.stringify(empty.store.doc);
    action(empty.app, t("props.table.importCsv")).run();
    await vi.waitFor(() => expect(empty.app.toast.error).toHaveBeenCalledWith(t("toast.csvEmpty")));
    expect(JSON.stringify(empty.store.doc)).toBe(untouched);
    expect(empty.store.canUndo).toBe(false);
  });
});
