import { vi } from "vitest";
import { FakeElement } from "./fakedom";

export interface FakeEvent {
  type: string;
  target: LiveElement;
  [detail: string]: unknown;
}

type Handler = (ev: FakeEvent) => void;

/** An element and all it is in, from the inside out. */
const upFrom = (el: FakeElement): LiveElement[] => [
  el as LiveElement,
  ...(el.parent ? upFrom(el.parent) : []),
];

/** Whatever takes listeners: an element, the document or the window. */
export class LiveElement extends FakeElement {
  id = "";
  value = "";
  type = "";
  tabIndex = 0;
  hidden = false;
  checked = false;
  disabled = false;
  scrollHeight = 0;
  clientHeight = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  /** where it is said to be on screen */
  box = { left: 0, top: 0, right: 10, bottom: 10, x: 0, y: 0, width: 10, height: 10 };
  private handlers: { type: string; fn: Handler; capture: boolean }[] = [];

  override addEventListener(type?: string, fn?: Handler, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "object" ? options.capture === true : options === true;
    if (type && fn) this.handlers.push({ type, fn, capture });
  }
  removeEventListener(type: string, fn: Handler): void {
    this.handlers = this.handlers.filter((h) => h.type !== type || h.fn !== fn);
  }

  private around(): LiveElement[] {
    const path = upFrom(this);
    if (path.at(-1) === page.body) path.push(page.document);
    if (path.at(-1) !== page.window) path.push(page.window);
    return path;
  }

  /** Something happens to it: whoever listens on the way down hears it, and then on the way up. */
  fire(type: string, detail: Record<string, unknown> = {}): FakeEvent & { defaultPrevented: boolean } {
    let stopped = false;
    const ev = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault: () => void (ev.defaultPrevented = true),
      stopPropagation: () => void (stopped = true),
      stopImmediatePropagation: () => void (stopped = true),
      ...detail,
    };
    const path = this.around();
    const hear = (at: LiveElement, capture: boolean): void => {
      for (const h of [...at.handlers]) if (h.type === type && h.capture === capture) h.fn(ev);
    };
    for (const at of [...path].reverse()) if (!stopped) hear(at, true);
    const quiet = type === "blur" || type === "focus";
    for (const at of quiet ? [this] : path) if (!stopped) hear(at, false);
    return ev;
  }

  key(key: string, detail: Record<string, unknown> = {}): void {
    this.fire("keydown", { key, ...detail });
  }
  enter(value: string): void {
    this.value = value;
    this.fire("input");
  }

  get isConnected(): boolean {
    return this.around().includes(page.document);
  }
  focus(): void {
    if (page.active === this) return;
    page.active.blur();
    page.active = this;
    this.fire("focus");
    this.fire("focusin");
  }
  blur(): void {
    if (page.active !== this) return;
    page.active = page.body;
    this.fire("blur");
    this.fire("focusout");
  }
  /** As in Chrome, taking away what has the keyboard fires blur on it, while it is still there. */
  override remove(): void {
    if (this.contains(page.active)) page.active.blur();
    super.remove();
  }
  override replaceChildren(...nodes: FakeElement[]): void {
    if (page.active !== this && this.contains(page.active)) page.active.blur();
    for (const child of this.children) child.parent = null;
    super.replaceChildren();
    this.append(...nodes);
  }
  dispatchEvent(ev: { type: string }): void {
    this.fire(ev.type);
  }
  click(): void {
    this.fire("click");
  }
  select(): void {}
  setSelectionRange(): void {}
  scrollIntoView(): void {}
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  hasPointerCapture(): boolean {
    return false;
  }
  contains(other: FakeElement | null): boolean {
    return other !== null && (upFrom(other) as FakeElement[]).includes(this);
  }
  getBoundingClientRect(): LiveElement["box"] {
    return this.box;
  }
  private adopt(tag: string): LiveElement {
    const child = new LiveElement(tag);
    this.append(child);
    return child;
  }
  insertRow(): LiveElement {
    return this.adopt("tr");
  }
  insertCell(): LiveElement {
    return this.adopt("td");
  }
  /** Knows `[data-name]`, `[data-name="value"]`, `.class`, `#id` and tag names, and lists of them. */
  matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const parts = one.trim().match(/\[[^\]]+\]|[.#][\w-]+|^[\w-]+/g) ?? [];
      return (
        parts.length > 0 &&
        parts.every((part) => {
          if (part.startsWith("#")) return this.id === part.slice(1);
          if (part.startsWith(".")) return this.classes().includes(part.slice(1));
          const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
          if (!attr) return this.tag === part;
          const name = attr[1]!.replace(/^data-/, "").replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
          const has = attr[1]!.startsWith("data-")
            ? (this.dataset[name] ?? this.attrs[attr[1]!])
            : this.attrs[attr[1]!];
          return has !== undefined && (attr[2] === undefined || has === attr[2]);
        })
      );
    });
  }
  closest(selector: string): LiveElement | null {
    return upFrom(this).find((el) => el.matches(selector)) ?? null;
  }
  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }
  override querySelectorAll(selector = ""): LiveElement[] {
    const inside = this.all().slice(1);
    return inside.filter((el): el is LiveElement => el instanceof LiveElement && el.matches(selector));
  }
  override querySelector(selector = ""): null {
    // the type is that of the element it stands in for, which finds nothing
    return (this.querySelectorAll(selector)[0] ?? null) as null;
  }
}

/** The page the code under test finds itself in. */
export const page = {} as {
  window: LiveElement & { innerWidth: number; innerHeight: number };
  document: LiveElement;
  body: LiveElement;
  active: LiveElement;
  /** draws what was put off to the next frame */
  frame(): void;
};

/** Puts up an empty page that takes events and keeps the focus. `vi.unstubAllGlobals` takes it away. */
export function openPage(): void {
  let frames = new Map<number, () => void>();
  let last = 0;
  page.window = Object.assign(new LiveElement("window"), { innerWidth: 1000, innerHeight: 800 });
  page.body = new LiveElement("body");
  page.document = new LiveElement("#document");
  page.active = page.body;
  page.frame = () => {
    const due = [...frames.values()];
    frames = new Map();
    for (const draw of due) draw();
  };
  Object.assign(page.window, {
    getSelection: () => null,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });
  Object.defineProperties(page.document, {
    activeElement: { get: () => page.active },
    body: { value: page.body },
    documentElement: { value: new LiveElement("html") },
  });
  Object.assign(page.document, {
    createElement: (tag: string) => new LiveElement(tag),
    createElementNS: (_ns: string, tag: string) => new LiveElement(tag),
    createTextNode: (text: string) => text,
    getElementById: (id: string) => page.body.all().find((el) => (el as LiveElement).id === id) ?? null,
    querySelector: (selector: string) => page.body.querySelector(selector),
    querySelectorAll: (selector: string) => page.body.querySelectorAll(selector),
  });
  for (const kind of ["Element", "HTMLElement", "Node", "SVGElement"]) vi.stubGlobal(kind, LiveElement);
  const tagged = (tag: string): object => ({
    [Symbol.hasInstance]: (el: unknown) => el instanceof LiveElement && el.tag === tag,
  });
  vi.stubGlobal("HTMLInputElement", tagged("input"));
  vi.stubGlobal("HTMLButtonElement", tagged("button"));
  vi.stubGlobal("HTMLTextAreaElement", tagged("textarea"));
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => (frames.set(++last, draw), last));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
}
