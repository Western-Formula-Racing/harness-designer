/**
 * The defaults of the drawing, in a floating panel.
 *
 * Wire size, wire colour and termination: what every pin in use has, in every
 * table, where nothing else is written. Each can be left empty.
 */
import type { AppContext } from "@/app/context";
import { changeDefaults } from "@/core/filldefaults";
import { colorsOf } from "@/core/colors";
import { sizesFor, unitLabel, wireUnitOf } from "@/core/wiresize";
import { assignDefaultTermination } from "./catalog";
import { openColorPicker } from "./colorpicker";
import { datalist, suggested } from "./controls";
import { editDefaults } from "./separate";
import { followDocument, openPanel } from "./panel";

const PANEL_ID = "defaults";

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const text = document.createElement("span");
  text.className = "field__label";
  text.textContent = label;
  wrap.append(text, control);
  return wrap;
}

function small(label: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn btn--small btn--outline";
  b.textContent = label;
  b.disabled = disabled;
  b.addEventListener("click", onClick);
  return b;
}

/** A colour as the swatch the sheet would draw for it, with its name beside it. */
function colourChip(value: string, none: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "defaults__chip";
  const bands = colorsOf(value);
  if (bands) {
    const swatch = document.createElement("span");
    swatch.className = "defaults__swatch";
    swatch.style.background =
      bands.length > 1
        ? `linear-gradient(90deg, ${bands.map((c, i) => `${c} ${(i * 100) / bands.length}% ${((i + 1) * 100) / bands.length}%`).join(", ")})`
        : (bands[0] ?? "");
    chip.append(swatch);
  }
  chip.append(document.createTextNode(value || none));
  return chip;
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  body.replaceChildren();
  body.classList.add("defaults");
  const defaults = app.doc.defaults;
  const unit = wireUnitOf(app.doc);

  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("defaults.intro");
  body.append(intro);

  const set = (patch: Parameters<typeof changeDefaults>[1]): void => {
    editDefaults(app, (doc) => changeDefaults(doc, patch), "defaults");
  };

  body.append(
    datalist(
      "defaults-sizes",
      sizesFor(unit).map((s) => s.label),
    ),
    field(
      t("defaults.size", { unit: unitLabel(unit) }),
      suggested(
        defaults?.size ?? "",
        "defaults-sizes",
        t("defaults.size", { unit: unitLabel(unit) }),
        (size) => set({ size }),
      ),
    ),
  );

  const colour = document.createElement("div");
  colour.className = "stack";
  colour.append(
    colourChip(defaults?.color ?? "", t("defaults.none")),
    small(t("defaults.choose"), () =>
      openColorPicker({ value: defaults?.color ?? "", onPick: (color) => set({ color }) }),
    ),
    small(t("defaults.clear"), () => set({ color: "" }), !defaults?.color),
  );
  body.append(field(t("defaults.color"), colour));

  const contact = document.createElement("div");
  contact.className = "stack";
  const name = document.createElement("span");
  name.className = "defaults__chip";
  name.textContent = defaults?.termination || t("defaults.none");
  contact.append(
    name,
    small(t("defaults.choose"), () => void assignDefaultTermination(app)),
    small(t("defaults.clear"), () => set({ termination: "" }), !defaults?.termination),
  );
  body.append(field(t("defaults.termination"), contact));
}

export function openDefaults(app: AppContext): void {
  openPanel({
    id: PANEL_ID,
    title: app.t("defaults.title"),
    width: 340,
    render: (body) => render(app, body),
  });
  // the panel follows the drawing: a change of unit converts the size shown,
  // and an undo puts back what was there
  followDocument(app, PANEL_ID);
}
