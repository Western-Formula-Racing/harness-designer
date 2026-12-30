/**
 * Wire lengths by hand, in a floating panel: one line for the wires between two
 * places, because they are measured once and cut alike. The length typed there
 * is written at both ends of every one of them, and Enter goes on to the next.
 */
import type { AppContext } from "@/app/context";
import { formatLengthMm, parseLengthMm } from "@/core/length";
import { routeWires, type RoutedWire } from "@/core/routing";
import type { HarnessDoc } from "@/core/types";
import {
  addLengthColumn,
  countNoteLengths,
  lacksLengthColumn,
  lengthRuns,
  setWireLengths,
  takeNoteLengths,
  type LengthRun,
} from "@/core/wirelengths";
import { line, smallButton } from "./controls";
import { followDocument, openPanel, refreshPanel } from "./panel";
import { widenTables } from "./separate";

const PANEL_ID = "lengths";

/** What the panel shows now: kept while it is closed, as it is about how somebody works through the list. */
let onlyMissing = false;
let query = "";
const expanded = new Set<string>();

/** Inside an edit: every pin table gets somewhere to write a length. */
export function ensureLengthColumn(app: AppContext, doc: HarnessDoc): void {
  if (!lacksLengthColumn(doc)) return;
  widenTables(doc, app.renderer, app.store.snapEnabled, () =>
    addLengthColumn(doc, app.t("table.head.length")),
  );
}

type Ends = readonly [string, string];
const endsOf = (route: RoutedWire): Ends => [route.wire.from, route.wire.to];

/** Millimetres as the tables have them: a bare number, so that a column of them reads as one. */
const bare = (mm: number): string => String(Number(mm.toFixed(1)));

/** Writes one length on several wires as one undo step. False when the text is no length. */
function writeLength(app: AppContext, wires: readonly Ends[], typed: string): boolean {
  const text = typed.trim();
  const mm = parseLengthMm(text);
  if (text && mm === null) {
    app.toast.error(app.t("toast.lengthUnread", { text }));
    return false;
  }
  let written = 0;
  app.store.edit((doc) => {
    ensureLengthColumn(app, doc);
    written = setWireLengths(doc, wires, mm === null ? "" : bare(mm));
  }, "wire-length");
  if (!written) app.toast.error(app.t("toast.lengthNone"));
  return written > 0;
}

/** The field after or before one, wherever the panel was drawn again in between. */
function stepFrom(key: string, by: 1 | -1): (() => void) | null {
  const fields = (): HTMLInputElement[] => [
    ...document.querySelectorAll<HTMLInputElement>(".lengths input[data-length]"),
  ];
  const all = fields();
  const next = all[all.findIndex((el) => el.dataset["length"] === key) + by]?.dataset["length"];
  if (!next) return null;
  return () => {
    const field = fields().find((el) => el.dataset["length"] === next);
    field?.focus();
    field?.select();
  };
}

function lengthField(
  app: AppContext,
  key: string,
  label: string,
  wires: readonly Ends[],
  value: string,
  placeholder: string,
): HTMLInputElement {
  const el = document.createElement("input");
  el.type = "text";
  el.className = "lengths__value";
  el.dataset["length"] = key;
  el.autocomplete = "off";
  el.value = value;
  el.placeholder = placeholder;
  el.setAttribute("aria-label", label);
  let saved = value;
  const commit = (): boolean => {
    const typed = el.value.trim();
    if (typed === saved) return true;
    // told apart before it is written, as the field is thrown away then and says that it changed
    const before = saved;
    saved = typed;
    if (writeLength(app, wires, typed)) return true;
    el.value = saved = before;
    return false;
  };
  el.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      el.value = saved;
      el.blur();
      return;
    }
    const by = ev.key === "ArrowUp" || (ev.key === "Tab" && ev.shiftKey) ? -1 : 1;
    if (!["Enter", "Tab", "ArrowDown", "ArrowUp"].includes(ev.key)) return;
    // the panel is drawn again once a length is written, so the next field is told by name
    const step = stepFrom(key, by);
    if (ev.key !== "Tab" || step) ev.preventDefault();
    if (commit()) step?.();
  });
  el.addEventListener("change", () => void commit());
  return el;
}

/** In grey in a field nobody wrote in: what the branches measure, when they do. */
const computed = (mm: number | null): string => (mm === null ? "mm" : `(${bare(mm)})`);

