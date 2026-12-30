/**
 * Modules in the interface: the window that says what a module is and what each
 * of its pins is for, putting one on the sheet, the ones kept for other drawings,
 * and what is wrong with a connector plugged into one.
 */
import { checkMateOf } from "@/core/mates";
import type { MateCheck } from "@/core/mates";
import type { AppContext } from "@/app/context";
import { colorsOf, isLightColor } from "@/core/colors";
import { isCollapsed } from "@/core/collapse";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType } from "@/core/connectortypes";
import { findNode, mateOf } from "@/core/doc";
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
  hasText,
  isPinSet,
  moduleShape,
  newModule,
  normalizeModule,
  plugIn,
  setPin,
  syncModules,
  turnModule,
  unplug,
  wrongPins,
} from "@/core/modules";
import type { PinCheck, SocketCheck } from "@/core/modules";
import {
  addBoardPart,
  boardParts,
  contactCount,
  dropBoardPart,
  knownPlugs,
  looksLikeConnector,
  parseNetlist,
  setBoard,
  setBoardPin,
  suggestLike,
  suggestedUse,
  updateBoard,
} from "@/core/netlist";
import type { BoardPart, BoardUpdate, Netlist, Plug } from "@/core/netlist";
import { addNet, findNet, netKey, netType, netsByName } from "@/core/nets";
import { NET_TYPES } from "@/core/nettypes";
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
import { settleNewModule, settleSheetDrop } from "./separate";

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

/** Keeps the modules of a setup. One kept under the same name stays, unless it is to be replaced. */
export function keepModules(modules: readonly Module[], replace: boolean): boolean {
  const mine = keptModules();
  const wanted = modules.filter((m) => replace || !mine.some((k) => sameName(k, m))).map(copyModule);
  if (!wanted.length) return true;
  const all = [...mine.filter((k) => !wanted.some((m) => sameName(k, m))), ...wanted];
  return safeSet(KEPT_KEY, JSON.stringify(all)) === "ok";
}

function forget(app: AppContext, module: Module): void {
  safeSet(KEPT_KEY, JSON.stringify(keptModules().filter((m) => !sameName(m, module))));
  app.toast.show(app.t("toast.moduleForgotten", { name: module.name }));
}

/** What was said to plug into a part of a board, by its part number: asked once for each. */
const PLUGS_KEY = "harness.boardParts";

