/**
 * Modules in the interface: the window that says what a module is and what each
 * of its pins is for, putting one on the sheet, the ones kept for other drawings,
 * and what is wrong with a connector plugged into one.
 */
import type { AppContext } from "@/app/context";
import { colorsOf, isLightColor } from "@/core/colors";
import { isCollapsed } from "@/core/collapse";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType } from "@/core/connectortypes";
import { findNode } from "@/core/doc";
import { snapTo } from "@/core/geometry";
import {
  addSocket,
  applyPinList,
  checkModules,
  checkSocket,
  copyModule,
  fillFromModule,
  findModule,
  fits,
  moduleShape,
  newModule,
  normalizeModule,
  plugIn,
  syncModules,
  unplug,
  wrongPins,
} from "@/core/modules";
import type { PinCheck, SocketCheck } from "@/core/modules";
import { addNet, findNet, netKey, netsByName } from "@/core/nets";
import type { HarnessDoc, Module, ModulePin, ModuleSocket } from "@/core/types";
import { safeGet, safeSet } from "@/io/storage";
import { typeLabel } from "@/render/connectorface";
import { WARN_FILL, drawModule } from "@/render/modules";
import { el, text } from "@/render/svg";
import { cellRect } from "@/render/tables";
import { pickFrom } from "./catalog";
import { expand } from "./collapse";
import { pickable } from "./connectortype";
import { iconButton, select, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import { viewCenter } from "./insert";
import { openMenu } from "./menu";
import type { MenuItem, MenuSearch } from "./menu";
import { closePanel, followDocument, openPanel } from "./panel";
import { settleNewModule } from "./separate";

/* ============================ kept for other drawings ============================ */

const KEPT_KEY = "harness.modules";

export function keptModules(): Module[] {
  try {
    const raw: unknown = JSON.parse(safeGet(KEPT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.flatMap((m) => normalizeModule(m) ?? []) : [];
  } catch {
    return [];
  }
}

const sameName = (a: Module, b: Module): boolean =>
  a.name.trim().toLowerCase() === b.name.trim().toLowerCase();

/** Keeps a module for other drawings, in place of the one kept under the same name. */
function keep(app: AppContext, module: Module): void {
  const { t } = app;
  const all = [...keptModules().filter((m) => !sameName(m, module)), copyModule(module)];
  if (safeSet(KEPT_KEY, JSON.stringify(all)) === "ok")
    app.toast.show(t("toast.moduleKept", { name: module.name }));
  else app.toast.error(t("toast.storageFull"));
}

function forget(app: AppContext, module: Module): void {
  safeSet(KEPT_KEY, JSON.stringify(keptModules().filter((m) => !sameName(m, module))));
  app.toast.show(app.t("toast.moduleForgotten", { name: module.name }));
}

/* ============================ putting one on the sheet ============================ */

/** Adds a new module and opens it, or one of those that were kept. */
export async function insertModule(app: AppContext): Promise<void> {
  const { t, store } = app;
  const kept = keptModules();
  let from: Module | undefined;
  if (kept.length) {
    const choice = await pickFrom(app, {
      title: t("module.insert"),
      items: kept.map((m, i) => ({
        key: String(i),
        name: m.name || t("module.unnamed"),
        detail: t("module.socketCount", { n: m.sockets.length }),
        words: [m.maker, m.partNumber].join(" "),
      })),
      current: "",
      newLabel: t("module.new"),
      clearable: false,
    });
    if (!choice) return;
    if (choice.type === "pick") from = kept[Number(choice.key)];
  }
  const module = from ? copyModule(from) : newModule(t("module.defaultName"));
  const center = viewCenter(app);
  // one undo step for putting it there and saying what it is, and none at all if that is cancelled
  store.beginLive();
  store.live((doc) => {
    const { box } = moduleShape(doc, module);
    module.x = snapTo(center.x - box.w / 2, store.snapEnabled);
    module.y = snapTo(center.y - box.h / 2, store.snapEnabled);
    doc.modules = [...(doc.modules ?? []), module];
    settleNewModule(doc, app.renderer, store.snapEnabled, module.id);
  }, "module");
  store.select({ type: "module", id: module.id });
  const box = app.renderer.entityBBox({ type: "module", id: module.id });
  if (box) app.renderer.centerOn(box);
  if (from) store.endLive("module");
  else openModule(app, module.id);
}

/* ============================ the window ============================ */

/** Kept from one pin to the next, like the search of the Net cells. */
const netSearch: MenuSearch = { query: "" };

export function openModule(app: AppContext, id: string): boolean {
  if (!findModule(app.doc, id)) return false;
  closePanel(CHECK_ID);
  // what is done in the window shows on the sheet behind it as it is done, and is one undo step
  app.store.beginLive();
  void openDialog<boolean>({
    title: app.t("module.title"),
    className: "dialog--module",
    confirmLabel: app.t("module.done"),
    cancelLabel: app.t("dialog.cancel"),
    fillBody: (body) => new ModuleWindow(app, id, body).start(),
    confirmValue: () => true,
    cancelValue: () => false,
  }).then((done) => {
    if (done) app.store.endLive("module");
    else app.store.cancelLive();
    if (!findModule(app.doc, id)) app.store.select(null);
  });
  return true;
}

const div = (className: string, ...children: (Node | string)[]): HTMLDivElement => {
  const node = document.createElement("div");
  node.className = className;
  node.append(...children);
  return node;
};

const words = (tag: "p" | "h4" | "span" | "b", className: string, content: string): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
};

/** Enter leaves the field, and is not the window's to close on. */
function leaveOnEnter(field: HTMLInputElement): void {
  field.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    ev.stopPropagation();
    field.blur();
  });
}

