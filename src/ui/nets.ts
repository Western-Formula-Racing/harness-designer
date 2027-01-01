/**
 * The nets of the drawing, in a floating panel, and the ways a pin is put on one.
 *
 * The panel is where a net is made, named, coloured and wired. It docks to the
 * corner because it is used while looking at the drawing: picking a net in it
 * lights that net up in both views.
 */
import type { AppContext, ConfirmOptions } from "@/app/context";
import { wireColorKey } from "@/core/colors";
import { cloneDoc, findTable } from "@/core/doc";
import { canLine } from "@/core/cansplice";
import { tableColumns } from "@/core/cavity";
import { chainOrder, connectNet } from "@/core/netconnect";
import type { ConnectResult } from "@/core/netconnect";
import { buildNetGraph, isWired } from "@/core/netgraph";
import type { NetGraph } from "@/core/netgraph";
import {
  NET_JOINS,
  addNet,
  addNetColumn,
  netsByName,
  netsWithoutType,
  adoptNets,
  assignNet,
  deleteNet,
  farRow,
  findNet,
  netKey,
  netState,
  renameNet,
  resetOverrides,
  setNetColor,
  setNetType,
  unusedNetNames,
  wiredOtherwise,
} from "@/core/nets";
import { NET_TYPES, asNetType, typeFromName } from "@/core/nettypes";
import type { AssignResult, NetState, RenameProblem } from "@/core/nets";
import { searchList } from "@/core/picksearch";
import { otherSizePins, resetNetSize, setNetSize } from "@/core/filldefaults";
import type { HarnessDoc, NetJoin } from "@/core/types";
import { sizesFor, unitLabel, wireUnitOf } from "@/core/wiresize";
import { canBusItemsOfNet, openCanBusOfNet } from "./canbus";
import { openColorPicker, swatch } from "./colorpicker";
import { datalist, iconButton, line, nameField, select, smallButton, suggested } from "./controls";
import type { MenuItem } from "./menu";
import { followDocument, isPanelOpen, openPanel, refreshPanel } from "./panel";
import { editDefaults, widenTables } from "./separate";
import { spliceSection, splitNotes } from "./splicepreview";
import { setTip } from "./tooltip";

const PANEL_ID = "nets";
/** What the panel was last searched for, still there when it is opened again. */
let query = "";
/** What is filled in for the next net. The panel is built again from nothing, and the type on offer follows the name. */
let draft = { name: "", type: "" };
/** The most nets a question names one by one. */
const NAMED_AT_MOST = 20;

/* ---------------- pins ---------------- */

/** Cavity tables that have nowhere to say which net a pin is on. */
const tablesWithoutNet = (doc: HarnessDoc): number =>
  doc.tables.filter((table) => {
    if (table.kind !== "table") return false;
    const cols = tableColumns(table);
    return cols.cavity !== undefined && cols.dest !== undefined && cols.net === undefined;
  }).length;

/** Gives every cavity table a Net column, moving over the tables the wider ones would lie on. */
export function addNetColumns(app: AppContext): void {
  let n = 0;
  app.store.edit((doc) => {
    n = widenTables(doc, app.renderer, app.store.snapEnabled, () =>
      addNetColumn(doc, app.t("table.head.net")),
    ).widened.length;
  }, "net-column");
  if (app.store.refused) return;
  app.toast.show(app.t(n ? "toast.netColumnAdded" : "toast.netColumnNone", { n }));
}

/** Puts a row of a cavity table on a net, and says when that leaves two nets wired together. */
export function assignNetTo(app: AppContext, tableId: string, row: number, name: string): void {
  let result: AssignResult = { pins: 0, joinedTo: [] };
  app.store.edit((doc) => {
    const table = findTable(doc, tableId);
    if (table && tableColumns(table).net === undefined) {
      widenTables(doc, app.renderer, app.store.snapEnabled, () =>
        addNetColumn(doc, app.t("table.head.net"), tableId),
      );
    }
    result = assignNet(doc, tableId, row, name);
  }, "net");
  if (app.store.refused) return;
  if (result.joinedTo.length) {
    app.toast.error(app.t("toast.netJoined", { net: name, other: result.joinedTo.join(", ") }));
  } else if (result.pins > 1) {
    app.toast.show(
      name.trim()
        ? app.t("toast.netAssigned", { n: result.pins, net: findNet(app.doc, name)?.name ?? name })
        : app.t("toast.netCleared", { n: result.pins }),
    );
  }
}

