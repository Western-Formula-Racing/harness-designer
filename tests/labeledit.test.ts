import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { findInline, normalizeDoc } from "@/core/doc";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import type { InlineEditOptions } from "@/ui/inline-edit";
import { editOnSheet } from "@/ui/sheet-edit";

// the field itself needs a DOM: the test plays its part and calls what it would call
const editor = vi.hoisted(() => ({ options: null as InlineEditOptions | null }));
vi.mock("@/ui/inline-edit", () => ({
  openInlineEditor: (options: InlineEditOptions) => {
    editor.options = options;
  },
}));

let store: Store;
let persist: ReturnType<typeof vi.fn<(doc: HarnessDoc) => void>>;

const text = (): string | undefined => findInline(store.doc, "i1")?.text;

beforeEach(() => {
  store = new Store();
  store.load(
    normalizeDoc({
      nodes: [
        { id: "n1", x: 0, y: 0 },
        { id: "n2", x: 100, y: 0 },
      ],
      segments: [{ id: "s1", a: "n1", b: "n2" }],
      inlines: [{ id: "i1", seg: "s1", t: 0.5, text: "old" }],
    }),
  );
  persist = vi.fn<(doc: HarnessDoc) => void>();
  store.setPersister(persist);
  editOnSheet({ store } as unknown as AppContext, { selection: { type: "inline", id: "i1" } });
});

const type = (value: string): void => editor.options!.onInput!(value);

describe("editing a label on the sheet", () => {
  it("records and saves what was typed as one undo step", () => {
    type("n");
    type("new");
    expect(text()).toBe("new");
    editor.options!.onCommit("new", "none");

    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.historyPosition).toBe(1);
    store.undo();
    expect(text()).toBe("old");
    store.redo();
    expect(text()).toBe("new");
  });

  it("puts the old text back on Escape", () => {
    type("new");
    editor.options!.onCancel?.();

    expect(text()).toBe("old");
    expect(store.canUndo).toBe(false);
  });

  it("records nothing when committed without typing", () => {
    editor.options!.onCommit("old", "none");

    expect(store.canUndo).toBe(false);
    expect(persist).not.toHaveBeenCalled();
  });

  it("records nothing when the typing ends where it started", () => {
    type("older");
    type("old");
    editor.options!.onCommit("old", "none");

    expect(store.canUndo).toBe(false);
    expect(persist).not.toHaveBeenCalled();
  });

  it("leaves the next edit its own undo step", () => {
    type("new");
    editor.options!.onCommit("new", "none");
    store.beginLive();
    store.live((doc) => {
      findInline(doc, "i1")!.t = 0.2;
    });
    store.endLive();

    store.undo();
    expect(text()).toBe("new");
    expect(findInline(store.doc, "i1")?.t).toBe(0.5);
  });
});