class ModuleWindow {
  /** sockets shown with every pin, and not only those that say something */
  private readonly whole = new Set<string>();
  private readonly picture = div("module__picture");
  private readonly sockets = div("module__sockets");
  private readonly library = div("module__library");

  constructor(
    private readonly app: AppContext,
    private readonly id: string,
    private readonly body: HTMLElement,
  ) {
    for (const s of this.module?.sockets ?? []) if (s.pins.every((p) => !p.net)) this.whole.add(s.id);
  }

  private get module(): Module | undefined {
    return findModule(this.app.doc, this.id);
  }

  /** Builds the window and gives back the field to start in. */
  start(): HTMLElement | null {
    const { t } = this.app;
    const module = this.module;
    if (!module) return null;
    this.body.classList.add("nets");
    this.body.tabIndex = -1;
    const fields = div("module__fields");
    const field = (key: "name" | "partNumber" | "revision" | "maker" | "notes"): HTMLElement => {
      const control = document.createElement(key === "notes" ? "textarea" : "input");
      control.id = `module-${key}`;
      control.value = module[key];
      control.autocomplete = "off";
      if (control instanceof HTMLInputElement) leaveOnEnter(control);
      else control.rows = 2;
      control.addEventListener("input", () => {
        this.change(() => {
          const m = this.module;
          if (m) m[key] = control.value;
        }, false);
        if (key === "name") {
          this.drawPicture();
          this.drawLibrary();
        }
      });
      const label = document.createElement("label");
      label.className = "field__label";
      label.htmlFor = control.id;
      label.textContent = t(`module.${key}`);
      fields.append(div(`field${key === "notes" ? " module__notes" : ""}`, label, control));
      return control;
    };
    const first = field("name");
    for (const key of ["partNumber", "revision", "maker", "notes"] as const) field(key);

    const add = smallButton(t("module.addSocket"), () => void this.addSocket());
    this.body.append(
      div("module__top", this.picture, fields),
      div("module__heading", words("h4", "", t("module.sockets")), add),
      this.sockets,
      this.library,
    );
    this.draw();
    return first;
  }

  /** A change to the drawing, made at once: the sheet behind the window follows. */
  private change(mutate: (doc: HarnessDoc) => void, redraw = true): void {
    this.app.store.live((doc) => {
      mutate(doc);
      syncModules(doc);
    }, "module");
    if (redraw) this.draw();
  }

  private draw(): void {
    const { module } = this;
    if (!module) return;
    // the contents are made again from nothing, so whoever was using them is put back where they were
    const at = (document.activeElement as HTMLElement | null)?.dataset["key"];
    const scrolled = this.body.scrollTop;
    this.drawPicture();
    this.sockets.replaceChildren(
      ...(module.sockets.length
        ? module.sockets.map((s) => this.socketCard(module, s))
        : [words("p", "muted", this.app.t("module.noSockets"))]),
    );
    this.drawLibrary();
    this.body.scrollTop = scrolled;
    if (at) this.focus(at);
    // with what had the keyboard gone, Esc and Tab would act on the page behind the window
    if (!this.body.closest(".dialog")?.contains(document.activeElement))
      this.body.focus({ preventScroll: true });
  }