/** Asks for the name of a new net and puts the row on it. */
export async function assignNewNet(app: AppContext, tableId: string, row: number): Promise<void> {
  const name = await app.dialogs.prompt({ title: app.t("nets.new"), label: app.t("nets.name") });
  if (name?.trim()) assignNetTo(app, tableId, row, name);
}

/** What the right-click menu of a cavity offers about its net. */
export function netMenuItems(app: AppContext, tableId: string, row: number): MenuItem[] {
  const { t } = app;
  const table = findTable(app.doc, tableId);
  const cells = table?.rows[row];
  if (!table || !cells) return [];
  const cols = tableColumns(table);
  if (cols.cavity === undefined || cols.dest === undefined) return [];
  const net = findNet(app.doc, cols.net === undefined ? "" : (cells[cols.net] ?? ""));
  if (!net) return [];
  const items: MenuItem[] = [
    { header: t("menu.netHeader", { net: net.name }) },
    { label: t("menu.netHighlight"), run: () => app.focusNet(net.name) },
    ...canBusItemsOfNet(app, net.name),
  ];
  if (net.color && cols.color !== undefined) {
    const { color } = cols;
    items.push({
      label: t("menu.netColor", { color: net.color }),
      disabled: (cells[color] ?? "") === net.color,
      // an empty colour cell takes the net's, and the other end of the wire with it
      run: () => clearColor(app, tableId, row),
    });
  }
  items.push({ separator: true });
  return items;
}

/** Empties the colour of a wire on a net at both ends, which gives it back the net's. */
function clearColor(app: AppContext, tableId: string, row: number): void {
  app.store.edit((doc) => {
    const graph = buildNetGraph(doc);
    const table = findTable(doc, tableId);
    const own = table?.rows[row];
    const color = table ? tableColumns(table).color : undefined;
    if (!own || color === undefined) return;
    own[color] = "";
    const pin = [...graph.pins.values()].find((p) => p.rows.includes(own));
    const far = pin ? farRow(graph, pin, own) : undefined;
    if (far?.pin.ct.cols.color !== undefined) far.row[far.pin.ct.cols.color] = "";
  }, "net-color");
}

/* ---------------- wiring ---------------- */

/** Says what connecting a net did, or why it did nothing. */
function report(app: AppContext, name: string, result: ConnectResult): void {
  const { t } = app;
  const parts = [t("toast.netWired", { net: name, n: result.added })];
  if (result.splices.length) {
    parts.push(t("toast.netSplice", { list: result.splices.map((s) => s.name).join(", ") }));
  }
  parts.push(...splitNotes(t, result.splices));
  if (result.unmeasured) parts.push(t("toast.netLengths"));
  if (result.differ.length) parts.push(t("toast.netDiffer", { list: result.differ.join(", ") }));
  if (result.unwritable.length) parts.push(t("toast.netUnwritable", { list: result.unwritable.join(", ") }));
  else if (result.left > 1) parts.push(t("toast.netLeft", { n: result.left }));
  app.toast.show(parts.join(" "), parts.length > 2 || result.left > 1 ? { duration: 9000 } : {});
}

/** What a question about wiring a net is about: what would be done, and the pins and the wires it is done to. */
function aboutWiring(doc: HarnessDoc, name: string, rewire: boolean): string {
  const graph = buildNetGraph(doc);
  const pins = netState(doc, name, graph)?.pins.map((pin) => pin.id) ?? [];
  const joined = new Set(pins.map((id) => graph.rootOf(id)));
  const wires = graph.wires.filter((wire) => joined.has(graph.rootOf(wire.a)));
  return JSON.stringify([connectNet(cloneDoc(doc), name, rewire), pins, wires]);
}

/**
 * Wires what is missing on a net. It is tried on a copy first: when the wires
 * already there would have to go, or a new splice is put on the sheet, the
 * person is asked, and nothing is touched until the answer is yes.
 */
