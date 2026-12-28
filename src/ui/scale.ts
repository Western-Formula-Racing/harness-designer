/**
 * The scale of the drawing, in a floating panel: whether branches are drawn as
 * long as they say, and how much a square of the grid stands for.
 */
import type { AppContext } from "@/app/context";
import { MAX_MM, MIN_MM, applyScale, scaleState, suggestScale } from "@/core/scale";
import type { ScaleState } from "@/core/scale";
import { syncTotals } from "@/core/totals";
import type { HarnessDoc } from "@/core/types";
import { followDocument, openPanel } from "./panel";
import { separateTables } from "./separate";

const PANEL_ID = "scale";
/** The values offered; any other can be typed. */
const USUAL = [10, 20, 25, 50, 100, 200, 250, 500];

/**
 * An edit that can change many lengths at once, as one undo step: the drawing is
 * laid out again, cleared of tables that met, and brought back into view.
 */
export function editLengths(app: AppContext, change: (doc: HarnessDoc) => void, reason: string): void {
  const changed = app.store.edit((doc) => {
    const was = new Map(doc.tables.map((table) => [table.id, `${table.x},${table.y}`]));
    change(doc);
    if (!doc.scale?.on) return;
    syncTotals(doc);
    applyScale(doc);
    // the tables went along with their connectors, and may have met on the way
    const carried = doc.tables.filter((table) => was.get(table.id) !== `${table.x},${table.y}`);
    separateTables(
      doc,
      app.renderer,
      app.store.snapEnabled,
      carried.map((table) => table.id),
    );
  }, reason);
  if (changed && app.doc.scale?.on) app.renderer.fitView();
}

/** Turns the scale on or off, or changes it. */
function setScale(app: AppContext, on: boolean, mmPerSquare: number): void {
  editLengths(app, (doc) => void (doc.scale = { on, mmPerSquare }), "scale");
}

/**
 * The switch in the bar: the first time, it picks a scale that keeps the drawing
 * about its size. Turning it on shows what it did; turning it off needs no saying.
 */
export function toggleScale(app: AppContext, show = true): void {
  const { scale } = app.doc;
  const on = !scale?.on;
  setScale(app, on, scale?.mmPerSquare ?? suggestScale(app.doc));
  if (on && show) openScale(app);
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  const { scale } = app.doc;
  const on = scale?.on === true;
  const value = scale?.mmPerSquare ?? suggestScale(app.doc);

  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("scale.intro");

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "switch" + (on ? " is-on" : "");
  toggle.setAttribute("aria-pressed", String(on));
  const track = document.createElement("span");
  track.className = "switch__track";
  toggle.append(track, document.createTextNode(t("scale.on")));
  toggle.addEventListener("click", () => setScale(app, !on, value));

  const field = document.createElement("label");
  field.className = "field";
  const label = document.createElement("span");
  label.className = "field__label";
  label.textContent = t("scale.square");
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.value = String(value);
  input.setAttribute("list", "scale-usual");
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") input.blur();
  });
  input.addEventListener("change", () => {
    const mm = Number(
      input.value
        .trim()
        .replace(/\s*mm$/i, "")
        .replace(",", "."),
    );
    if (!Number.isFinite(mm) || mm < MIN_MM || mm > MAX_MM) {
      app.toast.error(t("toast.scaleInvalid"));
      input.value = String(value);
      return;
    }
    setScale(app, on, mm);
  });
  const usual = document.createElement("datalist");
  usual.id = "scale-usual";
  for (const mm of USUAL) usual.append(new Option(String(mm), String(mm)));
  field.append(label, input, usual);
  body.append(intro, toggle, field);

  if (!on) return;
  const count: Record<ScaleState, number> = { true: 0, unknown: 0, short: 0, loop: 0 };
  for (const seg of app.doc.segments) count[scaleState(app.doc, seg)]++;
  for (const state of ["true", "unknown", "short", "loop"] as const) {
    if (!count[state]) continue;
    const row = document.createElement("p");
    row.className = "small";
    row.textContent = t(`scale.count.${state}`, { n: count[state] });
    body.append(row);
  }
}

export function openScale(app: AppContext): void {
  openPanel({
    id: PANEL_ID,
    title: app.t("scale.title"),
    titleKey: "scale.title",
    side: true,
    width: 320,
    dock: "top-right",
    render: (body) => render(app, body),
  });
  followDocument(app, PANEL_ID);
}