  private focus(key: string): void {
    for (const node of this.body.querySelectorAll<HTMLElement>("[data-key]"))
      if (node.dataset["key"] === key) node.focus({ preventScroll: true });
  }

  private drawPicture(): void {
    const { module } = this;
    if (!module) return;
    const { box } = moduleShape(this.app.doc, module);
    const svg = el("svg", {
      viewBox: `${box.x - 4} ${box.y - 4} ${box.w + 8} ${box.h - 20}`,
      role: "img",
      "aria-label": module.name,
    });
    drawModule(this.app.doc, module, this.app.t, svg, true);
    this.picture.replaceChildren(svg);
  }

  private drawLibrary(): void {
    const { app, module } = this;
    if (!module) return;
    const named = !!module.name.trim();
    const known = keptModules().some((m) => sameName(m, module));
    const button = smallButton(
      app.t(known ? "module.keepAgain" : "module.keep"),
      () => {
        keep(app, module);
        this.drawLibrary();
      },
      { disabled: !named, tip: app.t("module.keep.tip") },
    );
    this.library.replaceChildren(button);
    if (!known) return;
    this.library.append(
      smallButton(app.t("module.forget"), () => {
        forget(app, module);
        this.drawLibrary();
      }),
    );
  }

  /* ---------------- connectors ---------------- */

  private async addSocket(): Promise<void> {
    const { app } = this;
    const { t } = app;
    const choice = await pickFrom(app, {
      title: t("module.pickType"),
      items: connectorTypes().map((type) => pickable(app, type)),
      current: "",
      newLabel: t("module.otherType"),
      clearable: false,
    });
    if (!choice || choice.type === "none") return;
    let count = 2;
    if (choice.type === "new") {
      const answer = await app.dialogs.prompt({
        title: t("module.otherType"),
        label: t("module.pinCount"),
        value: "2",
      });
      if (answer === null) return;
      count = Number(answer.trim());
      if (!Number.isInteger(count) || count < 1 || count > 200) {
        app.toast.error(t("module.badCount"));
        return;
      }
    }
    this.change(() => {
      const m = this.module;
      if (m) this.whole.add(addSocket(m, choice.type === "pick" ? choice.key : "", count).id);
    });
    this.sockets.lastElementChild?.scrollIntoView({ block: "nearest" });
  }

  private socketCard(module: Module, socket: ModuleSocket): HTMLElement {
    const { app } = this;
    const { t } = app;
    const type = connectorType(socket.type);
    const check = checkSocket(app.doc, module, socket);

    const name = document.createElement("input");
    name.type = "text";
    name.value = socket.name;
    name.className = "module__socketname";
    name.setAttribute("aria-label", t("module.socketName"));
    leaveOnEnter(name);
    name.addEventListener("input", () => {
      this.change(() => (socket.name = name.value), false);
      this.drawPicture();
    });

    const plugs = app.doc.nodes.filter((n) => n.id === socket.node || fits(app.doc, n.id, socket) === "yes");
    const plug = select(
      [
        { value: "", label: t("module.nothingPlugged") },
        ...plugs.map((n) => ({ value: n.id, label: n.name || t("validate.nodeUnnamed") })),
      ],
      socket.node ?? "",
      t("module.plugged"),
      (id) =>
        this.change((doc) => {
          if (socket.node) unplug(doc, socket.node, true);
          if (id) plugIn(doc, id, module.id, socket.id);
        }),
    );
    plug.dataset["key"] = `plug:${socket.id}`;

    const what = div(
      "module__what",
      div(
        "netcard__line",
        name,
        words(
          "span",
          "muted",
          `${type ? typeLabel(type, t) : t("module.other")} · ${t("connector.pins", { n: socket.pins.length })}`,
        ),
      ),
      div("netcard__line", t("module.plugged"), plug),
      this.summary(check),
    );
    const actions = div("module__actions");
    if (check?.table) {
      const empty = check.pins.filter((p) => p.need && !p.has.length && p.rows.length).length;
      actions.append(
        smallButton(t("module.fill"), () => this.fill(module, socket), {
          disabled: !empty,
          tip: t("module.fill.tip"),
        }),
      );
    }
    actions.append(
      smallButton(t("module.paste"), () => void this.paste(socket)),
      iconButton("trash", t("module.removeSocket", { name: socket.name }), () =>
        this.change((doc) => {
          if (socket.node) unplug(doc, socket.node, true);
          const m = findModule(doc, module.id);
          if (m) m.sockets = m.sockets.filter((s) => s.id !== socket.id);
        }),
      ),
    );

    const head = div("module__head", ...(type ? [this.face(socket, type, check)] : []), what, actions);
    return this.withPins(socket, check, head);
  }

