/**
 * The small windows of a splice: which line it goes in, and then how far along
 * it is and what it connects to.
 */
import { freePins, type Line, type LineNode, type SpliceOutcome, type SpliceRefusal } from "@/core/cansplice";
import { cavityTables } from "@/core/cavity";
import { isSpliceNode, nodeDegree } from "@/core/doc";
import { mmText, parseCutLengthMm } from "@/core/length";
import { measureLine, placeOn, type SplicePlace, type Spot } from "@/core/lineplace";
import { swatch } from "./colorpicker";
import { datalist, iconButton, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import { div, words } from "./moduleWindow";
import type { AppContext } from "@/app/context";

/* ============================ which line ============================ */

/** A line as the list shows it. */
export interface ListedLine {
  /** the same for as long as it is the same wire, whatever things are called by then */
  key: string;
  line: Line;
  /** the net of a wire that is not of a bus */
  net: string;
  /** the net, or what the wire does; empty when nothing says either */
  name: string;
  colors: readonly string[];
  ends: string;
}

/**
 * Asks for one of several lines, as they are in the drawing at any time. None is picked
 * beforehand, so that Enter alone never answers.
 */
export function pickLine(
  app: AppContext,
  title: string,
  lines: () => readonly ListedLine[],
): Promise<ListedLine | null> {
  let chosen: ListedLine | null = null;
  let unfollow = (): void => {};
  return openDialog<ListedLine | null>({
    title,
    confirmLabel: app.t("dialog.cancel"),
    fillBody: (body, submit) => {
      const list = div("picker__list splice__lines");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", title);
      list.tabIndex = -1;
      let buttons: HTMLButtonElement[] = [];
      const buttonOf = (item: ListedLine): HTMLButtonElement => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "picker__item";
        button.append(...item.colors.map((color) => swatch(color, 22, 12)));
        if (item.name) button.append(words("span", "", item.name));
        const ends = document.createElement(item.name ? "small" : "span");
        ends.textContent = item.ends;
        button.append(ends);
        button.addEventListener("click", (ev) => {
          // the second click of two was meant for the menu that was here before
          if (ev.detail > 1) return;
          chosen = item;
          submit();
        });
        return button;
      };
      let keys: string[] = [];
      const draw = (): void => {
        const at = keys[buttons.findIndex((button) => button === document.activeElement)];
        const items = lines();
        keys = items.map((item) => item.key);
        buttons = items.map(buttonOf);
        list.replaceChildren(
          ...(buttons.length ? buttons : [words("p", "picker__empty", app.t("splice.none"))]),
        );
        if (at !== undefined) (buttons[keys.indexOf(at)] ?? list).focus();
      };
      list.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && ev.target === list) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        ev.preventDefault();
        const at = buttons.findIndex((button) => button === document.activeElement);
        const next = at < 0 ? (step > 0 ? 0 : -1) : (at + step) % buttons.length;
        buttons.at(next)?.focus();
      });
      draw();
      unfollow = app.store.on("doc", draw);
      body.append(list);
      return list;
    },
    // what was chosen is what the list showed then, and not when it was opened
    finish: (renew) => {
      if (chosen) renew();
      return true;
    },
    confirmValue: () => chosen,
    cancelValue: () => null,
  }).finally(() => unfollow());
}

/* ============================ where, and to what ============================ */

/** What a splice is put into, or the splice that is there. */
export interface SpliceSubject {
  title: string;
  /** what the free pins of a connector are found by; a bus finds them by their names */
  net: string;
  /** for a splice that is not there yet */
  line?: Line;
}

export interface SpliceQuestion {
  joints: readonly string[];
  /** where the line was clicked, for a splice that is not there yet */
  spot?: Spot;
  /** offers to go back to the list the line was picked from */
  listed?: boolean;
  /** what it is about in the drawing as it is now, and null once that is gone */
  now(): SpliceSubject | null;
  /** Makes the edit. `place` is null when the question did not ask for one. */
  make(nodes: readonly LineNode[], place: SplicePlace | null): SpliceOutcome;
}

export type SpliceAnswer = "back" | { outcome: SpliceOutcome; nodes: string[] } | null;

/** Says what is wrong with what was typed, at the field it is about. */
type Fail = (text: string, field?: HTMLInputElement) => null;

/**
 * Asks until what was answered is done or the window is closed. What cannot be
 * done is said in the window, which stays as it is with all that was typed.
 */