export async function connectNetFlow(app: AppContext, name: string, afresh = false): Promise<void> {
  const { t } = app;
  const trial = connectNet(cloneDoc(app.doc), name);
  if (!afresh && !trial.blocked && !trial.added) {
    const few = (netState(app.doc, name)?.pins.length ?? 0) < 2;
    app.toast.show(
      few
        ? t("toast.netFewPins", { net: name })
        : trial.unwritable.length
          ? t("toast.netUnwritable", { list: trial.unwritable.join(", ") })
          : trial.left > 1
            ? t("toast.netLeft", { n: trial.left })
            : t("toast.netDone", { net: name }),
    );
    return;
  }
  if (trial.lineSplices.length && (afresh || trial.blocked)) {
    app.toast.error(t("toast.netCanSplices", { net: name, list: trial.lineSplices.join(", ") }));
    return;
  }
  const rewire = afresh || trial.blocked;
  let question: ConfirmOptions | undefined;
  if (rewire) {
    const again = connectNet(cloneDoc(app.doc), name, true);
    if (again.blocked) {
      app.toast.error(
        again.apart.length
          ? t("toast.netApart", { net: name, list: again.apart.join(", ") })
          : t("toast.netStuck", { net: name, list: again.stuck.join(", ") }),
      );
      return;
    }
    question = {
      title: t("dialog.rewireNet.title", { net: name }),
      body: t(trial.blocked ? "dialog.rewireNet.blocked" : "dialog.rewireNet.body", {
        removed: again.removed,
        added: again.added,
      }),
      ...(again.splices.length ? { section: spliceSection(t, again.splices) } : {}),
      confirmLabel: t("dialog.rewireNet.confirm"),
      danger: true,
    };
  } else if (trial.splices.length) {
    question = {
      title: t("dialog.connectNet.title", { net: name }),
      body: t("dialog.connectNet.body", { added: trial.added }),
      section: spliceSection(t, trial.splices),
      confirmLabel: t("nets.connect"),
    };
  }
  if (question) {
    const asked = aboutWiring(app.doc, name, rewire);
    if (!(await app.dialogs.confirm(question))) return;
    // what was agreed to is what the question said: when that has changed since, it is asked again
    if (aboutWiring(app.doc, name, rewire) !== asked) {
      app.toast.error(t("toast.drawingChanged"));
      return connectNetFlow(app, name, afresh);
    }
  }
  let result: ConnectResult | undefined;
  app.store.edit((doc) => {
    result = connectNet(doc, name, rewire);
  }, "connect-net");
  if (app.store.refused) return;
  app.focusNet(name);
  // the schematic arranges itself by what is wired to what, so new wires can
  // move it right out of the window
  app.schematic.fitView();
  if (result) report(app, name, result);
}

/* ---------------- panel ---------------- */

/** The colour of a net, as the button that changes it. */
function colorButton(app: AppContext, name: string, color: string, onPick: (color: string) => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "netcolor";
  b.append(swatch(color, 24, 14));
  const label = app.t("nets.color", { net: name, color: color || app.t("defaults.none") });
  b.setAttribute("aria-label", label);
  setTip(b, label);
  b.addEventListener("click", () => {
    openColorPicker({
      anchor: b,
      value: color,
      // the free field reports every letter typed, and half a name is no colour:
      // taken as one it would clear the net's and lose track of which wires had it
      onPick: (value) => {
        if (!value.trim() || wireColorKey(value)) onPick(value);
      },
    });
  });
  return b;
}

function renderOrder(app: AppContext, state: NetState): HTMLElement {
  const { net, pins } = state;
  const order = chainOrder(app.doc, net, [...new Set(pins.map((p) => p.connector))]);
  const list = document.createElement("ol");
  list.className = "netcard__order";
  order.forEach((connector, i) => {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = connector;
    const move = (by: number): void => {
      const next = [...order];
      next.splice(i, 1);
      next.splice(i + by, 0, connector);
      app.store.edit((doc) => {
        const target = findNet(doc, net.name);
        if (target) target.order = next;
      }, "net-order");
    };
    const up = smallButton("↑", () => move(-1), { disabled: i === 0 });
    up.setAttribute("aria-label", app.t("nets.orderUp", { name: connector }));
    const down = smallButton("↓", () => move(1), { disabled: i === order.length - 1 });
    down.setAttribute("aria-label", app.t("nets.orderDown", { name: connector }));
    item.append(text, up, down);
    list.append(item);
  });
  return list;
}

