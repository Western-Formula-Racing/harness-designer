/**
 * The drawing can be looked at, scrolled and zoomed, but not changed for now.
 *
 * What refuses the edits is the store. This is the half that can be seen: a line
 * that says why, and no menu or editor opening under the pointer for work that
 * would then be refused. An editor that is open already is left alone with what is
 * typed. Keys are not looked at: the table view hears them first.
 */
import { onLocaleChange, t } from "@/i18n";
import { make, textButton } from "./parts";

export type PauseReason = "lost" | "signed-out" | "cannot-save" | "deleted" | "outdated" | "broken";

const REASONS: Record<PauseReason, { text: string; action?: [string, "reload" | "back"] }> = {
  lost: { text: "live.paused.lost" },
  "signed-out": { text: "live.paused.signedOut", action: ["live.page.signIn", "reload"] },
  "cannot-save": { text: "live.paused.cannotSave" },
  deleted: { text: "live.paused.deleted", action: ["live.page.back", "back"] },
  outdated: { text: "live.paused.outdated", action: ["live.page.reload", "reload"] },
  broken: { text: "live.paused.broken", action: ["live.page.reload", "reload"] },
};

export interface PausedOptions {
  /** what holds the views of the drawing, `#views`; the line goes right above it */
  views: HTMLElement;
  reload(): void;
  back(): void;
  /** gives the person the drawing as it is on their screen, as a file */
  download(): void;
}

export interface Paused {
  /** `unsaved`: how many own edits the server has not confirmed. null ends the pause. */
  set(reason: PauseReason | null, unsaved?: number): void;
  /** points at the line, when something was tried that cannot be done now */
  remind(): void;
  destroy(): void;
}

/** The same as in `ui/interaction`, which opens the editor on the second of two presses. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 6;

const isField = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;

export function createPaused(options: PausedOptions): Paused {
  const { views } = options;
  let reason: PauseReason | null = null;
  let unsaved = 0;
  let last = { time: 0, x: 0, y: 0 };

  const line = make("div", "pausedline");
  line.hidden = true;
  const text = make("span", "pausedline__text");
  text.setAttribute("role", "status");
  const buttons = make("span", "pausedline__buttons");
  line.append(text, buttons);
  views.before(line);

  function draw(): void {
    line.hidden = !reason;
    if (!reason) {
      text.textContent = "";
      buttons.replaceChildren();
      return;
    }
    const { text: key, action } = REASONS[reason];
    const waiting = unsaved
      ? ` ${t(unsaved === 1 ? "live.paused.unsaved.one" : "live.paused.unsaved.other", { n: unsaved })}`
      : "";
    text.textContent = t(key) + waiting;
    const look = "btn btn--outline btn--small";
    buttons.replaceChildren(
      // where the way on leaves this page behind, what is not saved would go with it
      ...(unsaved && reason !== "lost"
        ? [textButton(t("live.paused.download"), options.download, look)]
        : []),
      ...(action ? [textButton(t(action[0]), options[action[1]], look)] : []),
    );
  }

  function remind(): void {
    if (!reason) return;
    line.classList.remove("is-reminding");
    // read, so that the animation starts over
    void line.offsetWidth;
    line.classList.add("is-reminding");
  }

  const stop = (ev: Event): void => {
    ev.preventDefault();
    ev.stopPropagation();
    remind();
  };
  const onMenu = (ev: Event): void => {
    if (reason && !isField(ev.target)) stop(ev);
  };
  const onDown = (ev: PointerEvent): void => {
    if (!reason || ev.button !== 0 || isField(ev.target)) return;
    const second =
      ev.timeStamp - last.time < DOUBLE_MS &&
      Math.abs(ev.clientX - last.x) < DOUBLE_PX &&
      Math.abs(ev.clientY - last.y) < DOUBLE_PX;
    last = { time: second ? 0 : ev.timeStamp, x: ev.clientX, y: ev.clientY };
    if (second) stop(ev);
  };
  const onDouble = (ev: Event): void => {
    if (reason && !isField(ev.target)) stop(ev);
  };
  // on the way down, before the views get to see them
  views.addEventListener("contextmenu", onMenu, true);
  views.addEventListener("pointerdown", onDown, true);
  views.addEventListener("dblclick", onDouble, true);
  const offLocale = onLocaleChange(draw);

  return {
    set: (next, count = 0) => {
      if (next === reason && count === unsaved) return;
      reason = next;
      unsaved = count;
      draw();
    },
    remind,
    destroy: () => {
      views.removeEventListener("contextmenu", onMenu, true);
      views.removeEventListener("pointerdown", onDown, true);
      views.removeEventListener("dblclick", onDouble, true);
      offLocale();
      line.remove();
    },
  };
}