  /** In a line, how what is plugged in compares. */
  private summary(check: SocketCheck | undefined): HTMLElement {
    const { t } = this.app;
    if (!check) return words("p", "small", t("module.notPlugged"));
    const count = (verdict: PinCheck["verdict"]): number =>
      check.pins.filter((p) => p.verdict === verdict).length;
    const parts = (["different", "missing", "match"] as const).flatMap((verdict) => {
      const n = count(verdict);
      return n ? [t(`module.count.${verdict}`, { n })] : [];
    });
    if (check.wrongType) parts.unshift(t("module.wrongType"));
    return words("p", "small", parts.join(" · ") || t("module.noNets"));
  }

  private fill(module: Module, socket: ModuleSocket): void {
    let n = 0;
    this.change((doc) => {
      n = fillFromModule(doc, module.id, socket.id, this.app.t("table.head.net"));
    });
    this.app.toast.show(this.app.t("toast.moduleFilled", { n }));
  }

  private async paste(socket: ModuleSocket): Promise<void> {
    const { app } = this;
    const { t } = app;
    const area = document.createElement("textarea");
    area.rows = 10;
    area.spellcheck = false;
    area.setAttribute("aria-label", t("module.paste"));
    area.placeholder = "1\tAPPS1_SIG\tAPPS_1_Signal\n2\tAPPS2_SIG\tAPPS_2_Signal";
    const pasted = await openDialog<string | null>({
      title: t("module.paste"),
      confirmLabel: t("dialog.ok"),
      cancelLabel: t("dialog.cancel"),
      fillBody: (body) => {
        body.append(words("p", "small", t("module.paste.help")), div("field", area));
        return area;
      },
      confirmValue: () => area.value,
      cancelValue: () => null,
    });
    if (!pasted?.trim()) return;
    let result = { set: 0, unknown: [] as string[] };
    this.change((doc) => {
      result = applyPinList(doc, socket, pasted);
    });
    const list = result.unknown.slice(0, 6).join(", ") + (result.unknown.length > 6 ? ", …" : "");
    if (result.unknown.length) app.toast.error(t("toast.modulePastedSome", { n: result.set, list }));
    else app.toast.show(t("toast.modulePasted", { n: result.set }));
  }

  /** The connector from its wire side, each pin in the colour of the net it is for. */
  private face(socket: ModuleSocket, type: ConnectorType, check: SocketCheck | undefined): SVGElement {
    const { box, shapes, pins } = type.face;
    const svg = el("svg", {
      viewBox: `${box.x - 1} ${box.y - 1} ${box.w + 2} ${box.h + 2}`,
      class: "module__face",
      "aria-hidden": "true",
    });
    for (const shape of shapes) {
      el(
        "path",
        {
          d: shape.d,
          class: shape.part === "shell" ? "module__shell" : "module__detail",
          "stroke-width": box.w / 170,
        },
        svg,
      );
    }
    const wrong = new Set(check ? wrongPins(check).map((p) => p.pin) : []);
    for (const pin of pins) {
      const net = socket.pins.find((p) => p.pin === pin.label)?.net;
      const colors = net ? colorsOf(findNet(this.app.doc, net)?.color ?? "") : null;
      const fill = colors?.[0] ?? (net ? "#9aa4b0" : undefined);
      el(
        "circle",
        {
          cx: pin.x,
          cy: pin.y,
          r: pin.r,
          class: fill ? "" : "module__pin",
          ...(fill ? { fill } : {}),
          stroke: wrong.has(pin.label) ? WARN_FILL : "#5b6773",
          "stroke-width": wrong.has(pin.label) ? pin.r * 0.5 : pin.r * 0.12,
        },
        svg,
      );
      text(
        pin.x,
        pin.y + pin.r * 0.36,
        pin.label,
        {
          "font-size": pin.r * (pin.label.length > 2 ? 0.75 : 1),
          "font-weight": 600,
          "text-anchor": "middle",
          class: fill ? "" : "module__pinlabel",
          ...(fill ? { fill: isLightColor(fill) ? "#222222" : "#ffffff" } : {}),
        },
        svg,
      );
    }
    return svg;
  }