function renderNet(app: AppContext, state: NetState, graph: NetGraph): HTMLElement {
  const { t } = app;
  const { net, pins, islands, overrides } = state;
  const lit = app.focusedNet !== null && netKey(app.focusedNet) === netKey(net.name);

  const card = document.createElement("section");
  card.className = "netcard" + (lit ? " is-lit" : "");
  card.setAttribute("aria-label", net.name);

  const rename = (next: string): boolean => {
    let problem: RenameProblem | null = null;
    app.store.edit((doc) => {
      problem = renameNet(doc, net.name, next);
    }, "net-rename");
    if (app.store.refused) return false;
    if (problem) app.toast.error(t(`toast.netName.${problem as RenameProblem}`, { name: next.trim() }));
    else if (lit) app.focusNet(next);
    return !problem;
  };
  const remove = async (): Promise<void> => {
    if (pins.length) {
      const ok = await app.dialogs.confirm({
        title: t("dialog.deleteNet.title", { net: net.name }),
        body: t("dialog.deleteNet.body", { n: pins.length }),
        confirmLabel: t("props.delete"),
        danger: true,
      });
      if (!ok) return;
    }
    app.store.edit((doc) => deleteNet(doc, net.name), "net-delete");
  };
  const focus = smallButton(t(lit ? "nets.unlight" : "nets.light"), () =>
    app.focusNet(lit ? null : net.name),
  );
  focus.setAttribute("aria-pressed", String(lit));
  card.append(
    line(
      colorButton(app, net.name, net.color, (color) =>
        app.store.edit((doc) => setNetColor(doc, net.name, color), "net-color"),
      ),
      nameField(net.name, t("nets.name"), rename),
      focus,
      iconButton("trash", t("nets.delete", { net: net.name }), () => void remove()),
    ),
  );

  const open = islands.length > 1;
  const status = document.createElement("span");
  status.className = "small" + (open ? " netcard__open" : "");
  status.textContent = !pins.length
    ? t("nets.unused")
    : pins.length === 1
      ? t("nets.onePin")
      : open
        ? t("nets.open", { n: pins.length, parts: islands.length })
        : t("nets.wired", { n: pins.length });
  card.append(
    line(
      select(
        NET_JOINS.map((join) => ({ value: join, label: t(`nets.join.${join}`) })),
        net.join,
        t("nets.join"),
        (join) =>
          app.store.edit((doc) => {
            const target = findNet(doc, net.name);
            if (target) target.join = join as NetJoin;
          }, "net-join"),
      ),
      status,
    ),
    line(
      t("nets.type"),
      typePicker(app, net.name, net.type ?? "", t("nets.type"), (value) =>
        app.store.edit((doc) => setNetType(doc, net.name, asNetType(value)), "net-type"),
      ),
    ),
  );

  if (wiredOtherwise(graph, state)) {
    const note = document.createElement("p");
    note.className = "small netcard__note";
    note.textContent = t("nets.otherwise");
    card.append(note);
  }

  if (net.join === "separate" && pins.length > 1) {
    card.append(
      line(
        t("nets.from"),
        select(
          [{ value: "", label: t("nets.fromAuto") }, ...pins.map((p) => ({ value: p.id, label: p.id }))],
          pins.some((p) => p.id === net.from) ? (net.from ?? "") : "",
          t("nets.from"),
          (from) =>
            app.store.edit((doc) => {
              const target = findNet(doc, net.name);
              if (!target) return;
              if (from) target.from = from;
              else delete target.from;
            }, "net-from"),
        ),
      ),
    );
  }
  if (net.join === "daisy" && pins.length > 1) card.append(renderOrder(app, state));

  const unit = unitLabel(wireUnitOf(app.doc));
  const size = suggested(net.size ?? "", "nets-sizes", t("nets.size", { net: net.name, unit }), (value) =>
    editDefaults(app, (doc) => setNetSize(doc, net.name, value), "net-size"),
  );
  size.className = "netcard__size";
  size.placeholder = app.doc.defaults?.size || t("defaults.none");
  card.append(line(t("defaults.size", { unit }), size));
  const otherSizes = otherSizePins(app.doc, net).length;
  if (otherSizes) {
    card.append(
      line(
        t("nets.otherSizes", { n: otherSizes }),
        smallButton(t("nets.resetSize"), () =>
          app.store.edit((doc) => resetNetSize(doc, net.name), "net-size-reset"),
        ),
      ),
    );
  }
  if (overrides) {
    card.append(
      line(
        t("nets.overrides", { n: overrides }),
        smallButton(t("nets.reset"), () =>
          app.store.edit((doc) => void resetOverrides(doc, net.name), "net-reset"),
        ),
      ),
    );
  }

  if (pins.length > 1) {
    const actions = line(
      smallButton(t("nets.connect"), () => void connectNetFlow(app, net.name), {
        disabled: !open,
        tip: t(`nets.connect.tip.${net.join}`),
      }),
    );
    if (pins.some(isWired)) {
      actions.append(
        smallButton(t("nets.rewire"), () => void connectNetFlow(app, net.name, true), {
          tip: t("nets.rewire.tip"),
        }),
      );
    }
    if (canLine(net.name))
      actions.append(smallButton(t("nets.canBus"), () => openCanBusOfNet(app, net.name)));
    card.append(actions);
  }
  return card;
}

