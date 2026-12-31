/** Small pieces the hosted screens share. What people wrote only ever gets in as text. */
import { LIMITS } from "@/collab/types";
import type { Person } from "@/collab/types";
import { t } from "@/i18n";
import { openDialog } from "@/ui/dialogs";
import { icon } from "@/ui/icons";
import { problemCode } from "./api";
import { nameOf, problemText } from "./words";

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function textButton(label: string, onClick: () => void, look = "btn btn--outline"): HTMLButtonElement {
  const el = make("button", look);
  el.type = "button";
  el.append(make("span", "", label));
  el.addEventListener("click", onClick);
  return el;
}

/** Two icons the editor has no use for, from the same set as `ui/icons`. */
const PATHS = {
  back: "M15 8a.5.5 0 0 0-.5-.5H2.707l3.147-3.146a.5.5 0 1 0-.708-.708l-4 4a.5.5 0 0 0 0 .708l4 4a.5.5 0 0 0 .708-.708L2.707 8.5H14.5A.5.5 0 0 0 15 8",
  more: "M9.5 13a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0m0-5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0m0-5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
} as const;

function drawn(name: keyof typeof PATHS): SVGSVGElement {
  const svg = icon("file");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.replaceChildren(path);
  return svg;
}

export function iconButton(
  name: keyof typeof PATHS | "close" | "revision",
  label: string,
  onClick: () => void,
): HTMLButtonElement {
  const el = make("button", "btn btn--icon");
  el.type = "button";
  el.setAttribute("aria-label", label);
  el.append(name === "back" || name === "more" ? drawn(name) : icon(name));
  el.addEventListener("click", onClick);
  return el;
}

/** First letters of the first and the last word, leaving out brackets and the like. */
export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .flatMap((word) => /[\p{L}\p{N}]/u.exec(word)?.[0] ?? [])
    .map((letter) => letter.toLocaleUpperCase());
  if (letters.length > 1) return letters[0]! + letters.at(-1)!;
  // by character, so that an emoji is not cut in two
  return letters[0] ?? Array.from(name.trim())[0] ?? "?";
}

/** The round mark of a person. `color` is 0 to 7, as the server gives them out, or null for plain. */
export function avatar(person: Person, color: number | null): HTMLElement {
  const known = color !== null && Number.isInteger(color) && color >= 0 && color < 8;
  const el = make("span", `avatar${known ? ` avatar--${color}` : ""}`, initials(nameOf(person)));
  el.setAttribute("aria-hidden", "true");
  return el;
}

/* ---------------- asking for a name ---------------- */

interface NameQuestion {
  title: string;
  label: string;
  value: string;
  confirm: string;
  /** a line under the field */
  note?: string;
  /** without a cancel button, for an answer that is needed; Escape still gives null */
  needed?: boolean;
}

function askOnce(question: NameQuestion, problem: string): Promise<string | null> {
  let input: HTMLInputElement | null = null;
  return openDialog<string | null>({
    title: question.title,
    confirmLabel: question.confirm,
    cancelLabel: question.needed ? undefined : t("dialog.cancel"),
    fillBody: (body) => {
      const field = make("div", "field");
      const label = make("label", "field__label", question.label);
      const control = make("input");
      control.type = "text";
      control.id = "live-name";
      label.htmlFor = control.id;
      control.value = question.value;
      control.maxLength = LIMITS.nameLength;
      control.autocomplete = "off";
      field.append(label, control);
      body.append(field);
      if (problem) {
        const line = make("p", "live-problem", problem);
        line.id = "live-name-problem";
        line.setAttribute("role", "alert");
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", line.id);
        body.append(line);
      }
      if (question.note) body.append(make("p", "live-note", question.note));
      input = control;
      return control;
    },
    confirmValue: () => input?.value ?? null,
    cancelValue: () => null,
  });
}

/**
 * Asks for a name and does something with it. When that fails the question comes
 * back with the reason and with what was typed, until it works or is cancelled,
 * which gives null. Being signed out is thrown: no other name would help.
 */
export async function askName<T>(
  question: NameQuestion,
  act: (name: string) => Promise<T>,
): Promise<T | null> {
  let problem = "";
  let value = question.value;
  for (;;) {
    const typed = await askOnce({ ...question, value }, problem);
    if (typed === null) return null;
    value = typed.trim();
    if (!value) {
      problem = t("live.problem.emptyName");
      continue;
    }
    try {
      return await act(value);
    } catch (error) {
      const code = problemCode(error);
      if (code === "signed-out") throw error;
      problem = problemText(code);
    }
  }
}

/** A name that still fits once `end` is behind it: a long one is cut, never the end. */
export function fitName(name: string, build: (name: string) => string): string {
  const over = build(name).length - LIMITS.nameLength;
  if (over <= 0) return build(name);
  const letters = Array.from(name);
  while (letters.length && build(letters.join("")).length > LIMITS.nameLength) letters.pop();
  return build(letters.join("").trimEnd());
}
