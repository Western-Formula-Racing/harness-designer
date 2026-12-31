import "./styles/app.css";

import { APP_VERSION } from "./app/version";
import type { AppContext, SidebarSection } from "./app/context";
import { page } from "./app/page";
import { Store } from "./core/store";
import { findTable } from "./core/doc";
import { tableColumns } from "./core/cavity";
import { findNet, rowNet } from "./core/nets";
import { sampleDoc } from "./core/sample";
import type { HarnessDoc, Issue, Point, Selection } from "./core/types";
import { detectLocale, getLocale, locales, onLocaleChange, setLocale, t } from "./i18n";
import { Renderer } from "./render/renderer";
import { SchematicRenderer } from "./render/schematic";
import { attachInteraction } from "./ui/interaction";
import { attachSchematicInteraction } from "./ui/schematic";
import { attachPinDrag, picksUpPin, tablePin } from "./ui/pindrag";
import type { PinSpot } from "./ui/pindrag";
import { pickSuggestion, suggestionAt } from "./ui/wiresuggest";
import { attachTableView, tableView } from "./ui/tableview";
import {
  initViewMode,
  onViewModeChange,
  setViewMode,
  showsBoard,
  showsSchematic,
  showsTables,
} from "./ui/viewmode";
import { closeMenu, openMenu } from "./ui/menu";
import { contextMenuItems } from "./ui/menus/dispatch";
import { schematicMenuItems } from "./ui/menus/schematic";
import { createCommandRegistry, registerBuiltinCommands } from "./ui/commands";
import { attachKeyboard } from "./ui/keyboard";
import { renderTopbar } from "./ui/topbar";
import { createDialogs } from "./ui/dialogs";
import { createToasts } from "./ui/toast";
import { renderReport } from "./ui/report";
import { renderPluginsPanel } from "./ui/pluginsPanel";
import { createPluginHost } from "./plugins/host";
import { builtinExporters } from "./io/exporters";
import { UNREADABLE_KEY, createAutosave } from "./io/autosave";
import { adoptAutosaveFrom, safeGet, safeRemove, safeSet } from "./io/storage";
import { announceDocSaved, watchOtherTabs } from "./io/tabs";
import { isConfig } from "./core/config";
import { readDocFile } from "./io/file";
import { createFileSession } from "./io/filesession";
import { closeAllPanels, initPanels, isPanelOpen, openPanel, refreshPanels } from "./ui/panel";
import { closeInlineEditor, initInlineEdit, isInlineEditing } from "./ui/inline-edit";
import { editOnSheet, editTargetFrom } from "./ui/sheet-edit";
import { collapse, expand } from "./ui/collapse";
import { movedLengthsMessage } from "./ui/lengths";
import { widenerFor } from "./ui/separate";
import { pickFrom } from "./ui/catalog";
import { askWireDetails } from "./ui/wireto";
import { pinAt, toggleFace, togglePictureOnly } from "./ui/connectortype";
import { TYPE_ROW } from "./render/tables";
import { openCableMenu } from "./ui/cables";
import { openPlugCheck } from "@/ui/plugCheck";
import { refreshNets } from "./ui/nets";
import { renderGuide } from "./ui/guide";
import { renderPluginGuide } from "./ui/pluginGuide";
import { initTheme, onThemeChange, resolvedTheme } from "./ui/theme";
import { initTooltips } from "./ui/tooltip";
import { setDrawingTheme } from "./render/palette";

/* ---------------- document elements ---------------- */

const need = <T extends Element>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`missing element in the document: ${selector}`);
  return node;
};

const svg = need<SVGSVGElement>("#svg");
const world = need<SVGGElement>("#world");
const views = need<HTMLElement>("#views");
const boardTag = need<HTMLElement>("#boardTag");
const schematicSvg = need<SVGSVGElement>("#schematicSvg");
const schematicWorld = need<SVGGElement>("#schematicWorld");
const schematicZoom = need<HTMLElement>("#schematicZoom");
const schematicTag = need<HTMLElement>("#schematicTag");
const topbarHost = need<HTMLElement>("#topbar");
const overlay = need<HTMLElement>("#overlay");
const panelHost = need<HTMLElement>("#panels");
const hint = need<HTMLElement>("#hint");
const zoomLabel = need<HTMLElement>("#zoomLabel");
const toastHost = need<HTMLElement>("#toasts");
const fileInput = need<HTMLInputElement>("#fileInput");
const csvInput = need<HTMLInputElement>("#csvInput");