function rememberedPlugs(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(safeGet(PLUGS_KEY) ?? "{}");
    return typeof raw === "object" && raw !== null ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const partKey = (part: BoardPart): string => (part.comment || part.footprint).trim().toLowerCase();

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

/** Turns a module a quarter clockwise, clear of what it would then lie on, in one undo step. */
export function rotateModule(app: AppContext, id: string): void {
  const { store, t } = app;
  store.beginLive();
  store.live((doc) => turnModule(doc, id), "module");
  if (settleSheetDrop(app, "module", id) === "far") app.toast.show(t("toast.dropFar"));
  store.endLive("module");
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
  private readonly board = div("module__board");
  /** the file that was read while the window is open; the module keeps only its own connectors of it */
  private netlist: Netlist | null = null;
  private update: BoardUpdate | null = null;
  private everyPart = false;

  constructor(
    private readonly app: AppContext,
    private readonly id: string,
    private readonly body: HTMLElement,
  ) {
    for (const s of this.module?.sockets ?? []) if (!s.pins.some(isPinSet)) this.whole.add(s.id);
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
      this.board,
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
    this.drawBoard();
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
    const { body, sockets } = moduleShape(this.app.doc, module);
    // without the room for what is plugged in, which is not drawn here
    const all = [body, ...sockets.map((s) => s.rect)];
    const x = Math.min(...all.map((r) => r.x)) - 4;
    const y = Math.min(...all.map((r) => r.y)) - 4;
    const w = Math.max(...all.map((r) => r.x + r.w)) + 4 - x;
    const h = Math.max(...all.map((r) => r.y + r.h)) + 4 - y;
    const svg = el("svg", {
      viewBox: `${x} ${y} ${w} ${h}`,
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

  /* ---------------- the netlist of its board ---------------- */

  private drawBoard(): void {
    const { module, netlist } = this;
    const { t } = this.app;
    if (!module) return;
    const file = document.createElement("input");
    file.type = "file";
    file.accept = ".net,.txt";
    file.hidden = true;
    file.addEventListener("change", () => void this.readBoard(file.files?.[0]));
    const choose = smallButton(t(module.board ? "module.board.replace" : "module.board.choose"), () =>
      file.click(),
    );
    choose.dataset["key"] = "board";
    const drop = div(
      "module__drop",
      div(
        "",
        words("b", "", module.board?.file || t("module.board.drop")),
        words(
          "p",
          "small",
          module.board ? t("module.board.read", { date: module.board.date }) : t("module.board.help"),
        ),
      ),
      choose,
      file,
    );
    drop.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      drop.classList.add("is-over");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
    drop.addEventListener("drop", (ev) => {
      ev.preventDefault();
      drop.classList.remove("is-over");
      void this.readBoard(ev.dataTransfer?.files[0]);
    });
    this.board.replaceChildren(
      div("module__heading", words("h4", "", t("module.board"))),
      drop,
      ...(netlist ? [this.partTable(module, netlist)] : []),
      ...(this.update ? [this.updateNote(this.update)] : []),
    );
  }

  private async readBoard(file: File | undefined): Promise<void> {
    const { app } = this;
    if (!file) return;
    const netlist = parseNetlist(await file.text());
    const { module } = this;
    if (!module) return;
    if (!netlist) {
      app.toast.error(app.t("toast.notNetlist", { name: file.name }));
      return;
    }
    const parts = new Set(module.sockets.flatMap((s) => s.part ?? []));
    if (parts.size && ![...parts].some((ref) => netlist.has(ref))) {
      app.toast.error(app.t("toast.otherBoard", { name: file.name, parts: [...parts].join(", ") }));
      return;
    }
    this.netlist = netlist;
    this.change(() => {
      const date = new Date().toLocaleDateString();
      this.update = parts.size ? updateBoard(module, netlist, file.name, date) : null;
      module.board ??= { file: "", date: "", nets: {} };
      Object.assign(module.board, { file: file.name, date });
      if (parts.size) return;
      // what is known to go into a harness is taken as it is; the rest is for a person to say
      for (const part of boardParts(netlist)) {
        const plugs = knownPlugs(part);
        if (plugs) this.showWhole(addBoardPart(module, part, plugs));
      }
    });
  }

  private showWhole(sockets: readonly ModuleSocket[]): void {
    for (const s of sockets) this.whole.add(s.id);
  }

  /** The parts of the board, to say which are connectors of the harness. */
  private partTable(module: Module, netlist: Netlist): HTMLElement {
    const { t } = this.app;
    const all = boardParts(netlist);
    const taken = (ref: string): ModuleSocket[] => module.sockets.filter((s) => s.part === ref);
    const shown = this.everyPart ? all : all.filter((p) => looksLikeConnector(p) || taken(p.ref).length);
    const table = document.createElement("table");
    table.className = "module__pins module__parts";
    const top = table.createTHead().insertRow();
    for (const key of ["use", "ref", "part", "pins", "plugs"] as const) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = t(`module.board.${key}`);
      top.append(th);
    }
    const rows = table.createTBody();
    for (const part of shown) {
      const sockets = taken(part.ref);
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = sockets.length > 0;
      box.dataset["key"] = `part:${part.ref}`;
      box.setAttribute("aria-label", t("module.board.useOf", { ref: part.ref }));
      box.addEventListener("change", () => {
        if (box.checked) void this.takePart(part);
        else void this.dropPart(part.ref);
      });
      const row = rows.insertRow();
      row.insertCell().append(box);
      const ref = document.createElement("th");
      ref.scope = "row";
      ref.textContent = part.ref;
      row.append(ref);
      row.insertCell().textContent = part.comment || part.footprint;
      row.insertCell().textContent = String(contactCount(part));
      row.insertCell().textContent = sockets.length
        ? sockets
            .map((s) => {
              const type = connectorType(s.type);
              return type ? typeLabel(type, t) : t("module.other");
            })
            .join(" + ")
        : t("module.board.notUsed");
    }
    const wrap = div("", table);
    if (all.length > shown.length || this.everyPart) {
      const more = smallButton(
        this.everyPart ? t("module.board.fewer") : t("module.board.every", { n: all.length }),
        () => {
          this.everyPart = !this.everyPart;
          this.draw();
        },
      );
      more.dataset["key"] = "parts";
      wrap.append(div("module__more", more));
    }
    return wrap;
  }

  private async takePart(part: BoardPart): Promise<void> {
    const { app } = this;
    const { t } = app;
    let plugs: readonly Plug[] | undefined = knownPlugs(part);
    if (!plugs) {
      const known = rememberedPlugs();
      const choice = await pickFrom(app, {
        title: t("module.board.pick", { ref: part.ref, part: part.comment || part.footprint }),
        items: connectorTypes().map((type) => pickable(app, type)),
        current: known[partKey(part)] ?? "",
        newLabel: t("module.board.other", { n: contactCount(part) }),
        clearable: false,
      });
      if (!choice || choice.type === "none") {
        this.draw();
        return;
      }
      plugs = choice.type === "pick" ? [{ type: choice.key, first: 1 }] : [];
      if (choice.type === "pick")
        safeSet(PLUGS_KEY, JSON.stringify({ ...known, [partKey(part)]: choice.key }));
    }
    const chosen = plugs;
    this.change(() => {
      const { module } = this;
      if (module) this.showWhole(addBoardPart(module, part, chosen));
    });
  }

  private async dropPart(ref: string): Promise<void> {
    const { app } = this;
    const { t } = app;
    const sockets = this.module?.sockets.filter((s) => s.part === ref) ?? [];
    const set = sockets.flatMap((s) => s.pins).filter(isPinSet).length;
    const ok =
      !set ||
      (await app.dialogs.confirm({
        title: t("module.board.dropTitle", { ref }),
        body: t("module.board.dropBody", { n: set }),
        confirmLabel: t("props.delete"),
        danger: true,
      }));
    if (!ok) {
      this.draw();
      return;
    }
    this.change((doc) => {
      for (const { node } of sockets) if (node) unplug(doc, node, true);
      const { module } = this;
      if (module) dropBoardPart(module, ref);
    });
  }

  /** What a newer netlist changed, pin by pin. */
  private updateNote({ changes, gone }: BoardUpdate): HTMLElement {
    const { t } = this.app;
    const note = div("module__note");
    note.setAttribute("role", "status");
    if (gone.length) note.append(words("p", "", t("module.board.gone", { list: gone.join(", ") })));
    note.append(
      words(
        "p",
        "",
        changes.length ? t("module.board.changed", { n: changes.length }) : t("module.board.same"),
      ),
    );
    if (changes.length) {
      const list = document.createElement("ul");
      for (const { socket, pin, from, to } of changes) {
        const li = document.createElement("li");
        li.textContent = `${socket}, ${t("connector.pin", { pin })}: ${from || "–"} → ${to || "–"}`;
        list.append(li);
      }
      note.append(list);
    }
    return note;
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
      const empty = check.pins.filter(
        (p) => p.need && !p.type && !p.has.length && p.rows.length && p.verdict !== "shared",
      ).length;
      actions.append(
        smallButton(t("module.fill"), () => this.fill(module, socket), {
          disabled: !empty,
          tip: t("module.fill.tip"),
        }),
      );
    }
    const offered = socket.pins.flatMap((p) => {
      const use = suggestedUse(app.doc, p);
      return use ? [{ pin: p, use }] : [];
    });
    if (offered.length > 1) {
      actions.append(
        smallButton(t("module.confirmAll", { n: offered.length }), () =>
          this.change(() => {
            for (const { pin, use } of offered) setPin(pin, use);
          }),
        ),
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
    const parts = (["different", "missing", "untyped", "match"] as const).flatMap((verdict) => {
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
      const set = socket.pins.find((p) => p.pin === pin.label);
      // a pin for a type is in the colour the drawing gives the nets of that type
      const net = set?.type
        ? this.app.doc.nets?.find((n) => n.color && netType(n) === set.type)
        : findNet(this.app.doc, set?.net ?? "");
      const colors = net ? colorsOf(net.color) : null;
      const fill = colors?.[0] ?? (set && isPinSet(set) ? "#9aa4b0" : undefined);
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
      isPinSet(p) || !!p.board || (checks.get(p.pin)?.verdict ?? "unused") !== "unused";
    const whole = this.whole.has(socket.id);
    const shown = whole ? socket.pins : socket.pins.filter(says);

    const table = document.createElement("table");
    table.className = "module__pins" + (socket.part ? " is-board" : "");
    const top = table.createTHead().insertRow();
    for (const key of ["pin", ...(socket.part ? ["at"] : []), "board", "net", "wired"]) {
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

    // read from a netlist, the board's net is what the file says and is not typed over
    const board = document.createElement(socket.part ? "span" : "input");
    if (board instanceof HTMLInputElement) {
      board.type = "text";
      board.value = pin.board ?? "";
      board.autocomplete = "off";
      board.spellcheck = false;
      board.setAttribute("aria-label", t("module.boardOf", { pin: pin.pin }));
      leaveOnEnter(board);
      board.addEventListener("input", () => this.change(() => setBoard(pin, board.value.trim()), false));
    } else board.textContent = pin.board ?? t("module.board.nothing");

    const at = document.createElement("input");
    at.type = "text";
    at.className = "module__at";
    at.value = pin.at ?? "";
    at.autocomplete = "off";
    at.dataset["key"] = `at:${socket.id}:${pin.pin}`;
    at.setAttribute("aria-label", t("module.atOf", { pin: pin.pin, ref: socket.part ?? "" }));
    leaveOnEnter(at);
    // only the net beside it changes, so the row is not made again under whatever is clicked next
    at.addEventListener("input", () => {
      this.change(() => {
        const { module } = this;
        if (module) setBoardPin(module, socket, pin, at.value);
      }, false);
      board.textContent = pin.board ?? t("module.board.nothing");
    });

    const net = document.createElement("button");
    net.type = "button";
    // what is only offered is shown where it would be, and looks like it is not settled
    const offer = suggestedUse(this.app.doc, pin);
    net.className = "module__net" + (offer ? " is-offer" : isPinSet(pin) ? "" : " is-empty");
    const { type, net: one } = offer ?? pin;
    const use = type ? t("module.anyOf", { type }) : one;
    net.textContent = use || t("module.chooseNet");
    net.dataset["key"] = `net:${socket.id}:${pin.pin}`;
    net.setAttribute(
      "aria-label",
      t("module.netOf", { pin: pin.pin, net: (use || "–") + (offer ? ` (${t("module.unconfirmed")})` : "") }),
    );
    net.addEventListener("click", () => this.pickNet(socket, pin, net));

    const state = document.createElement("td");
    if (wrong) state.append(words("span", "module__warn", "!"));
    if (offer) {
      const name = offer.type ?? offer.net;
      const take = smallButton(t("module.confirm"), () => {
        this.change(() => setPin(pin, offer));
        this.focus(net.dataset["key"]!);
      });
      take.setAttribute("aria-label", t("module.confirmOf", { net: name, pin: pin.pin }));
      state.append(div("module__offer", words("span", "muted", t("module.unconfirmed")), take));
    } else state.append(verdictText(this.app, check));

    const cellOf = (child: HTMLElement): HTMLTableCellElement => {
      const td = document.createElement("td");
      td.append(child);
      return td;
    };
    row.append(label, ...(socket.part ? [cellOf(at)] : []), cellOf(board), cellOf(net), state);
    return row;
  }

  private pickNet(socket: ModuleSocket, pin: ModulePin, button: HTMLElement): void {
    const { app } = this;
    const { t } = app;
    const key = button.dataset["key"]!;
    const put = (use: Parameters<typeof setPin>[1]): void => {
      this.change(() => {
        setPin(pin, use);
        suggestLike(socket, pin);
      });
      this.focus(key);
    };
    const mark = (here: boolean): string => (here ? "● " : "○ ");
    const items: MenuItem[] = [
      { header: t("module.pickType.any") },
      ...NET_TYPES.map((type) => ({
        label: mark(pin.type === type) + t("module.anyOf", { type }),
        find: type,
        run: () => put({ type }),
      })),
      { separator: true },
      { header: t("module.pickNet.one") },
      ...netsByName(app.doc).map((net) => ({
        label: mark(!!pin.net && netKey(net.name) === netKey(pin.net)) + net.name,
        shortcut: netType(net) ?? "",
        find: net.name,
        run: () => put({ net: net.name }),
      })),
      { separator: true },
      { label: t("menu.netNew"), run: () => void this.newNet((name) => put({ net: name })) },
      { label: t("module.clearPin"), disabled: !isPinSet(pin), run: () => put({}) },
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
  const has = hasText(app.doc, check);
  if (check.verdict === "untyped") return t("module.state.untyped", { net: check.has.join(" + ") });
  // which net it is, where the pin takes any of its type
  if (check.verdict === "match" && check.type)
    return t("module.state.matchType", { net: check.has.join(" + ") });
  if (check.verdict === "different")
    return has ? t("module.state.different", { net: has }) : t("module.state.noNet");
  if (check.verdict === "unset") return t("module.state.unset", { net: has || t("module.state.noNet") });
  return t(`module.state.${check.verdict}`);
}

/* ============================ what is wrong with a connector ============================ */

const CHECK_ID = "module-check";

/** The pins of a plugged or mated connector that are not as the module or the other half has them, next to the mark that was pressed. */
export function openPlugCheck(app: AppContext, nodeId: string, at: { x: number; y: number }): void {
  const node = findNode(app.doc, nodeId);
  if (!node) return;
  openPanel({
    id: CHECK_ID,
    title: [node, mateOf(app.doc, nodeId)]
      .flatMap((n) => (n ? [n.name || app.t("validate.nodeUnnamed")] : []))
      .join(" ⟷ "),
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
  const mated = check ? undefined : checkMateOf(app.doc, nodeId);
  if (mated) {
    renderMateCheck(app, nodeId, mated, body);
    return;
  }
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
            : hasText(app.doc, pin) || t("module.state.noNet"),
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

/** The pins of a mated pair that are not on the same net on both halves. */
function renderMateCheck(app: AppContext, nodeId: string, check: MateCheck, body: HTMLElement): void {
  const { t } = app;
  const [a, b] = check.nodes;
  const names = { a: a.name, b: b.name };
  const n = check.wrong.length;
  if (check.wrongType) body.append(words("p", "netcard__open", t("mate.wrongType", names)));
  body.append(
    words(
      "p",
      "",
      n ? t(n === 1 ? "mate.warn.one" : "mate.warn.many", { n, ...names }) : t("mate.allMatch", names),
    ),
  );
  for (const { pin, sides } of check.wrong) {
    const card = document.createElement("section");
    card.className = "netcard module__problem";
    card.setAttribute("aria-label", t("connector.pin", { pin }));
    card.append(words("b", "", t("connector.pin", { pin })));
    for (const { node, rows, nets } of sides) {
      const has = nets.join(" + ") || t(rows.length ? "mate.noNet" : "mate.noPin");
      card.append(div("module__pair", words("span", "muted", node.name), words("b", "", has)));
    }
    const line = div("netcard__line");
    for (const { node, table, rows } of sides) {
      if (!rows.length) continue;
      line.append(
        smallButton(t("mate.goTo", { name: node.name, pin }), () => {
          openPlugCheck(app, nodeId, { x: window.innerWidth, y: 130 });
          goToPin(app, table.id, { pin, rows });
        }),
      );
    }
    card.append(line);
    body.append(card);
  }
}

/** Brings the row of a pin into view, opening its table if it is folded, and marks it. */
function goToPin(app: AppContext, tableId: string, pin: Pick<PinCheck, "pin" | "rows">): void {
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