  /* ---------------- pins ---------------- */

  private withPins(socket: ModuleSocket, check: SocketCheck | undefined, head: HTMLElement): HTMLElement {
    const { t } = this.app;
    const card = document.createElement("section");
    card.className = "netcard module__card";
    card.setAttribute("aria-label", socket.name);
    const checks = new Map(check?.pins.map((p) => [p.pin, p]));
    const says = (p: ModulePin): boolean =>
      !!p.net || !!p.board || (checks.get(p.pin)?.verdict ?? "unused") !== "unused";
    const whole = this.whole.has(socket.id);
    const shown = whole ? socket.pins : socket.pins.filter(says);

    const table = document.createElement("table");
    table.className = "module__pins";
    const top = table.createTHead().insertRow();
    for (const key of ["pin", "board", "net", "wired"] as const) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = t(`module.head.${key}`);
      top.append(th);
    }
    const rows = table.createTBody();
    for (const pin of shown) rows.append(this.pinRow(socket, pin, checks.get(pin.pin)));

    card.append(head);
    if (shown.length) card.append(table);
    if (whole ? socket.pins.some(says) && !socket.pins.every(says) : shown.length < socket.pins.length) {
      const more = smallButton(
        whole ? t("module.showUsed") : t("module.showAll", { n: socket.pins.length }),
        () => {
          if (whole) this.whole.delete(socket.id);
          else this.whole.add(socket.id);
          this.draw();
        },
      );
      more.dataset["key"] = `all:${socket.id}`;
      card.append(div("module__more", more));
    }
    return card;
  }

  private pinRow(socket: ModuleSocket, pin: ModulePin, check: PinCheck | undefined): HTMLTableRowElement {
    const { t } = this.app;
    const wrong = check?.verdict === "different" || check?.verdict === "missing";
    const row = document.createElement("tr");
    if (wrong) row.className = "is-wrong";
    const label = document.createElement("th");
    label.scope = "row";
    label.textContent = pin.pin;

    const board = document.createElement("input");
    board.type = "text";
    board.value = pin.board ?? "";
    board.autocomplete = "off";
    board.spellcheck = false;
    board.setAttribute("aria-label", t("module.boardOf", { pin: pin.pin }));
    leaveOnEnter(board);
    board.addEventListener("input", () =>
      this.change(() => {
        const name = board.value.trim();
        if (name) pin.board = name;
        else delete pin.board;
      }, false),
    );

    const net = document.createElement("button");
    net.type = "button";
    net.className = "module__net" + (pin.net ? "" : " is-empty");
    net.textContent = pin.net || t("module.chooseNet");
    net.dataset["key"] = `net:${socket.id}:${pin.pin}`;
    net.setAttribute("aria-label", t("module.netOf", { pin: pin.pin, net: pin.net || "–" }));
    net.addEventListener("click", () => this.pickNet(pin, net));

    const state = document.createElement("td");
    if (wrong) state.append(words("span", "module__warn", "!"));
    state.append(verdictText(this.app, check));

    const cellOf = (child: HTMLElement): HTMLTableCellElement => {
      const td = document.createElement("td");
      td.append(child);
      return td;
    };
    row.append(label, cellOf(board), cellOf(net), state);
    return row;
  }

  private pickNet(pin: ModulePin, button: HTMLElement): void {
    const { app } = this;
    const { t } = app;
    const key = button.dataset["key"]!;
    const put = (name: string): void => {
      this.change(() => (pin.net = name));
      this.focus(key);
    };
    const items: MenuItem[] = [
      { header: t("menu.netPick") },
      ...netsByName(app.doc).map((net) => ({
        label: (netKey(net.name) === netKey(pin.net) ? "● " : "○ ") + net.name,
        ...(net.color ? { shortcut: net.color } : {}),
        find: net.name,
        run: () => put(net.name),
      })),
      { separator: true },
      { label: t("menu.netNew"), run: () => void this.newNet(put) },
      { label: t("menu.netClear"), disabled: !pin.net, run: () => put("") },
    ];
    const box = button.getBoundingClientRect();
    openMenu(box.left, box.bottom + 2, items, netSearch);
  }

  private async newNet(put: (name: string) => void): Promise<void> {
    const { app } = this;
    const name = (
      await app.dialogs.prompt({ title: app.t("menu.netNew"), label: app.t("nets.name") })
    )?.trim();
    if (!name) return;
    let made = name;
    this.change((doc) => (made = addNet(doc, name).name), false);
    put(made);
  }
}

