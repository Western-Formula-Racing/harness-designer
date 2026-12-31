/**
 * Shared floating menu, used both by right-clicking the sheet and by the
 * dropdown buttons in the top bar.
 *
 * At most one exists at a time: opening another closes the previous one, so no
 * orphan menus are left behind when moving from one button to the next.
 */
import { t } from "@/i18n";
import type { AppContext } from "@/app/context";
import { searchList } from "@/core/picksearch";
import type { Point, Selection } from "@/core/types";
import { forgetHold, hold } from "./holds";

export type MenuItem =
  | {
      label: string;
      run: () => void;
      danger?: boolean;
      disabled?: boolean;
      shortcut?: string;
      /** in a menu with a search, the name it is found by; one without is always shown */
      find?: string;
      /** another name it is found by, such as the net of a pin */
      findAlso?: string;
    }
  | { separator: true }
  | { header: string };

/** A search box over a long menu. It keeps what was typed in it, for the next time the menu is opened. */
export interface MenuSearch {
  query: string;
}

/** Contesto passato a chi aggiunge voci al menù contestuale (plugin). */
export interface MenuContext {
  target: Selection | null;
  world: Point;
  app: AppContext;
}

export type MenuContributor = (ctx: MenuContext) => MenuItem[];

/* ---------------- contribution registry ---------------- */

const contributors = new Set<MenuContributor>();

/**
 * Adds entries to the right-click menu. The returned function removes the
 * contribution, which is what lets a plugin disappear without reloading the
 * pagina.
 */
export function registerMenuContributor(fn: MenuContributor): () => void {
  contributors.add(fn);
  return () => {
    contributors.delete(fn);
  };
}

export function menuContributors(): MenuContributor[] {
  return [...contributors];
}

/* ---------------- state of the open menu ---------------- */

interface Entry {
  el: HTMLElement;
  run: () => void;
  /** missing in one that is not searched */
  find?: string;
  findAlso?: string;
}

let host: HTMLDivElement | null = null;
/** The search box, in a menu that has one. */
let searchBox: HTMLInputElement | null = null;
/** Only the entries that can really be picked: arrows skip headers and disabled items. */
let entries: Entry[] = [];
let activeIndex = -1;
/** The element that held focus before opening, to hand it back on close. */
let opener: HTMLElement | null = null;
/** The entries are about the drawing the menu was opened on, until the one that was picked has run. */
let letGo = (): void => {};

const isSeparator = (item: MenuItem): item is { separator: true } => "separator" in item;
const isHeader = (item: MenuItem): item is { header: string } => "header" in item;

export function isMenuOpen(): boolean {
  return host !== null;
}

export function closeMenu(): void {
  destroy(true);
}

/** Closes the menu with nothing picked in it. */
function dismiss(restoreFocus = true): void {
  destroy(restoreFocus);
  forgetHold();
}

function destroy(restoreFocus: boolean): void {
  if (!host) return;
  window.removeEventListener("pointerdown", onPointerDown, true);
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("wheel", onWheel, true);
  window.removeEventListener("blur", onWindowBlur);
  host.remove();
  host = null;
  searchBox = null;
  entries = [];
  activeIndex = -1;
  const previous = opener;
  opener = null;
  letGo();
  if (restoreFocus && previous && previous.isConnected) previous.focus({ preventScroll: true });
}

/**
 * Opens the menu at the given screen coordinates. The list is cleaned of
 * redundant separators, so whoever assembles the menu, plugins included, can
 * add them without worrying about duplicates or a trailing one.
 *
 * With a `search` there is a box to type in over the list, and with the list in
 * hand a letter goes to the next entry that starts with it. A menu opened on an
 * earlier search has it selected, so that typing or Backspace does away with it;
 * with nothing searched for, it is the list that has the keyboard.
 */
export function openMenu(x: number, y: number, items: MenuItem[], search?: MenuSearch): void {
  destroy(false);
  const list = tidy(items);
  if (!list.length) return;

  letGo = hold();
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", t("menu.aria"));
  menu.tabIndex = -1;

  const rows = document.createElement("div");
  drawRows(rows, list);
  if (search) menu.append(searchField(rows, list, search));
  menu.append(rows);

  document.body.append(menu);
  host = menu;
  place(x, y);
  if (search) {
    // as wide and as high up as with the whole list, or the box would move about under what is typed
    menu.style.minWidth = `${Math.ceil(menu.getBoundingClientRect().width)}px`;
    if (search.query) filterRows(rows, list, search.query);
  }

  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("wheel", onWheel, { capture: true, passive: true });
  window.addEventListener("blur", onWindowBlur);

  if (searchBox && search?.query) {
    searchBox.focus({ preventScroll: true });
    searchBox.select();
  } else {
    menu.focus({ preventScroll: true });
  }
}

