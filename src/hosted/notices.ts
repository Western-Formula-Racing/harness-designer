/**
 * What somebody has to know about their own work: an edit that was not applied,
 * an undo that could not be done, a project that is gone.
 *
 * Unlike a toast a notice stays until it is sent away, because it may come while
 * nobody is looking, and it keeps what was typed so that it is not lost with it.
 */
import type { Person } from "@/collab/types";
import { t } from "@/i18n";
import { iconButton, make, textButton } from "./parts";
import { nameOf } from "./words";

/** An edit that was dropped. `by` is null when nobody can be named. */
export interface NotApplied {
  by: Person | null;
  what: "changed" | "gone" | "moved" | "clash" | "server";
  /** readable, such as "C1.3" */
  places: readonly string[];
  /** what the person had typed */
  typed?: string;
}

export interface Notices {
  notApplied(refusal: NotApplied): void;
  /** something was typed that could not be written, as nothing can be just now */
  paused(typed: string): void;
  undoFailed(by: Person | null): void;
  redoFailed(by: Person | null): void;
  /** the project was deleted; the button leads to the Projects page */
  deleted(by: Person | null, back: () => void): void;
  /** for leaving the project */
  destroy(): void;
}

const PLACES = 4;
/** From this many on there is a button to send all of them away. */
const MANY = 3;

function placesText(places: readonly string[]): string {
  const real = places.filter((place) => place.trim());
  if (!real.length) return t("live.notice.this");
  const list = real.slice(0, PLACES).join(", ");
  return real.length > PLACES ? t("live.notice.placesMore", { list, n: real.length - PLACES }) : list;
}

/** `me` is the id of the person at this browser, who may have a second window open. */
export function createNotices(host: HTMLElement, me: string): Notices {
  const box = make("section", "notices");
  box.setAttribute("aria-label", t("live.notice.region"));
  const all = textButton("", () => clear(), "btn btn--outline btn--small notices__all");
  // the list is what is announced, and has to be in the page before anything is put into it
  const list = make("div", "notices__list");
  list.setAttribute("role", "log");
  list.setAttribute("aria-live", "polite");
  box.append(all, list);
  host.append(box);

  const refresh = (): void => {
    all.textContent = t("live.notice.dismissAll");
    all.hidden = list.children.length < MANY;
  };
  const clear = (): void => {
    list.replaceChildren();
    refresh();
  };
  refresh();

  /** The sentence for a person, for oneself in another window, and for nobody in particular. */
  const sentence = (key: string, by: Person | null, what = ""): string => {
    if (!by) return t(`${key}.unknown`, { what });
    return by.id === me ? t(`${key}.you`, { what }) : t(key, { name: nameOf(by), what });
  };

  function show(
    text: string,
    more: { typed?: string; action?: { label: string; run: () => void } } = {},
  ): void {
    const identity = JSON.stringify([text, more.typed ?? ""]);
    // the same thing tried again says the same: once is enough, at the end where the new ones are
    for (const old of [...list.children] as HTMLElement[]) if (old.dataset["says"] === identity) old.remove();

    const notice = make("div", "notice");
    notice.dataset["says"] = identity;
    const dismiss = (): void => {
      const next = (notice.nextElementSibling ?? notice.previousElementSibling) as HTMLElement | null;
      const held = notice.contains(document.activeElement);
      notice.remove();
      refresh();
      if (held) next?.querySelector<HTMLElement>(".notice__close")?.focus();
    };
    const main = make("div", "notice__main");
    main.append(make("p", "notice__text", text));
    if (more.typed) main.append(typedText(more.typed));
    const action = more.action;
    if (action) {
      const button = textButton(action.label, () => {
        dismiss();
        action.run();
      });
      button.classList.add("btn--small");
      main.append(button);
    }
    const close = iconButton("close", t("live.notice.dismiss"), dismiss);
    close.classList.add("notice__close");
    notice.append(main, close);
    notice.addEventListener("keydown", (ev) => {
      // a key pressed in here is not a shortcut of the drawing
      ev.stopPropagation();
      if (ev.key === "Escape") dismiss();
    });
    list.append(notice);
    refresh();
    list.scrollTop = list.scrollHeight;
  }

  return {
    notApplied: ({ by, what, places, typed }) =>
      show(sentence(`live.notice.${what}`, by, placesText(places)), { typed }),
    paused: (typed) => show(t("live.notice.paused"), { typed }),
    undoFailed: (by) => show(sentence("live.notice.undo", by)),
    redoFailed: (by) => show(sentence("live.notice.redo", by)),
    deleted: (by, back) =>
      show(sentence("live.notice.deleted", by), { action: { label: t("live.page.back"), run: back } }),
    destroy: () => box.remove(),
  };
}

/** What was typed, in a field: it can be marked and copied, also where the page may not use the clipboard. */
function typedText(typed: string): HTMLElement {
  const box = make("div", "notice__typed");
  const field = make("textarea", "notice__field");
  field.readOnly = true;
  field.value = typed;
  field.rows = Math.min(4, typed.split("\n").length);
  field.setAttribute("aria-label", t("live.notice.typed"));
  const copy = textButton(t("live.notice.copy"), () => void run(), "btn btn--outline btn--small");
  const answer = make("span", "live-note");
  answer.setAttribute("role", "status");
  const run = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(typed);
      answer.textContent = t("live.notice.copied");
    } catch {
      // there is no clipboard for a page on plain http
      field.focus();
      field.select();
      answer.textContent = t("live.notice.copyByHand");
    }
  };
  box.append(make("span", "notice__label", t("live.notice.typed")), field, copy, answer);
  return box;
}