/** What there is to say about a pin of a module, in the last column. */
function verdictText(app: AppContext, check: PinCheck | undefined): string {
  const { t } = app;
  if (!check) return "";
  const has = check.has.join(" + ");
  if (check.verdict === "different")
    return has ? t("module.state.different", { net: has }) : t("module.state.noNet");
  if (check.verdict === "unset") return t("module.state.unset", { net: has || t("module.state.noNet") });
  return t(`module.state.${check.verdict}`);
}

/* ============================ what is wrong with a connector ============================ */

const CHECK_ID = "module-check";

/** The pins of a plugged connector that are not as its module needs, next to the mark that was pressed. */
export function openPlugCheck(app: AppContext, nodeId: string, at: { x: number; y: number }): void {
  const node = findNode(app.doc, nodeId);
  if (!node) return;
  openPanel({
    id: CHECK_ID,
    title: node.name || app.t("validate.nodeUnnamed"),
    width: 360,
    at,
    render: (body) => {
      body.classList.add("nets");
      renderPlugCheck(app, nodeId, body);
    },
  });
  followDocument(app, CHECK_ID);
}

function renderPlugCheck(app: AppContext, nodeId: string, body: HTMLElement): void {
  const { t } = app;
  const check = checkModules(app.doc).find((c) => c.node.id === nodeId);
  if (!check) {
    body.append(words("p", "small", t("module.notPlugged")));
    return;
  }
  const wrong = wrongPins(check);
  const { module, table } = check;
  if (check.wrongType) body.append(words("p", "netcard__open", t("module.wrongType")));
  body.append(
    words(
      "p",
      "",
      wrong.length
        ? t(wrong.length === 1 ? "module.warn.one" : "module.warn.many", {
            n: wrong.length,
            name: module.name,
          })
        : t("module.allMatch", { name: module.name }),
    ),
  );
  for (const pin of wrong) {
    const card = document.createElement("section");
    card.className = "netcard module__problem";
    card.setAttribute("aria-label", t("connector.pin", { pin: pin.pin }));
    card.append(
      words("b", "", t("connector.pin", { pin: pin.pin })),
      div("module__pair", words("span", "muted", t("module.needsLabel")), words("b", "", pin.need)),
      div(
        "module__pair",
        words("span", "muted", t("module.hasLabel")),
        words(
          "b",
          "",
          pin.verdict === "missing"
            ? t("module.state.missing")
            : pin.has.join(" + ") || t("module.state.noNet"),
        ),
      ),
    );
    if (table && pin.rows.length)
      card.append(
        div(
          "netcard__line",
          smallButton(t("module.goTo", { pin: pin.pin }), () => {
            // to the side, or it would lie on the very row it leads to
            openPlugCheck(app, nodeId, { x: window.innerWidth, y: 130 });
            goToPin(app, table.id, pin);
          }),
        ),
      );
    body.append(card);
  }
  body.append(
    div(
      "stack",
      smallButton(t("module.open"), () => void openModule(app, module.id)),
    ),
  );
}

/** Brings the row of a pin into view, opening its table if it is folded, and marks it. */
function goToPin(app: AppContext, tableId: string, pin: PinCheck): void {
  const table = app.doc.tables.find((x) => x.id === tableId);
  if (!table) return;
  if (isCollapsed(table)) expand(app, tableId);
  app.renderer.pin = { table: tableId, cavity: pin.pin };
  requestAnimationFrame(() => {
    const now = app.doc.tables.find((x) => x.id === tableId);
    const box =
      (now && cellRect(now, pin.rows[0] ?? 0, 0)) ?? app.renderer.entityBBox({ type: "table", id: tableId });
    if (box) app.renderer.centerOn(box);
    app.renderer.requestRedraw();
  });
}