/** Fills the menu with its rows, and starts the list of the ones that can be picked again. */
function drawRows(menu: HTMLElement, list: readonly MenuItem[]): void {
  menu.replaceChildren();
  entries = [];
  activeIndex = -1;
  let itemId = 0;
  for (const item of list) {
    if (isSeparator(item)) {
      const sep = document.createElement("div");
      sep.className = "menu__sep";
      sep.setAttribute("role", "separator");
      menu.append(sep);
      continue;
    }
    if (isHeader(item)) {
      const header = document.createElement("div");
      header.className = "menu__header";
      header.textContent = item.header;
      menu.append(header);
      continue;
    }

    const row = document.createElement("div");
    row.className = "menu__item" + (item.danger ? " menu__item--danger" : "");
    row.setAttribute("role", "menuitem");
    row.id = `menu-item-${itemId++}`;

    const label = document.createElement("span");
    label.textContent = item.label;
    row.append(label);

    if (item.shortcut) {
      const kbd = document.createElement("kbd");
      kbd.textContent = item.shortcut;
      row.append(kbd);
    }

    if (item.disabled) {
      row.setAttribute("aria-disabled", "true");
    } else {
      const entry: Entry = { el: row, run: item.run, find: item.find, findAlso: item.findAlso };
      const index = entries.length;
      entries.push(entry);
      row.addEventListener("click", () => activate(entry));
      row.addEventListener("pointermove", () => setActive(index));
    }
    menu.append(row);
  }
}

/* ---------------- searching ---------------- */

function searchField(rows: HTMLElement, list: readonly MenuItem[], search: MenuSearch): HTMLElement {
  const field = document.createElement("div");
  field.className = "menu__search";
  const input = document.createElement("input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = search.query;
  input.placeholder = t("menu.search");
  input.setAttribute("aria-label", t("catalog.search"));
  input.addEventListener("input", () => {
    search.query = input.value;
    filterRows(rows, list, input.value);
    if (host) host.scrollTop = 0;
  });
  field.append(input);
  searchBox = input;
  return field;
}

/** Leaves the entries that have what was typed, best first, and those that are not searched. */
function filterRows(rows: HTMLElement, list: readonly MenuItem[], query: string): void {
  host?.removeAttribute("aria-activedescendant");
  if (!query.trim()) {
    drawRows(rows, list);
    return;
  }
  const findable = (item: MenuItem): boolean => "find" in item && item.find !== undefined;
  const found = searchList(
    list.flatMap((item) =>
      "find" in item && item.find !== undefined
        ? [{ name: item.find, detail: "", words: item.findAlso ?? "", item }]
        : [],
    ),
    query,
  )
    // pin 24 on another net is not what "24V" is typed for
    .sort((a, b) => rank(a, query) - rank(b, query))
    .map(({ item }) => item);
  const first = list.findIndex(findable);
  const last = list.map(findable).lastIndexOf(true);
  // two lists under a heading each are searched as one, and what is found stands under neither
  const several = list.slice(first, last + 1).some((item) => !findable(item));
  const shown: MenuItem[] = found.length
    ? found
    : [{ label: t("catalog.noMatch"), disabled: true, run: () => {} }];
  drawRows(rows, [
    ...list.slice(0, first).filter((item) => !several || !isHeader(item)),
    ...shown,
    ...list.slice(last + 1),
  ]);
  // Enter takes the best match. With none, or one that cannot be picked, it must not take
  // the next thing there is: that may be another pin, or what empties the cell
  if (found[0] && !("disabled" in found[0] && found[0].disabled)) {
    setActive(entries.findIndex((entry) => entry.find !== undefined));
  }
}

/** The very name that was typed, then another name that starts with it, then the rest. */
function rank(item: { name: string; words: string }, query: string): number {
  const typed = query.trim().toLowerCase();
  if (item.name.trim().toLowerCase() === typed) return 0;
  return item.words.trim().toLowerCase().startsWith(typed) ? 1 : 2;
}

/** Goes to the next entry that starts with a letter, from the one in hand and round again. */
function jumpTo(letter: string): void {
  const begins = (name = ""): boolean => name.trim().toLowerCase().startsWith(letter.toLowerCase());
  const byName = entries.some((entry) => begins(entry.find));
  const starts = (entry: Entry | undefined): boolean =>
    !!entry && begins(byName ? entry.find : entry.findAlso);
  for (let step = 1; step <= entries.length; step++) {
    const index = (activeIndex + step + entries.length) % entries.length;
    if (!starts(entries[index])) continue;
    setActive(index);
    // at the top, with the others of the same letter under it
    const row = entries[index]!.el;
    if (host) host.scrollTop = row.offsetTop - (searchBox?.parentElement?.offsetHeight ?? 0);
    return;
  }
}

/** Toglie separatori iniziali, finali e ripetuti. */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (isSeparator(item)) {
      const last = out[out.length - 1];
      if (!last || isSeparator(last)) continue;
      out.push(item);
      continue;
    }
    out.push(item);
  }
  while (out.length) {
    const last = out[out.length - 1];
    if (last && isSeparator(last)) out.pop();
    else break;
  }
  return out;
}