/* ---------------- state and services ---------------- */

setLocale(detectLocale());
document.documentElement.lang = getLocale();
initTheme();
setDrawingTheme(resolvedTheme());
initTooltips();

const store = new Store();
const renderer = new Renderer({ store, t, svg, world, zoomLabel });
const schematic = new SchematicRenderer({
  store,
  t,
  svg: schematicSvg,
  world: schematicWorld,
  zoomLabel: schematicZoom,
});
// a drawing from before there were Length columns is given them as it is opened
store.setWidener(widenerFor(renderer, store));
const dialogs = createDialogs(t);
const toast = createToasts(toastHost);
const commands = createCommandRegistry();

initPanels(panelHost);
initInlineEdit({ host: overlay, renderer, store });
initViewMode(views);

/** Identifiers of the floating panels. */
const PANEL = { report: "report", plugins: "plugins", guide: "guide", pluginGuide: "plugin-guide" } as const;
let lastIssues: Issue[] | undefined;

const { project } = page;

/** The file and the browser copy of a drawing that is this person's alone; a project has neither. */
const own = project
  ? null
  : createFileSession({
      store,
      toast,
      dialogs,
      t,
      openWithoutLink: () => fileInput.click(),
      linkChanged: () => autosave?.save(),
      pickSave: async (names) => {
        const choice = await pickFrom(app, {
          title: t("saves.open"),
          items: names.map((name) => ({ key: name, name: name.replace(/\.json$/i, ""), detail: "" })),
          current: own?.name ?? "",
          clearable: false,
          newLabel: t("saves.elsewhere"),
        });
        if (choice?.type === "pick") return { name: choice.key };
        return choice?.type === "new" ? "elsewhere" : null;
      },
    });
const file = (project?.file ?? own)!;

const app: AppContext = {
  store,
  file,
  ...(project ? { project } : {}),
  renderer,
  schematic,
  t,
  locale: getLocale(),
  dialogs,
  toast,
  commands,
  plugins: undefined as never, // assigned right below: the host needs the context
  exporters: [...builtinExporters()],
  sidebarSections: [] as SidebarSection[],
  version: APP_VERSION,
  get focusedNet(): string | null {
    return schematic.net?.name ?? null;
  },
  focusNet(name: string | null): void {
    schematic.focusedWire = null;
    renderer.pin = null;
    lightNet(name);
    syncHighlight();
    schematic.requestRedraw();
  },
  get doc(): HarnessDoc {
    return store.doc;
  },
  refreshUi(): void {
    document.documentElement.lang = getLocale();
    app.locale = getLocale();
    hint.textContent = store.tool === "branch" ? t("hint.branch") : t("hint.select");
    // each view says which one it is, in the same place and the same shape:
    // side by side they are two halves of one interface, not two programs
    boardTag.textContent = t("board.title");
    schematicTag.textContent = t("schematic.title");
    renderTopbar(app, topbarHost);
    refreshPanels();
  },
  refreshProps(): void {
    // There is no properties panel any more: edits happen on the sheet. What
    // is left to refresh are the floating panels that happen to be open.
    refreshPanels();
  },
  showReport(issues?: Issue[]): void {
    lastIssues = issues;
    openPanel({
      id: PANEL.report,
      title: t("validate.title"),
      width: 330,
      render: (body) => renderReport(app, body, lastIssues),
    });
  },
  showPlugins(): void {
    openPanel({
      id: PANEL.plugins,
      title: t("plugins.title"),
      width: 340,
      render: (body) => {
        renderPluginsPanel(app, body);
        // sections registered by plugins used to live in the sidebar; they now
        // sit at the end of the panel, which is their natural home
        for (const section of app.sidebarSections) {
          try {
            section(body, store.selection, app);
          } catch (err) {
            console.error("[harness] a plugin panel section threw", err);
          }
        }
      },
    });
  },
  showProps(): void {
    // kept for plugin compatibility: closes whatever covers the sheet
    closeAllPanels();
  },
  showGuide(): void {
    openPanel({
      id: PANEL.guide,
      title: t("props.quickGuide"),
      width: 360,
      render: (body) => renderGuide(app, body),
    });
  },
  showPluginGuide(): void {
    openPanel({
      id: PANEL.pluginGuide,
      title: t("plugins.docsLink"),
      width: 460,
      render: (body) => renderPluginGuide(app, body),
    });
  },
  openFilePicker(): void {
    void file.open();
  },
  pickCsv(): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (value: string | null): void => {
        if (settled) return;
        settled = true;
        csvInput.value = "";
        csvInput.onchange = null;
        csvInput.oncancel = null;
        window.removeEventListener("focus", onWindowFocus);
        resolve(value);
      };
      // if the user dismisses the picker without choosing, `change` never
      // fires, and without this way out the promise would hang forever
      const onWindowFocus = (): void => {
        window.setTimeout(() => {
          if (!csvInput.files?.length) done(null);
        }, 400);
      };
      csvInput.oncancel = () => done(null);
      csvInput.onchange = () => {
        const file = csvInput.files?.[0];
        if (!file) return done(null);
        file
          .text()
          .then((text) => done(text))
          .catch(() => done(null));
      };
      window.addEventListener("focus", onWindowFocus);
      csvInput.click();
    });
  },
};

