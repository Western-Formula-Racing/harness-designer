import type { Rect } from "@/core/types";
import type { Store } from "@/core/store";
import type { RendererApi } from "@/app/context";

/**
 * In-place editing.
 *
 * An HTML text field is laid over the sheet, exactly on top of the cell or
 * label being edited. The field cannot live inside the SVG: every redraw empties
 * `#world`, so it sits in its own layer and repositions itself when the view
 * changes.
 *
 * Two lessons from technical drawing: below a certain scale the text on the
 * sheet is unreadable, so the editor never drops under a minimum legible size;
 * and Tab has to jump to the next cell without reaching for the mouse, or
 * filling in a pin-out becomes
 * lentissimo.
 */

/** Minimum font size of the editor, in screen pixels. */
const MIN_FONT = 12;
/** Minimum width of the field, in screen pixels. */
const MIN_WIDTH = 70;

export interface InlineEditOptions {
  /** box to cover, in document coordinates */
  rect: Rect;
  /** where to go instead when it is not the sheet that is on screen, in screen coordinates */
  place?: () => DOMRect | null;
  value: string;
  /** text size in the document; it is scaled with the view */
  fontSize?: number;
  align?: "left" | "center";
  /** called on every keystroke, which is what makes the live preview possible */
  onInput?: (value: string) => void;
  /** called on confirm; `next` says whether to move to the following cell */
  onCommit: (value: string, next: "none" | "forward" | "back" | "up" | "down") => void;
  onCancel?: () => void;
}

interface ActiveEditor {
  input: HTMLInputElement;
  rect: Rect;
  fontSize: number;
  reposition: () => void;
  commit: () => void;
  /** closes without reporting anything to whoever opened it */
  discard: () => void;
}

let active: ActiveEditor | null = null;
let host: HTMLElement | null = null;
let renderer: RendererApi | null = null;
let store: Store | null = null;
let detachView: (() => void) | null = null;
let detachLoad: (() => void) | null = null;

/** Connects the editor to the overlay layer and to the view. */
export function initInlineEdit(options: { host: HTMLElement; renderer: RendererApi; store: Store }): void {
  host = options.host;
  renderer = options.renderer;
  store = options.store;
  detachView?.();
  // pan, zoom and redraws move the sheet under the editor, so it is realigned
  detachView = store.on("doc", () => active?.reposition());
  detachLoad?.();
  // what is in the field belongs to the document that has just been replaced
  detachLoad = store.on("load", () => active?.discard());
}

export const isInlineEditing = (): boolean => active !== null;

/** Puts the field back over its cell after the view under it has moved. */
export function repositionInlineEditor(): void {
  active?.reposition();
}

/** Commits what is in the field and takes it away. */
export function closeInlineEditor(): void {
  active?.commit();
}

export function openInlineEditor(options: InlineEditOptions): void {
  if (!host || !renderer) return;
  closeInlineEditor();

  const input = document.createElement("input");
  input.type = "text";
  input.className = "inline-edit";
  input.value = options.value;
  input.spellcheck = false;
  input.autocomplete = "off";
  if (options.align === "center") input.style.textAlign = "center";

  // Not every browser fires blur on removing the focused field, so closing never
  // relies on it; where it does fire, it finds the field already closed.
  let closed = false;
  const close = (): boolean => {
    if (closed) return false;
    closed = true;
    if (active === editor) active = null;
    input.remove();
    return true;
  };
  const finish = (next: Parameters<InlineEditOptions["onCommit"]>[1]): void => {
    const value = input.value;
    if (close()) options.onCommit(value, next);
  };
  const abandon = (): void => {
    if (close()) options.onCancel?.();
  };

  const editor: ActiveEditor = {
    input,
    commit: () => finish("none"),
    discard: () => void close(),
    rect: options.rect,
    fontSize: options.fontSize ?? 11,
    reposition: () => {
      if (!renderer) return;
      const box = options.place?.();
      if (box) {
        input.style.left = `${box.x}px`;
        input.style.top = `${box.y}px`;
        input.style.width = `${Math.max(MIN_WIDTH, box.width)}px`;
        input.style.height = `${Math.max(MIN_FONT + 8, box.height)}px`;
        input.style.fontSize = `${MIN_FONT + 1}px`;
        return;
      }
      // the cell has gone from the view: the field stays where it was
      if (options.place) return;
      const view = store?.view ?? { x: 0, y: 0, k: 1 };
      const topLeft = renderer.worldToScreen({ x: editor.rect.x, y: editor.rect.y });
      const width = Math.max(MIN_WIDTH, editor.rect.w * view.k);
      const height = Math.max(MIN_FONT + 8, editor.rect.h * view.k);
      input.style.left = `${topLeft.x}px`;
      input.style.top = `${topLeft.y}px`;
      input.style.width = `${width}px`;
      input.style.height = `${height}px`;
      input.style.fontSize = `${Math.max(MIN_FONT, editor.fontSize * view.k)}px`;
    },
  };

  input.addEventListener("input", () => options.onInput?.(input.value));
  input.addEventListener("keydown", (ev) => {
    // global shortcuts must not fire while typing
    ev.stopPropagation();
    if (ev.key === "Escape") {
      ev.preventDefault();
      abandon();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      finish(ev.shiftKey ? "up" : "down");
    } else if (ev.key === "Tab") {
      ev.preventDefault();
      finish(ev.shiftKey ? "back" : "forward");
    } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
      // vertical arrows change row only when the caret is not needed in the text
      ev.preventDefault();
      finish(ev.key === "ArrowUp" ? "up" : "down");
    }
  });
  input.addEventListener("blur", () => finish("none"));

  host.appendChild(input);
  active = editor;
  editor.reposition();
  input.focus();
  input.select();
}