/** Places the menu, keeping it inside the window edges. */
function place(x: number, y: number): void {
  if (!host) return;
  host.style.left = "0px";
  host.style.top = "0px";
  const r = host.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, window.innerWidth - r.width - 8));
  const top = Math.max(4, Math.min(y, window.innerHeight - r.height - 8));
  host.style.left = `${left}px`;
  host.style.top = `${top}px`;
}

function setActive(index: number): void {
  if (!host || !entries.length) return;
  const next = Math.max(0, Math.min(index, entries.length - 1));
  const previous = entries[activeIndex];
  if (previous) previous.el.classList.remove("is-active");
  activeIndex = next;
  const entry = entries[activeIndex];
  if (!entry) return;
  entry.el.classList.add("is-active");
  host.setAttribute("aria-activedescendant", entry.el.id);
  entry.el.scrollIntoView({ block: "nearest" });
}

function move(delta: number): void {
  if (!entries.length) return;
  if (activeIndex < 0) {
    setActive(delta > 0 ? 0 : entries.length - 1);
    return;
  }
  setActive((activeIndex + delta + entries.length) % entries.length);
}

/**
 * The action runs with the menu already closed: if it opens a dialog, focus is
 * free and no element is left hanging on screen.
 */
function activate(entry: Entry): void {
  closeMenu();
  try {
    entry.run();
  } catch (err) {
    console.error("[harness] a menu action failed", err);
  }
}

/* ---------------- automatic closing ---------------- */

function onPointerDown(ev: PointerEvent): void {
  if (!host) return;
  if (ev.target instanceof Node && host.contains(ev.target)) return;
  dismiss();
}

function onWheel(ev: WheelEvent): void {
  if (!host) return;
  // the wheel scrolls a long menu from inside; from outside it closes it
  if (ev.target instanceof Node && host.contains(ev.target)) return;
  dismiss();
}

function onWindowBlur(): void {
  dismiss(false);
}

/** The keys of a menu with a search box. True when there is nothing left to do with the key. */
function searchKey(ev: KeyboardEvent, box: HTMLInputElement): boolean {
  if (ev.isComposing) return true;
  const typing = document.activeElement === box;
  if (ev.key === "Tab") {
    stop(ev);
    if (typing) host?.focus({ preventScroll: true });
    else box.focus({ preventScroll: true });
    return true;
  }
  // what moves about the list does so from the box too; the rest is typed in it
  if (typing) return !["Escape", "ArrowDown", "ArrowUp", "Enter"].includes(ev.key);
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  if (ev.key === "/" || ev.key === "Backspace") {
    stop(ev);
    box.focus({ preventScroll: true });
    box.select();
    return true;
  }
  if (/^[\p{L}\p{N}]$/u.test(ev.key)) {
    stop(ev);
    jumpTo(ev.key);
    return true;
  }
  return false;
}

function onKeyDown(ev: KeyboardEvent): void {
  if (!host) return;
  if (searchBox && searchKey(ev, searchBox)) return;
  switch (ev.key) {
    case "Escape":
    case "Tab":
      stop(ev);
      dismiss();
      return;
    case "ArrowDown":
      stop(ev);
      move(1);
      return;
    case "ArrowUp":
      stop(ev);
      move(-1);
      return;
    case "Home":
      stop(ev);
      setActive(0);
      return;
    case "End":
      stop(ev);
      setActive(entries.length - 1);
      return;
    case "Enter":
    case " ": {
      stop(ev);
      const entry = entries[activeIndex];
      if (entry) activate(entry);
      return;
    }
    default:
      // any other key, modifiers alone aside, leaves the menu and lets the
      // event carry on, so the shortcut acts on a clean state
      if (!MODIFIER_KEYS.has(ev.key)) dismiss();
      return;
  }
}

const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "ContextMenu",
  "Dead",
]);

/** While the menu is open the keys are its own: app shortcuts must not fire. */
function stop(ev: KeyboardEvent): void {
  ev.preventDefault();
  ev.stopPropagation();
}