const builtinPlugin = (name: string): string =>
  new URL(`${import.meta.env.BASE_URL}plugins/${name}`, document.baseURI).href;

app.plugins = createPluginHost({
  getApp: () => app,
  builtins: [
    { kind: "builtin", value: builtinPlugin("metraggi.js") },
    { kind: "builtin", value: builtinPlugin("connettore-tondo.js") },
  ],
  // a plugin acts as whoever loads it, which in a project is on everybody's drawing
  builtinsOnly: project !== undefined,
});

/* ---------------- autosave ---------------- */

let storageWarned = false;

const autosave =
  own &&
  createAutosave({
    storage: { get: safeGet, set: safeSet, remove: safeRemove },
    doc: () => store.doc,
    link: () => own.link(),
    safe: () => own.safe(),
    // the other tabs share the same storage, so they have to be told the
    // latest autosave is no longer theirs
    onSaved: announceDocSaved,
    onFailed: (result) => {
      if (storageWarned) return;
      storageWarned = true;
      toast.error(t(result === "quota" ? "toast.storageFull" : "toast.storageOff"));
    },
  });

if (own && autosave) {
  store.setPersister(() => {
    // the file on disk, when one is linked, is where the work really lives; the
    // browser's own copy below stays as the safety net for a drawing with no file
    own.queueAutosave();
    autosave.queue();
  });

  // a page that is closed or put away may never get to the end of the delay
  window.addEventListener("pagehide", () => autosave.flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") autosave.flush();
  });
}

/* ---------------- event wiring ---------------- */

/* ---------------- the two views ---------------- */

/**
 * Views waiting to be fitted to what they are showing.
 *
 * Neither can be fitted while it is hidden (a view with no size on screen has
 * no ratio to fit to), so a fit asked for while a view is away waits until it
 * is shown. Both come round again whenever a different drawing is loaded.
 */
let boardToFit = true;
let schematicToFit = true;

const drawViews = (): void => {
  if (showsBoard()) renderer.requestRedraw();
  if (showsSchematic()) schematic.requestRedraw();
  tableView()?.requestRedraw();
};

/**
 * The sheet answering the schematic: the branches a wire picked over there
 * runs through, and the connectors at its two ends.
 */
const syncHighlight = (): void => {
  const lit = schematic.boardHighlight();
  renderer.highlight = lit.nodes.size || lit.segments.size ? lit : null;
  renderer.requestRedraw();
};

/** Lights a net in both views at once, or puts out the one that is lit. */
const lightNet = (name: string | null): void => {
  const lit = name ? schematic.netHighlight(name) : null;
  if (!lit && !schematic.net) return;
  schematic.net = lit;
  renderer.net = lit;
  drawViews();
  refreshNets();
};

/** Fits each view the first moment it is both waiting for it and on screen. */
const fitViewsIfNeeded = (): void => {
  if (boardToFit && showsBoard()) {
    boardToFit = false;
    renderer.fitView();
  }
  if (schematicToFit && showsSchematic()) {
    schematicToFit = false;
    schematic.fitView();
  }
};

