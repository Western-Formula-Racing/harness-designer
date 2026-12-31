/** The window that says what a module is and what each of its pins is for. */
import type { AppContext } from "@/app/context";
import { colorsOf, isLightColor } from "@/core/colors";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType } from "@/core/connectortypes";
import {
  addSocket,
  applyPinList,
  checkSocket,
  fillFromModule,
  findModule,
  fits,
  hasText,
  isPinSet,
  moduleShape,
  plugIn,
  setPin,
  syncModules,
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
import { safeSet } from "@/io/storage";
import { typeLabel } from "@/render/connectorface";
import { WARN_FILL, drawModule } from "@/render/modules";
import { el, text } from "@/render/svg";
import { pickFrom } from "./catalog";
import { pickable } from "./connectortype";
import { iconButton, select, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import { openMenu } from "./menu";
import type { MenuItem, MenuSearch } from "./menu";
import { closePanel } from "./panel";
import { PLUGS_KEY, forget, keep, keptModules, partKey, rememberedPlugs, sameName } from "./moduleLibrary";

/** Kept from one pin to the next, like the search of the Net cells. */
const netSearch: MenuSearch = { query: "" };

export function openModule(app: AppContext, id: string): boolean {
  if (!findModule(app.doc, id)) return false;
  closePanel(CHECK_ID);
  // what is done in the window shows on the sheet behind it as it is done, and is one undo step
  const { store } = app;
  store.beginLive();
  let view: ModuleWindow | null = null;
  const unfollow = store.on("doc", ({ reason }) => {
    if (reason === "outside") view?.follow();
  });
  void openDialog<boolean>({
    title: app.t("module.title"),
    className: "dialog--module",
    confirmLabel: app.t("module.done"),
    cancelLabel: app.t("dialog.cancel"),
    fillBody: (body) => (view = new ModuleWindow(app, id, body)).start(),
    finish: (renew) => view?.finish(renew) ?? true,
    confirmValue: () => true,
    cancelValue: () => false,
  }).then((done) => {
    unfollow();
    if (!done) store.cancelLive();
    if (!findModule(app.doc, id)) store.select(null);
  });
  return true;
}

export const div = (className: string, ...children: (Node | string)[]): HTMLDivElement => {
  const node = document.createElement("div");
  node.className = className;
  node.append(...children);
  return node;
};

export const words = (tag: "p" | "h4" | "span" | "b", className: string, content: string): HTMLElement => {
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

/** The panel of the plug check, which the window closes as it opens. */
export const CHECK_ID = "module-check";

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
  /** something was changed in the window */
  private wrote = false;
  /** the fields of the module that were changed here, which others may be changing too, and the nets made for it */
  private readonly mine = new Map<string, unknown>();
  private readonly nets: string[] = [];
  private readonly fields = new Map<keyof Module, HTMLInputElement | HTMLTextAreaElement>();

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
      this.fields.set(key, control);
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

  /** A change to the drawing, made at once: the sheet behind the window follows. False when it takes none just now. */
  private change(mutate: (doc: HarnessDoc) => void, redraw = true): boolean {
    const { store } = this.app;
    if (!this.takes()) {
      this.showFields();
      this.draw();
      return false;
    }
    const before = store.shared && this.contents();
    store.live((doc) => {
      mutate(doc);
      syncModules(doc);
    }, "module");
    if (before) this.note(before);
    this.wrote = true;
    if (redraw) this.draw();
    return true;
  }

  /** Whether the drawing takes a change just now. When a shared project does not, what was done so far stays. */
  private takes(): boolean {
    const { store, toast, t } = this.app;
    if (!store.shared) return true;
    if (store.shared.paused) {
      toast.error(t("toast.windowPaused"));
      return false;
    }
    // the window was opened during a pause that is over
    if (!store.isLive) {
      store.cancelLive();
      store.beginLive();
    }
    return true;
  }

  /**
   * Puts what was done here in the drawing. When a shared project turns it down,
   * which it says itself, all of it stays in the window to be looked at again.
   */
  finish(renew: () => void): boolean {
    const { store, toast, t } = this.app;
    if (!store.shared) {
      store.endLive("module");
      return true;
    }
    if (!this.wrote || !this.module) {
      if (this.wrote) toast.error([t("edit.lost.gone"), t("edit.nothing")].join(" "));
      store.cancelLive();
      return true;
    }
    if (!this.takes()) return false;
    store.endLive("module");
    if (!store.refused || !this.module) return true;
    renew();
    store.beginLive();
    store.live((doc) => {
      for (const net of this.nets) addNet(doc, net);
      this.putMine();
      syncModules(doc);
    }, "module");
    this.showFields();
    this.draw();
    toast.error(t("toast.windowKept"));
    return false;
  }

  /** The fields of the module as text, to see which of them a change is about. */
  private contents(): Map<string, string> {
    return new Map(Object.entries(this.module ?? {}).map(([key, value]) => [key, JSON.stringify(value)]));
  }

  private note(before: ReadonlyMap<string, string>): void {
    const after = this.contents();
    const { module } = this;
    for (const key of new Set([...before.keys(), ...after.keys()]))
      if (before.get(key) !== after.get(key)) this.mine.set(key, module?.[key as keyof Module]);
  }

  /** The fields that were changed here, as they are here. */
  private putMine(): void {
    const { module } = this;
    if (!module) return;
    for (const [key, value] of this.mine) {
      if (value === undefined) delete module[key as keyof Module];
      else Object.assign(module, { [key]: value });
    }
  }

  private showFields(): void {
    const { module } = this;
    if (module) for (const [key, control] of this.fields) control.value = String(module[key] ?? "");
  }

  /**
   * Somebody else has changed the drawing. A field of the module that was
   * changed here as well stays as it is here: whether that can go in is judged
   * when the window is closed, and whoever wrote it is told. The others are shown
   * as they are now.
   */
  follow(): void {
    if (!this.app.store.isLive || !this.module) return;
    this.putMine();
    this.showFields();
    // what is being written in a connector is not taken from under the hand
    if (this.mine.has("sockets")) this.drawPicture();
    else this.draw();
  }

  /** Whether a connector that something was asked about is still the one in the module. Says so when it is not. */
  private still(socket: ModuleSocket): boolean {
    if (this.module?.sockets.includes(socket)) return true;
    this.app.toast.error(this.app.t("toast.drawingChanged"));
    return false;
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
    const taken = this.change((doc) => {
      n = fillFromModule(doc, module.id, socket.id, this.app.t("table.head.net"));
    });
    if (taken) this.app.toast.show(this.app.t("toast.moduleFilled", { n }));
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
    if (!pasted?.trim() || !this.still(socket)) return;
    let result = { set: 0, unknown: [] as string[] };
    const taken = this.change((doc) => {
      result = applyPinList(doc, socket, pasted);
    });
    if (!taken) return;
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
      if (!this.still(socket)) return;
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
    if (!this.change((doc) => (made = addNet(doc, name).name), false)) return;
    this.nets.push(made);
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