export async function askSplice(app: AppContext, question: SpliceQuestion): Promise<SpliceAnswer> {
  const { t } = app;
  const gone: SpliceAnswer = { outcome: { ok: false, reason: "gone" }, nodes: [] };
  const first = question.now();
  if (!first) return gone;
  let subject = first;
  const problem = words("p", "splice__problem", "");
  problem.setAttribute("role", "alert");
  let blamed: HTMLInputElement | undefined;
  const fail: Fail = (text, field) => {
    blamed?.removeAttribute("aria-invalid");
    problem.textContent = text;
    blamed = field;
    field?.setAttribute("aria-invalid", "true");
    field?.focus();
    return null;
  };
  const { spot } = question;
  const where = spot && subject.line ? placeFields(app, subject.line, spot, fail) : undefined;
  const rows = nodeRows(app, question.joints, subject.net, !!spot, fail);
  const refresh = (now: SpliceSubject): void => {
    subject = now;
    if (now.line) where?.refresh(now.line);
    rows.refresh(now.net);
  };
  let answer: SpliceAnswer = null;

  return openDialog<SpliceAnswer>({
    title: subject.title,
    confirmLabel: t("splice.save"),
    cancelLabel: t("dialog.cancel"),
    ...(question.listed ? { extra: [{ label: t("splice.back"), value: "back" as const }] } : {}),
    fillBody: (body) => {
      body.classList.add("nets");
      body.append(...(where?.els ?? []), ...rows.els, problem);
      // what was wrong is being put right
      body.addEventListener("input", () => fail(""));
      return where?.first ?? rows.first();
    },
    finish: (renew) => {
      fail("");
      const now = question.now();
      if (!now || (where && !where.there(now.line))) {
        answer = gone;
        return true;
      }
      if (now.title !== subject.title || now.net !== subject.net) {
        // it goes by another name or net than the window says, which is to be seen before it is saved
        renew(now.title);
        refresh(now);
        fail(t("splice.changed"));
        return false;
      }
      const place = where ? where.read() : null;
      if (where && !place) return false;
      const nodes = rows.read();
      if (!nodes) return false;
      const outcome = question.make(nodes, place);
      if (app.store.refused) {
        // somebody else was first, and it has been said: it can be tried again on the drawing as it is now
        const next = question.now() ?? subject;
        renew(next.title);
        refresh(next);
        return false;
      }
      if (!outcome.ok && outcome.reason !== "gone") {
        rows.refuse(outcome);
        return false;
      }
      answer = { outcome, nodes: [...new Set(nodes.map((node) => node.connector))] };
      return true;
    },
    confirmValue: () => answer,
    cancelValue: () => null,
  });
}

function textField(label?: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  if (label) input.setAttribute("aria-label", label);
  return input;
}

/* ---------------- how far along ---------------- */

interface PlaceFields {
  els: HTMLElement[];
  first: HTMLInputElement | null;
  /** whether the line still runs where it was clicked */
  there(line: Line | undefined): boolean;
  read(): SplicePlace | null;
  /** measures again, for a drawing that is another one by now */
  refresh(line: Line): void;
}

function placeFields(app: AppContext, start: Line, spot: Spot, fail: Fail): PlaceFields {
  const { t } = app;
  let line = start;
  const atClick = (): SplicePlace | null => placeOn(app.doc, line, spot, null);
  const there = (now: Line | undefined): boolean => !!now && placeOn(app.doc, now, spot, null) !== null;
  const { from, after, at } = measureLine(app.doc, line, spot);
  const measured = at !== null;
  if (!measured && (from === null || after === null))
    return {
      els: [words("p", "small", t("splice.atClick"))],
      first: null,
      there,
      read: atClick,
      refresh: (now) => void (line = now),
    };

  const field = (id: string): [HTMLElement, HTMLElement, HTMLInputElement] => {
    const input = textField();
    input.id = id;
    input.inputMode = "decimal";
    const caption = document.createElement("label");
    caption.htmlFor = id;
    return [div("splice__place", caption, input), caption, input];
  };
  const [distanceRow, distanceCaption, distance] = field("splice-distance");
  const [wholeRow, wholeCaption, whole] = field("splice-whole");
  const name = (): void => {
    const [a, b] = line.ends;
    distanceCaption.textContent = t("splice.distance", { name: a });
    wholeCaption.textContent = t("splice.whole", { a, b });
  };
  name();
  const textOf = (mm: number | null): string => (mm === null ? "" : mmText(mm));
  let shown = textOf(at);
  distance.value = shown;

  /** What is typed in a field, null when that is nothing and undefined when it is no length. */
  const lengthIn = (input: HTMLInputElement): number | null | undefined => {
    const text = input.value.trim();
    if (!text) return null;
    const mm = parseCutLengthMm(text);
    if (mm !== null) return mm;
    fail(t("splice.no.length", { text }), input);
    return undefined;
  };

  return {
    els: measured ? [distanceRow] : [distanceRow, wholeRow],
    first: distance,
    there,
    read: () => {
      // a distance nobody touched is that of the click, which is where it goes
      const typed = distance.value.trim() === shown ? null : lengthIn(distance);
      if (typed === undefined) return null;
      const total = measured ? null : lengthIn(whole);
      if (total === undefined) return null;
      const now = measureLine(app.doc, line, spot);
      const others = (now.from ?? 0) + (now.after ?? 0);
      if (total !== null && total <= others)
        return fail(t("splice.no.whole", { len: mmText(others) }), whole);
      const place = placeOn(app.doc, line, spot, typed, total);
      if (place) return place;
      const known = total ?? now.total;
      const [a, b] = line.ends;
      return fail(
        known === null
          ? t("splice.no.unmeasured", { name: a })
          : t("splice.no.place", { a, b, total: mmText(known) }),
        distance,
      );
    },
    refresh: (next) => {
      line = next;
      name();
      const now = textOf(measureLine(app.doc, line, spot).at);
      if (distance.value.trim() === shown) distance.value = now;
      shown = now;
    },
  };
}