function renderRun(app: AppContext, run: LengthRun): HTMLElement {
  const { t } = app;
  const [a, b] = run.ends;
  const name = `${a} → ${b}`;
  const key = run.ends.join("|");
  const card = document.createElement("section");
  card.className = "netcard lengths__run";
  card.setAttribute("aria-label", name);

  const title = document.createElement("span");
  title.className = "lengths__name";
  title.textContent = name;
  const count = document.createElement("button");
  count.type = "button";
  count.className = "btn btn--small";
  const open = expanded.has(key);
  count.textContent = `${t(run.wires.length === 1 ? "lengths.wire" : "lengths.wires", { n: run.wires.length })} ${open ? "▾" : "▸"}`;
  count.setAttribute("aria-expanded", String(open));
  count.tabIndex = -1;
  count.addEventListener("click", () => {
    if (open) expanded.delete(key);
    else expanded.add(key);
    refreshPanel(PANEL_ID);
  });
  const written = run.wires.every((route) => route.wire.lengthMm !== undefined);
  const hint = run.mixed
    ? t("lengths.mixed")
    : run.missing && run.missing < run.wires.length
      ? t("lengths.some", { n: run.missing })
      : computed(run.lengthMm);
  card.append(
    line(
      title,
      count,
      lengthField(
        app,
        key,
        t("lengths.field", { name }),
        run.wires.map(endsOf),
        written && run.lengthMm !== null ? bare(run.lengthMm) : "",
        hint,
      ),
    ),
  );
  if (!open) return card;
  for (const route of run.wires) {
    const { wire, lengthMm } = route;
    const what = document.createElement("span");
    what.className = "lengths__name small";
    what.textContent = [`${wire.from} → ${wire.to}`, wire.net ?? wire.func, wire.color]
      .filter(Boolean)
      .join(" · ");
    card.append(
      line(
        what,
        lengthField(
          app,
          `${wire.from}|${wire.to}`,
          t("lengths.field", { name: `${wire.from} → ${wire.to}` }),
          [endsOf(route)],
          wire.lengthMm === undefined ? "" : bare(wire.lengthMm),
          wire.lengthClash ? t("lengths.mixed") : computed(lengthMm),
        ),
      ),
    );
  }
  return card;
}

const matches = (run: LengthRun): boolean => {
  const text = query.trim().toLowerCase();
  return (
    !text ||
    run.wires.some(({ wire }) =>
      [wire.from, wire.to, wire.net ?? "", wire.func].some((v) => v.toLowerCase().includes(text)),
    )
  );
};

/** Moves the lengths kept under Notes to the column they belong in. */
function moveNotes(app: AppContext): void {
  let moved = 0;
  app.store.edit((doc) => {
    ensureLengthColumn(app, doc);
    moved = takeNoteLengths(doc);
  }, "wire-length");
  app.toast.show(app.t("toast.lengthNotes", { n: moved }));
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  const routes = routeWires(app.doc);
  const runs = lengthRuns(routes);
  const known = routes.filter((r) => r.lengthMm !== null);
  const total = known.reduce((sum, r) => sum + (r.lengthMm ?? 0), 0);

  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("lengths.intro");
  const status = document.createElement("p");
  status.className = "small";
  status.textContent = t("lengths.status", {
    n: known.length,
    all: routes.length,
    total: formatLengthMm(total) || "0 mm",
  });
  body.append(intro, status);

  const notes = countNoteLengths(app.doc);
  if (notes)
    body.append(
      line(
        t("lengths.inNotes", { n: notes }),
        smallButton(t("lengths.moveNotes"), () => moveNotes(app)),
      ),
    );

  const search = document.createElement("input");
  search.type = "text";
  search.id = "lengths-search";
  search.value = query;
  search.placeholder = t("lengths.search");
  search.setAttribute("aria-label", t("lengths.search"));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = onlyMissing;
  box.addEventListener("change", () => {
    onlyMissing = box.checked;
    refreshPanel(PANEL_ID);
  });
  const label = document.createElement("label");
  label.className = "cable__ground";
  label.append(box, document.createTextNode(t("lengths.onlyMissing")));
  const list = document.createElement("div");
  const fill = (): void => {
    const shown = runs.filter((run) => matches(run) && (!onlyMissing || run.missing > 0));
    list.replaceChildren(...shown.map((run) => renderRun(app, run)));
    if (shown.length) return;
    const none = document.createElement("p");
    none.className = "small muted";
    none.textContent = t(runs.length ? "lengths.noneLeft" : "lengths.noWires");
    list.append(none);
  };
  search.addEventListener("input", () => {
    query = search.value;
    fill();
  });
  body.append(line(search, label), list);
  fill();
}

export function openLengths(app: AppContext): void {
  openPanel({
    id: PANEL_ID,
    title: app.t("lengths.title"),
    titleKey: "lengths.title",
    side: true,
    width: 420,
    dock: "top-right",
    render: (body) => {
      body.classList.add("nets", "lengths");
      render(app, body);
    },
  });
  followDocument(app, PANEL_ID);
  document.querySelector<HTMLInputElement>(".lengths input[data-length]")?.focus();
}
