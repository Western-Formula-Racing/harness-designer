import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext, RendererApi } from "@/app/context";
import { findInline } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import type { InlineEditOptions } from "@/ui/inline-edit";
import { editOnSheet } from "@/ui/sheet-edit";

// the field itself needs a DOM: the test plays its part and calls what it would call
const editor = vi.hoisted(() => ({
  options: null as InlineEditOptions | null,
  /** set by the tests of the field itself, which want the real one opened */
  real: null as ((options: InlineEditOptions) => void) | null,
}));
vi.mock("@/ui/inline-edit", () => ({
  openInlineEditor: (options: InlineEditOptions) => {
    editor.options = options;
    editor.real?.(options);
  },
}));

const field = await vi.importActual<typeof import("@/ui/inline-edit")>("@/ui/inline-edit");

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

/** Just enough of an input. Browsers differ on whether removing the focused one fires blur. */
class Field {
  value = "";
  style = {};
  private listeners: Record<string, (ev?: unknown) => void> = {};
  constructor(private readonly blursOnRemove: boolean) {}
  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    this.listeners[type] = fn;
  }
  fire(type: string, ev?: unknown): void {
    this.listeners[type]?.(ev);
  }
  key(key: string): void {
    this.fire("keydown", { key, stopPropagation() {}, preventDefault() {} });
  }
  enter(value: string): void {
    this.value = value;
    this.fire("input");
  }
  remove(): void {
    if (this.blursOnRemove) this.fire("blur");
  }
  focus(): void {}
  select(): void {}
}

describe.each([
  ["fires blur", true],
  ["fires no blur", false],
])("closing the field when removing it %s", (_, blursOnRemove) => {
  let fields: Field[];
  const open = (): Field => {
    editOnSheet({ store } as unknown as AppContext, { selection: { type: "inline", id: "i1" } });
    return fields.at(-1)!;
  };

  beforeEach(() => {
    fields = [];
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag === "canvas") return { getContext: () => null };
        const made = new Field(blursOnRemove);
        fields.push(made);
        return made;
      },
    });
    field.initInlineEdit({
      host: { appendChild() {} } as unknown as HTMLElement,
      renderer: { worldToScreen: (p: unknown) => p } as unknown as RendererApi,
      store,
    });
    editor.real = field.openInlineEditor;
  });
  afterEach(() => {
    field.closeInlineEditor();
    editor.real = null;
    vi.unstubAllGlobals();
  });

  it("commits what was typed, once", () => {
    open().enter("new");
    field.closeInlineEditor();
    field.closeInlineEditor();

    expect(field.isInlineEditing()).toBe(false);
    expect(text()).toBe("new");
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.historyPosition).toBe(1);
  });

  it("leaves a later Escape only its own typing to undo", () => {
    open().enter("new");
    field.closeInlineEditor();
    store.edit((doc) => {
      doc.meta.title = "later work";
    });
    const next = open();
    next.enter("discarded");
    next.key("Escape");

    expect(store.doc.meta.title).toBe("later work");
    expect(text()).toBe("new");
  });

  it("commits the open field when another one opens", () => {
    open().enter("new");
    const next = open();

    expect(store.historyPosition).toBe(1);
    expect(next.value).toBe("new");
    expect(field.isInlineEditing()).toBe(true);
  });

  it("commits once when the commit closes the field again", () => {
    const onCommit = vi.fn(() => field.closeInlineEditor());
    field.openInlineEditor({ rect: { x: 0, y: 0, w: 1, h: 1 }, value: "", onCommit });
    fields.at(-1)!.key("Enter");

    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("writes nothing into a document loaded over it", () => {
    const typed = open();
    typed.enter("new");
    store.load(store.snapshot());
    persist.mockClear();
    store.edit((doc) => {
      findInline(doc, "i1")!.text = "theirs";
    });
    field.closeInlineEditor();
    typed.fire("blur");

    expect(field.isInlineEditing()).toBe(false);
    expect(text()).toBe("theirs");
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