/* ---------------- what it connects to ---------------- */

interface NodeRow {
  el: HTMLTableRowElement;
  connector: HTMLInputElement;
  stub: HTMLInputElement;
  /** by joint */
  pins: Map<string, HTMLInputElement>;
  /** the pins that were filled in here and not typed */
  filled: Map<string, string>;
  /** the stub that was typed, while the connector named takes none */
  keptStub: string;
}

const CONNECTORS = "splice-connectors";

const typedIn = (row: NodeRow): LineNode => ({
  connector: row.connector.value.trim(),
  pins: Object.fromEntries([...row.pins].map(([joint, input]) => [joint, input.value.trim()])),
  stub: row.stub.value.trim(),
});

const isEmpty = ({ connector, pins, stub }: LineNode): boolean =>
  !connector && !stub && Object.values(pins).every((pin) => !pin);

/** `optional` is for a splice that may be connected later. */
function nodeRows(
  app: AppContext,
  joints: readonly string[],
  startNet: string,
  optional: boolean,
  fail: Fail,
) {
  const { t } = app;
  let net = startNet;
  const pinLabel = (joint: string): string => t(joints.length > 1 ? `splice.pin${joint}` : "splice.pin");
  const rows: NodeRow[] = [];
  const body = document.createElement("tbody");
  const made = words("p", "small splice__made", "");
  made.setAttribute("role", "status");

  const nodeNames = (): Set<string> => new Set(app.doc.nodes.map((n) => n.name.trim()));
  const tellMade = (): void => {
    const drawn = nodeNames();
    const names = new Set(
      rows.map((row) => row.connector.value.trim()).filter((name) => name && !drawn.has(name)),
    );
    made.textContent = names.size ? t("splice.made", { names: [...names].join(", ") }) : "";
  };

  /** Offers the free pins of the connector, and never in place of one that was typed. */
  const fillPins = (row: NodeRow): void => {
    const name = row.connector.value.trim();
    const free = name ? freePins(app.doc, name, joints, net) : {};
    const others = rows.filter((it) => it !== row && it.connector.value.trim() === name);
    for (const [joint, input] of row.pins) {
      if (input.value.trim() && input.value !== row.filled.get(joint)) continue;
      const pin = free[joint] ?? "";
      const taken = others.some((it) => [...it.pins.values()].some((other) => other.value.trim() === pin));
      input.value = taken ? "" : pin;
      row.filled.set(joint, input.value);
    }
  };

  /**
   * A connector that has a branch is reached through the bundle. What is short enough to
   * be a stub would be far too short for its wire, so there is none to type.
   */
  const offerStub = (row: NodeRow): void => {
    const { connector, stub } = row;
    const node = app.doc.nodes.find((n) => n.name.trim() === connector.value.trim());
    const none = !!node && nodeDegree(app.doc, node.id) > 0;
    if (none === stub.disabled) return;
    // a name that is being typed can be that of another connector on the way
    if (none) row.keptStub = stub.value;
    stub.disabled = none;
    stub.value = none ? "" : row.keptStub;
    stub.placeholder = none ? t("splice.noStub") : "";
  };

  const add = (): NodeRow => {
    const cell = (child: HTMLElement): HTMLElement => {
      const td = document.createElement("td");
      td.append(child);
      return td;
    };
    const connector = textField(t("splice.goesTo"));
    connector.setAttribute("list", CONNECTORS);
    if (optional) connector.placeholder = t("splice.later");
    const stub = textField(t("splice.stub"));
    stub.inputMode = "decimal";
    const pins = new Map(joints.map((joint) => [joint, textField(pinLabel(joint))]));
    const el = document.createElement("tr");
    const row: NodeRow = { el, connector, stub, pins, filled: new Map(), keptStub: "" };
    connector.addEventListener("input", () => {
      fillPins(row);
      offerStub(row);
      tellMade();
    });
    const remove = iconButton("close", t("splice.remove"), () => {
      const at = rows.indexOf(row);
      rows.splice(at, 1);
      row.el.remove();
      fail("");
      // there is always one to type in
      (rows[at] ?? rows.at(-1) ?? add()).connector.focus();
      tellMade();
    });
    row.el.append(...[connector, stub, ...pins.values(), remove].map(cell));
    rows.push(row);
    body.append(row.el);
    return row;
  };
  add();

  const head = document.createElement("tr");
  const heading = (className: string, label: string): HTMLElement => {
    const th = document.createElement("th");
    th.className = className;
    th.textContent = label;
    return th;
  };
  head.append(
    heading("", t("splice.goesTo")),
    heading("splice__stub", t("splice.stub")),
    ...joints.map((joint) => heading("splice__pin", pinLabel(joint))),
    // the column of the remove buttons, which say what they do
    document.createElement("td"),
  );
  const thead = document.createElement("thead");
  thead.append(head);
  const table = document.createElement("table");
  table.className = "splice__nodes";
  table.append(thead, body);

  const splices = new Set(app.doc.nodes.filter(isSpliceNode).map((n) => n.name.trim()));
  const drawn = nodeNames();
  const names = cavityTables(app.doc)
    .map((ct) => ct.owner)
    .filter((name) => drawn.has(name) && !splices.has(name));

  return {
    els: [
      table,
      datalist(CONNECTORS, [...new Set(names)]),
      made,
      smallButton(t("splice.add"), () => add().connector.focus()),
    ],
    first: (): HTMLInputElement => rows[0]!.connector,

    /** for a drawing that is another one by now */
    refresh: (next: string): void => {
      net = next;
      rows.forEach(fillPins);
      rows.forEach(offerStub);
      tellMade();
    },

    /** What the rows say. One with nothing in it is not there. */
    read: (): LineNode[] | null => {
      const used = rows.filter((row) => !isEmpty(typedIn(row)));
      // a new splice may be connected later, and with an old one there is nothing else to do
      const wanting = used.length || optional ? used.find((row) => !row.connector.value.trim()) : rows[0];
      if (wanting) return fail(t("splice.no.connector"), wanting.connector);
      const taken = new Set<string>();
      for (const row of used) {
        const inputs = [...row.pins.values()].filter((input) => input.value.trim());
        const pinOf = (input: HTMLInputElement): string =>
          `${row.connector.value.trim()}.${input.value.trim()}`;
        const again = inputs.find((input) => taken.has(pinOf(input)));
        if (again) return fail(t("splice.no.twice", { pin: pinOf(again) }), again);
        for (const input of inputs) taken.add(pinOf(input));
      }
      return used.map(typedIn);
    },

    refuse: (no: SpliceRefusal): void => {
      const pin = "pin" in no ? no.pin : "";
      // of two rows with one pin it is the second that is too many
      const row = [...rows].reverse().find((it) => {
        const { connector, pins } = typedIn(it);
        return "pin" in no
          ? Object.values(pins).some((own) => `${connector}.${own}` === pin)
          : connector === no.connector;
      });
      const pins = [...(row?.pins.values() ?? [])];
      const field =
        no.reason === "stub"
          ? row?.stub
          : "pin" in no
            ? pins.find((input) => `${row!.connector.value.trim()}.${input.value.trim()}` === pin)
            : no.reason === "pins"
              ? (pins.find((input) => !input.value.trim()) ?? pins.at(-1))
              : row?.connector;
      const reason =
        no.reason === "stub" ? "length" : no.reason === "pins" && joints.length > 1 ? "pinPair" : no.reason;
      fail(
        t(`splice.no.${reason}`, {
          name: row?.connector.value.trim() ?? "",
          text: row?.stub.value.trim() ?? "",
          pin,
        }),
        field,
      );
    },
  };
}
