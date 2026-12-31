/** The fake DOM with events, focus and a page, for the screens of live editing. */
import { vi } from "vitest";
import { FakeElement } from "./fakedom";

type Listener = (ev: Record<string, unknown>) => void;

let active: HostedElement | null = null;
const setActive = (el: HostedElement): void => {
  active = el;
};

class Listeners {
  private readonly all = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener): void {
    this.all.set(type, (this.all.get(type) ?? new Set()).add(fn));
  }
  removeEventListener(type: string, fn: Listener): void {
    this.all.get(type)?.delete(fn);
  }
  fire(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of [...(this.all.get(type) ?? [])]) fn(ev);
  }
}

export class HostedElement extends FakeElement {
  private readonly events = new Listeners();
  hidden = false;
  open = false;
  value = "";
  tabIndex = 0;
  scrollHeight = 0;
  clientHeight = 0;
  offsetWidth = 0;

  override addEventListener(type?: string, fn?: Listener): void {
    if (type && fn) this.events.addEventListener(type, fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.events.removeEventListener(type, fn);
  }
  fire(type: string, more: Record<string, unknown> = {}): Record<string, unknown> {
    const ev = { target: this, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more };
    this.events.fire(type, ev);
    return ev;
  }
  click(): void {
    this.fire("click");
  }
  override replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    super.replaceChildren();
    this.append(...nodes);
  }
  before(node: FakeElement): void {
    node.remove();
    const siblings = this.parent!.children;
    node.parent = this.parent;
    siblings.splice(siblings.indexOf(this), 0, node);
  }
  focus(): void {
    if (this.isConnected) setActive(this);
  }
  select(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect(): Record<string, number> {
    return { left: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }
  contains(other: FakeElement | null): boolean {
    return other !== null && this.all().includes(other);
  }
  get isConnected(): boolean {
    return page.body.contains(this);
  }
  private beside(step: number): FakeElement | null {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + step] ?? null;
  }
  get nextElementSibling(): FakeElement | null {
    return this.beside(1);
  }
  get previousElementSibling(): FakeElement | null {
    return this.beside(-1);
  }
  /** by class only */
  override querySelector(selector?: string): null {
    const name = selector?.replace(".", "") ?? "";
    return (this.all().find((el) => el.classes().includes(name)) ?? null) as null;
  }
}

export const page = {
  body: new HostedElement("body"),
  document: new Listeners(),
  hidden: false,
};

/** Puts an empty page in place, with a clock that is moved by hand. */
export function openPage(): HostedElement {
  page.body = new HostedElement("body");
  page.document = new Listeners();
  page.hidden = false;
  active = null;
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 12, 0) });
  const kind = (...tags: string[]): unknown =>
    class {
      static [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof HostedElement && tags.includes(value.tag);
      }
    };
  vi.stubGlobal("HTMLElement", HostedElement);
  vi.stubGlobal("Node", HostedElement);
  vi.stubGlobal("HTMLButtonElement", kind("button"));
  vi.stubGlobal("HTMLInputElement", kind("input"));
  vi.stubGlobal("HTMLTextAreaElement", kind("textarea"));
  vi.stubGlobal("HTMLSelectElement", kind("select"));
  const events = new Listeners();
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  vi.stubGlobal("document", {
    get body() {
      return page.body;
    },
    get activeElement() {
      return active?.isConnected ? active : page.body;
    },
    get hidden() {
      return page.hidden;
    },
    documentElement: { lang: "" },
    createElement: (tag: string) => new HostedElement(tag),
    createElementNS: (_ns: string, tag: string) => new HostedElement(tag),
    addEventListener: page.document.addEventListener.bind(page.document),
    removeEventListener: page.document.removeEventListener.bind(page.document),
  });
  return page.body;
}

export function closePage(): void {
  vi.useRealTimers();
  vi.unstubAllGlobals();
}

export const asHtml = (el: HostedElement): HTMLElement => el as unknown as HTMLElement;

const under = (root: FakeElement): HostedElement[] => root.all() as HostedElement[];

export const byClass = (name: string, root: FakeElement = page.body): HostedElement[] =>
  under(root).filter((el) => el.classes().includes(name));

/** The button, menu entry or link that says this. */
export function saying(text: string, root: FakeElement = page.body): HostedElement {
  const found = under(root).find(
    (el) =>
      (["button", "a"].includes(el.tag) || el.classes().includes("menu__item")) && el.textContent === text,
  );
  if (!found) throw new Error(`nothing says "${text}"`);
  return found;
}

/** Lets answers that are there already arrive. */
export const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
