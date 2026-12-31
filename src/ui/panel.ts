import { t } from "@/i18n";
import type { AppContext } from "@/app/context";
import { hold } from "./holds";
import { icon } from "./icons";

/**
 * Floating panels.
 *
 * They replace the sidebar for what cannot be edited straight on the drawing:
 * the check report, plugins, the guide. They are movable, non-modal windows
 * that stay open while work continues on the sheet, which is exactly why they
 * are not dialogs.
 *
 * Every panel has an id: reopening one refreshes the existing window instead of
 * piling up new ones, and the position the user chose is kept for the whole
 * session.
 */

/** Reasons for a change that moves things about and alters nothing a panel shows. */
const NOTHING_NEW: ReadonlySet<string> = new Set(["view", "selection", "tool", "move", "moved", "schematic"]);

interface OpenPanel {
  root: HTMLElement;
  body: HTMLElement;
  title: HTMLElement;
  onClose: (() => void) | undefined;
}

const panels = new Map<string, OpenPanel>();
/** Panels that belong at the side of the drawing, where there is room for one. */
const atSide = new Set<string>();
const titles = new Map<string, string>();
const positions = new Map<string, { x: number; y: number }>();
let host: HTMLElement | null = null;
let offsetSeed = 0;

export function initPanels(container: HTMLElement): void {
  host = container;
  container.addEventListener(
    "pointerdown",
    (ev) => {
      // a drop-down list is the browser's own, and swallows the release, and so
      // is the menu of the right button
      const list = ev.target instanceof Element && ev.target.closest("select");
      pressed = ev.button === 0 && !list;
      letGo();
      letGo = pressed ? hold() : (): void => {};
      if (list) fill(ev.target);
    },
    true,
  );
  container.addEventListener("input", (ev) => fill(ev.target), true);
  container.addEventListener("change", filled, true);
  container.addEventListener("focusout", filled, true);
  window.addEventListener("blur", release);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
}

export interface PanelOptions {
  id: string;
  title: string;
  /** key of the title, for a panel that stays open when the language changes */
  titleKey?: string;
  /** fills the body; called again on every refresh */
  render: (body: HTMLElement) => void;
  /** preferred width in pixels */
  width?: number;
  /** called once when the panel is closed, by whatever means */
  onClose?: () => void;
  /**
   * Where it first appears, unless it has been moved before: the middle of the
   * screen by default, or the top right for a panel that is used while looking
   * at the drawing and so must not sit on top of it.
   */
  dock?: "center" | "top-right";
  /** where on the screen it goes each time it is opened, for a panel about something that is there */
  at?: { x: number; y: number };
  /**
   * One of the lists kept beside the drawing: opening it closes the others,
   * which would lie exactly under it, unless they have been moved out of the way.
   */
  side?: boolean;
}

export function isPanelOpen(id: string): boolean {
  return panels.has(id);
}

export function closePanel(id: string): void {
  const panel = panels.get(id);
  if (!panel) return;
  panel.root.remove();
  filled();
  panels.delete(id);
  panel.onClose?.();
}

export function closeAllPanels(): void {
  for (const id of [...panels.keys()]) closePanel(id);
}

/** Redraws the contents of the open panels: language change, document edit. */
export function refreshPanels(): void {
  for (const id of panels.keys()) refreshPanel(id);
}

/**
 * Redraws one panel, and leaves whoever is using it where they were.
 *
 * The contents are built again from nothing, so the control in use is thrown
 * away with the rest: the new one standing in its place is given the focus, and
 * a field marked `data-keep` gets back what was being typed in it.
 */
export function refreshPanel(id: string): void {
  const panel = panels.get(id);
  const render = renderers.get(id);
  if (!panel || !render) return;
  // Clicking a button right after typing in a field fires the field's change
  // between the press and the release. Redrawn there and then, the button goes
  // from under the pointer and the click is lost, so it waits for the release.
  if (pressed) {
    waiting.add(id);
    return;
  }
  const titleKey = titles.get(id);
  if (titleKey) panel.title.textContent = t(titleKey);

  const active = document.activeElement;
  const held = active instanceof HTMLElement && panel.body.contains(active) ? signature(active) : null;
  const typed = new Map<string, string>();
  for (const el of panel.body.querySelectorAll<HTMLInputElement>("input[data-keep]"))
    typed.set(el.id, el.value);
  const scrolled = panel.body.scrollTop;

  panel.body.replaceChildren();
  filled();
  try {
    render(panel.body);
  } catch (err) {
    console.error(`[harness] panel "${id}" threw`, err);
  }

  for (const el of panel.body.querySelectorAll<HTMLInputElement>("input[data-keep]")) {
    el.value = typed.get(el.id) ?? "";
  }
  panel.body.scrollTop = scrolled;
  if (held === null) return;
  for (const el of panel.body.querySelectorAll<HTMLElement>("button, input, select")) {
    if (signature(el) !== held) continue;
    el.focus({ preventScroll: true });
    break;
  }
}

/** What a control is, said in a way that is the same for the one that replaces it. */
function signature(el: HTMLElement): string {
  const card = el.closest("section[aria-label]")?.getAttribute("aria-label") ?? "";
  const name = el.id || el.getAttribute("aria-label") || el.closest("label")?.textContent || el.textContent;
  return [card, el.tagName, name].join("|");
}

/** A pointer is down on a panel, and the panels that asked to be redrawn meanwhile. */
let pressed = false;
const waiting = new Set<string>();
/** What a panel shows is about the drawing as it was when the pointer went down on it. */
let letGo = (): void => {};

