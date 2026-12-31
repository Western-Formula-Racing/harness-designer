/**
 * The part of the top bar that belongs to an open project: the way back, its
 * name, whether the work is saved, and who else is here.
 */
import type { Presence } from "@/collab/types";
import { onLocaleChange, t } from "@/i18n";
import { openDialog } from "@/ui/dialogs";
import { setTip } from "@/ui/tooltip";
import { avatar, iconButton, make } from "./parts";
import { nameOf } from "./words";

/**
 * Whether the work is safe. There is no state to start from: whoever makes the
 * bar has to say one, so that "Saved" is never on the screen because nobody said
 * anything else.
 */
export type SaveState = "saved" | "saving" | "lost" | "signed-out" | "cannot-save" | "paused";

const STATE_KEYS: Record<SaveState, string> = {
  saved: "live.bar.saved",
  saving: "live.bar.saving",
  lost: "live.bar.lost",
  "signed-out": "live.bar.signedOut",
  "cannot-save": "live.bar.cannotSave",
  paused: "live.bar.paused",
};

const isFine = (state: SaveState): boolean => state === "saved" || state === "saving";

/** More than this fold into "+3". */
const SHOWN = 5;
/** On a phone, where the style sheet shows this many and the other count. */
const SHOWN_NARROW = 2;

export interface LiveBarOptions {
  name: string;
  state: SaveState;
  people: readonly Presence[];
  /** the id of the person at this browser */
  me: string;
  back(): void;
  versions(): void;
  /** whether the pointers of the others are wanted on this screen */
  pointersShown(): boolean;
  showPointers(on: boolean): void;
}

export interface LiveBar {
  /** put into the top bar again whenever that is rebuilt: it is one element for as long as the project is open */
  readonly element: HTMLElement;
  setName(name: string): void;
  setState(state: SaveState): void;
  setPeople(people: readonly Presence[]): void;
  destroy(): void;
}

interface Somebody {
  presence: Presence;
  windows: number;
}

/** One entry for each person, whoever sits here first and the others in the order they came. */
export function peopleHere(people: readonly Presence[], me: string): Somebody[] {
  const found = new Map<string, Somebody>();
  for (const presence of people) {
    const known = found.get(presence.person.id);
    if (known) known.windows++;
    else found.set(presence.person.id, { presence, windows: 1 });
  }
  const all = [...found.values()];
  const mine = (somebody: Somebody): boolean => somebody.presence.person.id === me;
  return [...all.filter(mine), ...all.filter((somebody) => !mine(somebody))];
}

/** What is drawn of them. Where they point is not, and that is what changes many times a second. */
const drawnOf = (people: readonly Presence[], me: string): string =>
  JSON.stringify(
    peopleHere(people, me).map(({ presence: { person, color }, windows }) => [
      person.id,
      person.name,
      color,
      windows,
    ]),
  );

export function createLiveBar(options: LiveBarOptions): LiveBar {
  let { name, state, people } = options;
  const { me } = options;

  const element = make("div", "livebar");
  const back = iconButton("back", "", options.back);
  const versions = iconButton("revision", "", options.versions);
  const text = make("div", "livebar__text");
  const title = make("span", "livebar__name");
  const status = make("span", "livebar__state");
  text.append(title, status);
  // read out only when it turns bad and when that is over: with every edit it would never be quiet
  const said = make("span", "sr-only");
  said.setAttribute("role", "status");
  const who = make("button", "livebar__people");
  who.type = "button";
  who.setAttribute("aria-haspopup", "dialog");
  who.addEventListener("click", () => void showPeople());
  element.append(back, text, versions, who, said);

  const label = ({ presence: { person } }: Somebody): string =>
    person.id === me ? t("live.people.you", { name: nameOf(person) }) : nameOf(person);

  const about = ({ presence, windows }: Somebody): string =>
    [
      t(presence.person.id === me ? "live.people.tip.you" : "live.people.tip.other"),
      ...(windows > 1 ? [t("live.people.windows", { n: windows })] : []),
    ].join(" · ");

  function drawState(): void {
    status.textContent = t(STATE_KEYS[state]);
    status.className = `livebar__state livebar__state--${state}`;
  }

  function drawPeople(): void {
    const here = peopleHere(people, me);
    who.hidden = here.length === 0;
    const marks = here.slice(0, SHOWN).map((somebody) => {
      const mark = avatar(somebody.presence.person, somebody.presence.color);
      // on two lines, as a bracket at the end of a single one is drawn as a key
      setTip(mark, `${nameOf(somebody.presence.person)}\n${about(somebody)}`);
      return mark;
    });
    for (const [shown, look] of [
      [SHOWN, ""],
      [SHOWN_NARROW, " livebar__rest"],
    ] as const) {
      const rest = here.slice(shown);
      if (!rest.length) continue;
      const more = make("span", `avatar avatar--more${look}`, `+${rest.length}`);
      setTip(more, `+${rest.length}\n${rest.map(label).join(", ")}`);
      marks.push(more);
    }
    who.replaceChildren(...marks);
    who.setAttribute("aria-label", t("live.people.label", { names: here.map(label).join(", ") }));
  }

  /** The same in a window, for the keyboard and for a finger, which get no tooltips. */
  function showPeople(): Promise<void> {
    return openDialog<void>({
      title: t("live.people.title"),
      confirmLabel: t("dialog.ok"),
      fillBody: (body) => {
        const list = make("ul", "people");
        for (const somebody of peopleHere(people, me)) {
          const row = make("li", "people__row");
          row.append(
            avatar(somebody.presence.person, somebody.presence.color),
            make("span", "people__name", label(somebody)),
          );
          if (somebody.windows > 1) {
            row.append(make("span", "live-note", t("live.people.windows", { n: somebody.windows })));
          }
          list.append(row);
        }
        const settings = make("div", "stack people__settings");
        settings.append(pointersSwitch());
        body.append(list, settings);
        return null;
      },
      confirmValue: () => undefined,
      cancelValue: () => undefined,
    });
  }

  /** Works at once, as the switches of the panels do. */
  function pointersSwitch(): HTMLElement {
    const button = make("button", "switch");
    button.type = "button";
    button.append(make("span", "switch__track"), make("span", "", t("live.people.pointers")));
    const draw = (): void => {
      const on = options.pointersShown();
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    };
    button.addEventListener("click", () => {
      options.showPointers(!options.pointersShown());
      draw();
    });
    draw();
    return button;
  }

  function drawAll(): void {
    title.textContent = name;
    setTip(title, `${name}\n${t("live.projects.title")}`);
    for (const [button, key] of [
      [back, "live.bar.back"],
      [versions, "live.bar.versions"],
    ] as const) {
      setTip(button, t(key));
      button.setAttribute("aria-label", t(key));
    }
    drawState();
    drawPeople();
  }

  const offLocale = onLocaleChange(drawAll);
  drawAll();
  if (!isFine(state)) said.textContent = t(STATE_KEYS[state]);

  return {
    element,
    setName: (next) => {
      name = next;
      drawAll();
    },
    setState: (next) => {
      if (next === state) return;
      const was = state;
      state = next;
      drawState();
      if (!isFine(next)) said.textContent = t(STATE_KEYS[next]);
      else if (!isFine(was)) said.textContent = t(STATE_KEYS[next]);
    },
    setPeople: (next) => {
      // a mark that is made anew loses its tooltip, and the click that was being made on it
      const same = drawnOf(next, me) === drawnOf(people, me);
      people = next;
      if (!same) drawPeople();
    },
    destroy: () => {
      offLocale();
      element.remove();
    },
  };
}
