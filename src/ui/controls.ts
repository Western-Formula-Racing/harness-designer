/**
 * The controls the panels that list things are made of: a card for each thing,
 * with its name to edit, a few choices and what can be done with it.
 */
import { icon } from "./icons";
import { setTip } from "./tooltip";

export function smallButton(
  label: string,
  onClick: () => void,
  options: { disabled?: boolean; tip?: string } = {},
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn btn--small btn--outline";
  b.textContent = label;
  b.disabled = options.disabled ?? false;
  if (options.tip) setTip(b, options.tip);
  b.addEventListener("click", onClick);
  return b;
}

export function iconButton(name: string, tip: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn btn--icon btn--small";
  b.append(icon(name, 13));
  b.setAttribute("aria-label", tip);
  setTip(b, tip);
  b.addEventListener("click", onClick);
  return b;
}

export function nameField(
  value: string,
  label: string,
  commit: (value: string) => boolean,
): HTMLInputElement {
  const el = document.createElement("input");
  el.type = "text";
  el.value = value;
  el.autocomplete = "off";
  el.spellcheck = false;
  el.setAttribute("aria-label", label);
  el.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      el.blur();
    } else if (ev.key === "Escape") {
      ev.stopPropagation();
      el.value = value;
      el.blur();
    }
  });
  el.addEventListener("change", () => {
    if (el.value.trim() !== value && !commit(el.value)) el.value = value;
  });
  return el;
}

export function select(
  options: readonly { value: string; label: string }[],
  value: string,
  label: string,
  onChange: (value: string) => void,
): HTMLSelectElement {
  const el = document.createElement("select");
  el.setAttribute("aria-label", label);
  for (const o of options) el.append(new Option(o.label, o.value, false, o.value === value));
  el.addEventListener("change", () => onChange(el.value));
  return el;
}

export const line = (...children: (HTMLElement | string)[]): HTMLElement => {
  const div = document.createElement("div");
  div.className = "netcard__line";
  div.append(...children);
  return div;
};

export function datalist(id: string, values: readonly string[]): HTMLDataListElement {
  const el = document.createElement("datalist");
  el.id = id;
  for (const value of values) el.append(new Option(value, value));
  return el;
}

/** A text field with the usual values offered; committed when it is left or Enter is pressed. */
export function suggested(
  value: string,
  list: string,
  label: string,
  commit: (value: string) => void,
): HTMLInputElement {
  const el = document.createElement("input");
  el.type = "text";
  el.value = value;
  el.autocomplete = "off";
  el.spellcheck = false;
  el.setAttribute("list", list);
  el.setAttribute("aria-label", label);
  el.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") {
      ev.preventDefault();
      el.blur();
    }
  });
  el.addEventListener("change", () => commit(el.value.trim()));
  return el;
}