store.on("doc", ({ reason }) => {
  // Only the board uses the store viewport. The schematic handles its own navigation.
  if (reason === "view") {
    if (showsBoard()) renderer.requestRedraw();
    return;
  }
  // Defer wire routing until a drag finishes.
  if (reason !== "selection" && reason !== "tool" && reason !== "move") {
    schematic.invalidate();
    // what is lit is worked out from the drawing, which has just changed
    if (schematic.net) {
      const lit = schematic.netHighlight(schematic.net.name);
      schematic.net = lit;
      renderer.net = lit;
    }
    const { pin } = renderer;
    if (pin && !pinAt(findTable(store.doc, pin.table), { pin: pin.cavity })) renderer.pin = null;
  }
  drawViews();
  // the check report goes stale the moment the drawing changes
  if (isPanelOpen(PANEL.report)) lastIssues = undefined;
});
/** aborted when another drawing is loaded, which what was said about the last one is not true of */
let opened = new AbortController();
store.on("load", ({ reason, lengths, stuck }) => {
  opened.abort();
  opened = new AbortController();
  if (lengths) {
    toast.show(movedLengthsMessage(t, lengths, stuck), { duration: 15000, signal: opened.signal });
  }
  closeInlineEditor();
  schematic.invalidate();
  schematic.focusedWire = null;
  schematic.net = null;
  renderer.net = null;
  renderer.pin = null;
  renderer.highlight = null;
  // a reload is the same drawing, a little different: the view stays where it is
  if (reason !== "reload") {
    boardToFit = true;
    schematicToFit = true;
    requestAnimationFrame(fitViewsIfNeeded);
  }
  tableView()?.requestRedraw();
  refreshPanels();
});
// picking something on the sheet is a different question from the wire in hand:
// two answers lit at once in both views would be two, not one
store.on("selection", ({ selection }) => {
  if (!selection || !schematic.focusedWire) return;
  schematic.focusedWire = null;
  schematic.requestRedraw();
  syncHighlight();
});

onViewModeChange(() => {
  closeInlineEditor();
  // what is picked on a sheet that has gone from the screen is not what Delete is pressed for
  if (showsTables()) store.select(null);
  app.refreshUi();
  // a view that was hidden has no size, so nothing could be drawn or fitted to
  // it while it was away: both happen the moment it comes back
  requestAnimationFrame(() => {
    drawViews();
    fitViewsIfNeeded();
  });
});
store.on("tool", ({ tool }) => {
  hint.textContent = tool === "branch" ? t("hint.branch") : t("hint.select");
});

onLocaleChange(() => {
  app.refreshUi();
  // the schematic writes the words it is given, so a change of language is a
  // change to what is drawn on it
  schematic.requestRedraw();
  tableView()?.requestRedraw();
});
// the sheet follows the theme: light paper by day, dark sheet by night
onThemeChange(() => {
  setDrawingTheme(resolvedTheme());
  drawViews();
});

/* ---------------- interaction and commands ---------------- */

registerBuiltinCommands(app);

/**
 * When a table or the picture in it was last opened or closed. That may move the
 * table, so the second press of a double click on the arrow can land on
 * something else, which nobody asked to edit.
 */
let toggledAt = -Infinity;
const AFTER_TOGGLE_MS = 500;

