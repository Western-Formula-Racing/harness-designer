/** Enough of the DOM for code that only builds elements, so it can run without a browser. */
export class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = {};
  className = "";
  scrollTop = 0;
  private own = "";

  constructor(readonly tag: string) {}

  classList = {
    add: (...names: string[]): void => {
      this.className = [...new Set([...this.classes(), ...names])].join(" ");
    },
    remove: (...names: string[]): void => {
      this.className = this.classes()
        .filter((n) => !names.includes(n))
        .join(" ");
    },
    toggle: (name: string, on?: boolean): void => {
      this.classList[(on ?? !this.classes().includes(name)) ? "add" : "remove"](name);
    },
    contains: (name: string): boolean => this.classes().includes(name),
  };

  classes(): string[] {
    return this.className.split(" ").filter(Boolean);
  }

  set textContent(value: string) {
    this.own = value;
    this.children = [];
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join("");
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  append(...nodes: (FakeElement | string)[]): void {
    for (const node of nodes) {
      if (typeof node !== "string") {
        // as in a browser, a node that is already somewhere is moved
        if (node.parent) node.parent.children = node.parent.children.filter((c) => c !== node);
        node.parent = this;
        this.children.push(node);
      } else {
        const text = new FakeElement("#text");
        text.textContent = node;
        this.children.push(text);
      }
    }
  }
  appendChild(node: FakeElement): FakeElement {
    this.append(node);
    return node;
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
    this.own = "";
  }
  addEventListener(): void {}
  querySelector(): null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  getContext(): null {
    return null;
  }

  /** this element and everything under it, in document order */
  all(): FakeElement[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

export const fakeDocument = {
  createElement: (tag: string): FakeElement => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string): FakeElement => new FakeElement(tag),
  addEventListener: (): void => {},
  querySelector: (): null => null,
};