/** What the type of a net is when nobody chooses one: what its name says, if it says. */
const autoType = (app: AppContext, name: string): string => {
  const said = typeFromName(name);
  return said ? app.t("nets.typeAuto", { type: said }) : app.t("nets.typeNone");
};

/** The types of a net to pick from, the first one leaving it to the name. */
const typePicker = (
  app: AppContext,
  name: string,
  value: string,
  label: string,
  onPick: (value: string) => void,
): HTMLSelectElement =>
  select(
    [{ value: "", label: autoType(app, name) }, ...NET_TYPES.map((type) => ({ value: type, label: type }))],
    value,
    label,
    onPick,
  );

/** Makes every net with no type a SIGNAL, once the person has seen which they are and agreed. */
export async function makeUntypedSignal(app: AppContext): Promise<void> {
  const { t } = app;
  const names = netsWithoutType(app.doc).map((net) => net.name);
  if (!names.length) return;
  const named = names.slice(0, NAMED_AT_MOST).join(", ");
  const rest = names.length - NAMED_AT_MOST;
  const ok = await app.dialogs.confirm({
    title: t("dialog.untypedSignal.title"),
    body: t("dialog.untypedSignal.body", {
      list: rest > 0 ? t("dialog.untypedSignal.more", { list: named, n: rest }) : named,
    }),
    confirmLabel: t("nets.untypedSignal"),
  });
  if (!ok) return;
  app.store.edit((doc) => {
    // only those that were asked about: the drawing may have changed while the question was open
    for (const net of netsWithoutType(doc)) if (names.includes(net.name)) net.type = "SIGNAL";
  }, "net-type");
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("nets.intro");
  body.append(intro);

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = t("nets.newName");
  input.setAttribute("aria-label", t("nets.newName"));
  const create = (): void => {
    const name = input.value.trim();
    if (!name) return;
    if (findNet(app.doc, name)) {
      app.toast.error(t("toast.netName.taken", { name }));
      return;
    }
    const first = !app.doc.nets?.length;
    const type = asNetType(draft.type);
    const wanted = { ...draft, name };
    // taken before the edit, which draws the panel again and keeps what is typed
    input.value = "";
    draft = { name: "", type: "" };
    // the net just made has to be seen, whatever was being looked for
    query = "";
    app.store.edit((doc) => {
      addNet(doc, name);
      setNetType(doc, name, type);
      // with no Net column there would be nowhere to put a pin on the net just made
      if (first) {
        widenTables(doc, app.renderer, app.store.snapEnabled, () => addNetColumn(doc, t("table.head.net")));
      }
    }, "net-add");
    if (app.store.refused) {
      const field = document.querySelector<HTMLInputElement>("#nets-new");
      draft = wanted;
      if (field) field.value = wanted.name;
      refreshPanel(PANEL_ID);
      return;
    }
    document.getElementById("nets-new")?.focus();
    document
      .querySelector(`.netcard[aria-label="${CSS.escape(name)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  input.id = "nets-new";
  input.dataset["keep"] = "";
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") create();
  });
  input.value = draft.name;
  const picker = typePicker(app, draft.name, draft.type, t("nets.newType"), (value) => (draft.type = value));
  input.addEventListener("input", () => {
    draft.name = input.value;
    picker.options[0]!.text = autoType(app, draft.name);
  });
  body.append(line(input, smallButton(t("nets.add"), create)), line(t("nets.type"), picker));

  const unused = unusedNetNames(app.doc);
  if (unused.length) {
    body.append(
      line(
        t("nets.found", { list: unused.slice(0, 5).join(", ") + (unused.length > 5 ? ", …" : "") }),
        smallButton(t("nets.adopt"), () => app.store.edit(adoptNets, "net-adopt")),
      ),
    );
  }
  const without = tablesWithoutNet(app.doc);
  if (without && app.doc.nets?.length) {
    body.append(
      line(
        t("nets.noColumn", { n: without }),
        smallButton(t("nets.addColumn"), () => addNetColumns(app)),
      ),
    );
  }

  const untyped = netsWithoutType(app.doc);
  if (untyped.length) {
    body.append(
      line(
        t("nets.untyped", {
          n: untyped.length,
          list:
            untyped
              .slice(0, 4)
              .map((net) => net.name)
              .join(", ") + (untyped.length > 4 ? ", …" : ""),
        }),
        smallButton(t("nets.untypedSignal"), () => void makeUntypedSignal(app)),
      ),
    );
  }

  body.append(
    datalist(
      "nets-sizes",
      sizesFor(wireUnitOf(app.doc)).map((s) => s.label),
    ),
  );
  const graph = buildNetGraph(app.doc);
  const cards = new Map<string, HTMLElement>();
  for (const net of netsByName(app.doc)) {
    const state = netState(app.doc, net.name, graph);
    if (state) cards.set(net.name, renderNet(app, state, graph));
  }
  if (cards.size) body.append(searchField(app, body, cards), ...cards.values());
}

/** The box that leaves only the nets looked for. The cards are hidden and not drawn again, so typing goes on. */
function searchField(
  app: AppContext,
  body: HTMLElement,
  cards: ReadonlyMap<string, HTMLElement>,
): HTMLElement {
  const { t } = app;
  const input = document.createElement("input");
  input.type = "text";
  input.id = "nets-search";
  input.dataset["search"] = "";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = t("nets.search");
  input.setAttribute("aria-label", t("nets.search"));
  input.value = query;
  const none = document.createElement("p");
  none.className = "small muted";
  none.textContent = t("catalog.noMatch");

  const names = [...cards.keys()].map((name) => ({ name, detail: "" }));
  const filter = (): void => {
    const found = new Set(searchList(names, query).map(({ name }) => name));
    for (const [name, card] of cards) card.hidden = !found.has(name);
    none.hidden = found.size > 0;
  };
  input.addEventListener("input", () => {
    query = input.value;
    filter();
    body.scrollTop = 0;
  });
  filter();

  const field = document.createElement("div");
  field.className = "nets__search";
  field.append(input, none);
  return field;
}

export function openNets(app: AppContext): void {
  if (!isPanelOpen(PANEL_ID)) draft = { name: "", type: "" };
  openPanel({
    id: PANEL_ID,
    title: app.t("nets.title"),
    titleKey: "nets.title",
    width: 360,
    dock: "top-right",
    side: true,
    render: (body) => {
      body.classList.add("nets");
      render(app, body);
    },
  });
  followDocument(app, PANEL_ID);
  // left on the page, the first letters typed would be shortcuts: they name a net, or replace the last search
  const search = document.querySelector<HTMLInputElement>("#nets-search");
  if (query && search) {
    search.focus();
    search.select();
  } else {
    document.getElementById("nets-new")?.focus();
  }
}

/** The panel shows which net is lit, so it is drawn again when that changes, with that net in view. */
export function refreshNets(): void {
  if (!isPanelOpen(PANEL_ID)) return;
  refreshPanel(PANEL_ID);
  document.querySelector(".nets .netcard.is-lit")?.scrollIntoView({ block: "nearest" });
}

/** Opens the panel on one net, lit and ready for its type to be chosen, whatever was being searched for. */
export function showNet(app: AppContext, name: string): void {
  query = "";
  openNets(app);
  app.focusNet(name);
  const card = document.querySelector(`.netcard[aria-label="${CSS.escape(name)}"]`);
  card?.scrollIntoView({ block: "nearest" });
  card?.querySelector<HTMLElement>(`select[aria-label="${app.t("nets.type")}"]`)?.focus();
}