attachTableView(app, need<HTMLElement>("#tableView"));
attachKeyboard(app);
const sheetPin = (el: Element): PinSpot | null => tablePin(app, el);
/** The pin of a row of a box in the schematic. */
const schematicPin = (el: Element): PinSpot | null => {
  const row = el.closest<SVGElement>('[data-sch="pin"]');
  const box = row && schematic.model().byName.get(row.dataset["id"] ?? "");
  const pin = box?.pins[Number(row?.dataset["pin"])]?.cavity;
  return row && box?.tableId && pin ? { table: box.tableId, pin, shownBy: [row] } : null;
};
attachPinDrag(app, svg, { spotOf: sheetPin, enabled: () => store.tool === "select" });
attachPinDrag(app, schematicSvg, { spotOf: schematicPin });
attachInteraction({
  picksUpPin: (target) => target instanceof Element && picksUpPin(app, sheetPin(target)),
  store,
  renderer,
  svg,
  hint,
  t,
  notify: (message: string) => toast.show(message),
  // clicking the name of a net in a pin-out lights that net, and so does a pin in
  // the picture of a connector; anywhere else puts it out
  onPick: (target, ev) => {
    const offer = suggestionAt(ev.target);
    if (offer) {
      toggledAt = ev.timeStamp;
      pickSuggestion(app, offer);
      return;
    }
    // the tag of a folded table opens it
    const tag = (ev.target as Element | null)?.closest<SVGElement>("[data-tag]")?.dataset["tag"];
    if (tag) {
      toggledAt = ev.timeStamp;
      expand(app, tag);
      return;
    }
    const warned = (ev.target as Element | null)?.closest<SVGElement>("[data-plugwarn]");
    if (warned) {
      toggledAt = ev.timeStamp;
      openPlugCheck(app, warned.dataset["plugwarn"]!, { x: ev.clientX + 16, y: ev.clientY + 16 });
      return;
    }
    const hit = target?.type === "table" ? editTargetFrom(ev.target as Element | null) : null;
    const table = hit ? findTable(store.doc, hit.selection.id) : undefined;
    if (hit?.toggle && table) {
      toggledAt = ev.timeStamp;
      if (hit.toggle === "face") toggleFace(app, table.id);
      else if (hit.toggle === "view") togglePictureOnly(app, table.id);
      else collapse(app, table.id);
      return;
    }
    const row = hit?.row !== undefined && hit.row >= 0 ? table?.rows[hit.row] : undefined;
    const col = table ? tableColumns(table).net : undefined;
    const pin = table && hit ? pinAt(table, hit) : undefined;
    const net =
      hit?.pin !== undefined && pin
        ? pin.net
        : row && col !== undefined && hit?.col === col
          ? rowNet(row, col)
          : "";
    // the net is what was picked and not its table, which Delete would act on
    if (net && findNet(store.doc, net)) store.select(null);
    app.focusNet(net || null);
    // the row and its pin in the picture answer each other
    if (table && pin) {
      renderer.pin = { table: table.id, cavity: pin.cavity };
      renderer.requestRedraw();
    }
  },
  onContextMenu: (target: Selection | null, world_: Point, ev: MouseEvent) => {
    const hit = editTargetFrom(ev.target as Element | null);
    const table = hit?.pin !== undefined ? findTable(store.doc, hit.selection.id) : undefined;
    const pin = table && hit ? pinAt(table, hit) : undefined;
    // a pin in the picture stands for its row; the Type line is not a cell
    const cell = pin
      ? { row: pin.row }
      : hit?.row !== undefined && hit.row !== TYPE_ROW && hit.col !== undefined
        ? { row: hit.row, col: hit.col }
        : undefined;
    openMenu(ev.clientX, ev.clientY, contextMenuItems(app, target, world_, cell));
  },
  onEdit: (ev: MouseEvent) => {
    if (ev.timeStamp - toggledAt < AFTER_TOGGLE_MS) return;
    const world_ = renderer.screenToWorld(ev);
    // The first click selects and redraws the sheet, so by the second one the
    // element under the pointer is a different object and the double click
    // bubbles to the SVG. In that case the selection just made is the one that
    // counts, with the cell worked out from the point.
    const hit =
      editTargetFrom(ev.target as Element | null) ??
      (store.selection ? { selection: store.selection } : null);
    if (hit) editOnSheet(app, { ...hit, world: world_ });
  },
});

attachSchematicInteraction({
  picksUpPin: (target) => target instanceof Element && picksUpPin(app, schematicPin(target)),
  store,
  schematic,
  svg: schematicSvg,
  // a wire is picked to see where it goes, and on a net that is the whole net
  onFocusChange: () => {
    renderer.pin = null;
    const wire = schematic.model().wires.find((w) => w.id === schematic.focusedWire);
    lightNet(wire?.net || null);
    syncHighlight();
  },
  menuFor: (target) => schematicMenuItems(app, target),
  onCable: (wire, at) => openCableMenu(app, at, [wire.fromLabel, wire.toLabel], wire.cable),
  notify: (message, kind) => (kind === "error" ? toast.error(message) : toast.show(message)),
  askDetails: (conflict, splice) => askWireDetails(app, conflict, splice),
  onReveal: (selection) => {
    // asking where a connector is on the sheet, from a view the sheet may not
    // even be next to: it is brought out first, then centred once it has a size
    if (!showsBoard()) setViewMode("split");
    requestAnimationFrame(() => {
      const box = renderer.entityBBox(selection);
      if (box) renderer.centerOn(box);
    });
  },
});