function release(): void {
  if (!pressed) return;
  pressed = false;
  letGo();
  // after the click, which comes right behind the release
  drawLater(waiting);
}

function drawLater(late: Set<string>): void {
  window.setTimeout(() => {
    const ids = [...late];
    late.clear();
    for (const id of ids) refreshPanel(id);
  }, 0);
}

/**
 * Lets go of the drawing as it was when a field of a panel that shows it began
 * to be filled in, or a list was opened. What is typed or picked goes to the net
 * or the cable that was there then. Null when nothing is being filled in.
 */
let filling: (() => void) | null = null;
/** The panels that others have changed meanwhile. */
const heldBack = new Set<string>();

function fill(field: EventTarget | null): void {
  if (filling || !(field instanceof HTMLElement)) return;
  // what is only looked for, and the name of something new, are about nothing in the drawing
  if (field.dataset["keep"] !== undefined || field.dataset["search"] !== undefined) return;
  if ([...following].some((id) => panels.get(id)?.body.contains(field))) filling = hold();
}

function filled(): void {
  if (!filling) return;
  filling();
  filling = null;
  if (heldBack.size) drawLater(heldBack);
}

const following = new Set<string>();

/** Redraws a panel whenever the drawing changes in a way it could show. */
export function followDocument(app: AppContext, id: string): void {
  if (following.has(id)) return;
  following.add(id);
  app.store.on("doc", ({ reason }) => {
    if (!isPanelOpen(id) || NOTHING_NEW.has(reason)) return;
    // a change that somebody else made does not take away the field that is being filled in here
    if (filling && reason === "outside") heldBack.add(id);
    else refreshPanel(id);
  });
}

const renderers = new Map<string, (body: HTMLElement) => void>();

/** Opens a panel, or brings it to the front and refreshes it if already open. */
export function openPanel(options: PanelOptions): void {
  if (!host) return;
  renderers.set(options.id, options.render);
  if (options.titleKey) titles.set(options.id, options.titleKey);
  if (options.side) {
    atSide.add(options.id);
    for (const other of [...panels.keys()]) {
      if (other !== options.id && atSide.has(other) && !positions.has(other)) closePanel(other);
    }
  }

  const existing = panels.get(options.id);
  if (existing) {
    existing.onClose = options.onClose;
    existing.title.textContent = options.title;
    existing.body.replaceChildren();
    options.render(existing.body);
    host.appendChild(existing.root); // in primo piano
    if (options.at) place(existing.root, options.at.x, options.at.y);
    return;
  }

  const root = document.createElement("section");
  root.className = "panel";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", options.title);
  if (options.width) root.style.width = `${options.width}px`;

  const header = document.createElement("header");
  header.className = "panel__head";

  const title = document.createElement("h2");
  title.className = "panel__title";
  title.textContent = options.title;

  const close = document.createElement("button");
  close.type = "button";
  close.className = "panel__close";
  close.appendChild(icon("close", 13));
  close.setAttribute("aria-label", t("panel.close"));
  close.dataset["tip"] = t("panel.close");
  close.addEventListener("click", () => closePanel(options.id));

  header.append(title, close);

  const body = document.createElement("div");
  body.className = "panel__body";
  options.render(body);

  root.append(header, body);
  host.appendChild(root);
  panels.set(options.id, { root, body, title, onClose: options.onClose });

  // position: the one chosen before, otherwise the centre of the screen, with
  // a small offset if another panel is already sitting there
  const saved = options.at ?? positions.get(options.id);
  const box = root.getBoundingClientRect();
  const shift = panels.size > 1 ? (offsetSeed % 4) * 26 : 0;
  offsetSeed++;
  const corner = options.dock === "top-right";
  const barBottom = document.querySelector("#topbar")?.getBoundingClientRect().bottom ?? 0;
  const startX =
    saved?.x ?? (corner ? window.innerWidth - box.width - 16 : (window.innerWidth - box.width) / 2 + shift);
  const startY = saved?.y ?? (corner ? barBottom + 12 : (window.innerHeight - box.height) / 2 + shift);
  place(root, startX, startY);

  makeDraggable(root, header, (x, y) => positions.set(options.id, { x, y }));

  root.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      closePanel(options.id);
    }
  });
}

function place(root: HTMLElement, x: number, y: number): void {
  const box = root.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - box.width - 8);
  const maxY = Math.max(8, window.innerHeight - box.height - 8);
  root.style.left = `${Math.min(Math.max(8, x), maxX)}px`;
  root.style.top = `${Math.min(Math.max(8, y), maxY)}px`;
}

/** Drag by the header: a panel must never cover what is being worked on. */
function makeDraggable(
  root: HTMLElement,
  handle: HTMLElement,
  onMoved: (x: number, y: number) => void,
): void {
  handle.addEventListener("pointerdown", (ev) => {
    if ((ev.target as HTMLElement).closest(".panel__close")) return;
    ev.preventDefault();
    const box = root.getBoundingClientRect();
    const dx = ev.clientX - box.left;
    const dy = ev.clientY - box.top;
    handle.setPointerCapture(ev.pointerId);

    const move = (e: PointerEvent): void => place(root, e.clientX - dx, e.clientY - dy);
    const stop = (): void => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      onMoved(Number.parseFloat(root.style.left), Number.parseFloat(root.style.top));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  });
}