fileInput.addEventListener("change", () => {
  const picked = fileInput.files?.[0];
  fileInput.value = "";
  if (!picked || !own) return;
  readDocFile(picked)
    .then((parsed) => {
      if (isConfig(parsed)) throw new Error(t("config.notDrawing"));
      // this route cannot give back a file to write to: nothing stays linked
      own.detach();
      // normalizeDoc takes any structure, so an incomplete document can no
      // longer leave the application in an unrecoverable state
      // the fit is the business of the load listener, which knows which of the
      // two views is on screen and can fit one that is not yet
      store.load(parsed, { reason: "open" });
      own.openedAs(picked.name);
      toast.show(t("toast.opened"));
    })
    .catch((err: unknown) => {
      void dialogs.alert({
        title: t("topbar.open"),
        body: t("dialog.invalidFile", { error: err instanceof Error ? err.message : String(err) }),
      });
    });
});

// the view fits the container again whenever the window is resized
window.addEventListener("resize", () => drawViews());
window.addEventListener("blur", () => closeMenu());
// an edit in progress must not stay hanging over a sheet that is changing
window.addEventListener("wheel", () => closeInlineEditor(), { passive: true });

/* ---------------- multiple tabs ---------------- */

if (own) watchOtherTabs(() => toast.show(t("toast.otherTab")));

/* ---------------- startup ---------------- */

if (own && autosave) {
  // a drawing left open under a key another build used is carried over rather
  // than silently abandoned
  adoptAutosaveFrom(["harness.doc.v2", "harnessDoc"]);
  const restored = autosave.restore();
  // the sample is nobody's work: like the Sample command, it starts clean
  if (!restored.doc) own.detach();
  store.load(restored.doc ?? sampleDoc(t), { reason: "init" });
  if (restored.unreadable) toast.error(t("toast.autosaveUnreadable", { key: UNREADABLE_KEY }));
  void own.restore(restored.link, restored.safe);
}
project?.open(store);
app.refreshUi();
project?.attach(app);
requestAnimationFrame(fitViewsIfNeeded);

void app.plugins.loadAll().then(() => app.refreshUi());

/* ---------------- funzionamento offline ---------------- */

/**
 * Offers the update once one is ready and waiting.
 *
 * The service worker deliberately does not take over by itself: a tab must not
 * change version under someone in the middle of drawing. The cost of that is
 * that an update sits there in silence, and the only way to reach it is to
 * close every tab of the site, which nobody does, because nobody was told.
 * So it says so, and the reload happens when the offer is accepted.
 */
function offerUpdate(registration: ServiceWorkerRegistration): void {
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloading) return;
    reloading = false;
    location.reload();
  });

  const ready = (waiting: ServiceWorker | null): void => {
    // no controller yet means this is the first visit, not an update: there is
    // nothing to replace and nothing worth interrupting anyone about
    if (!waiting || !navigator.serviceWorker.controller) return;
    toast.show(t("toast.updateReady"), {
      duration: 0,
      action: {
        label: t("toast.updateReload"),
        run: () => {
          reloading = true;
          waiting.postMessage({ type: "SKIP_WAITING" });
        },
      },
    });
  };

  ready(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed") ready(registration.waiting);
    });
  });
}

// opened from file:// (the single-file copy) there is nothing to cache, and
// service workers are not even allowed on that protocol
if (own && "serviceWorker" in navigator && import.meta.env.PROD && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(new URL("sw.js", document.baseURI).href)
      .then(offerUpdate)
      .catch(() => {
        // a missing service worker does not affect use while online
      });
  });
}

// the web app manifest only makes sense when served from a site
if (location.protocol === "file:") {
  document.querySelector('link[rel="manifest"]')?.remove();
}

// handy for console diagnostics and for in-browser integration tests
Object.defineProperty(window, "harness", {
  value: { app, store, renderer, t, locales, isInlineEditing },
  writable: false,
});
