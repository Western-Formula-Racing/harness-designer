/**
 * The Projects page: what there is, who has it open, and everything that is done
 * with a project from outside it.
 *
 * The list is read again every 20 s. A row is an element for as long as its
 * project is there and is changed in place, so a click or the keyboard focus is
 * never lost to a refresh, and nothing at all moves while a menu or a dialog is
 * open over it.
 */
import type { Json, Key, Me, Person, ProjectList, ProjectSummary } from "@/collab/types";
import type { DialogsApi } from "@/app/context";
import { getLocale, localeName, locales, onLocaleChange, setLocale, t } from "@/i18n";
import { isDialogOpen } from "@/ui/dialogs";
import { icon } from "@/ui/icons";
import { isMenuOpen, openMenu } from "@/ui/menu";
import type { MenuItem } from "@/ui/menu";
import { THEMES, getTheme, setTheme } from "@/ui/theme";
import { setTip } from "@/ui/tooltip";
import { problemCode } from "./api";
import type { HostedApi } from "./api";
import { changeName } from "./name";
import { statePage } from "./page";
import type { PageActions } from "./page";
import { askName, avatar, fitName, iconButton, make, textButton } from "./parts";
import { showVersions } from "./versions";
import { ago, nameOf, namesOf, problemText } from "./words";

const REFRESH_MS = 20_000;
/** How soon to look again when a menu or a dialog was in the way. */
const BUSY_MS = 1000;
const AVATARS = 4;

export interface ProjectsOptions {
  me: Me;
  dialogs: DialogsApi;
  open(project: ProjectSummary): void;
  /** the pieces of an empty drawing, for a new project */
  blank(): [Key, Json][];
  /** reads a drawing from a file; throws with a readable message when it is not one */
  readFile(file: File): Promise<{ name: string; state: [Key, Json][] }>;
  /** gives the person a drawing as a file */
  saveFile(name: string, state: [Key, Json][]): void | Promise<void>;
  /** loads the page again, which leads to the sign-in */
  reload(): void;
}

export interface ProjectsPage {
  /** takes the page away and stops reading the list */
  close(): void;
}

/** The address of a project, so that it can be opened in a tab of its own or sent to somebody. */
export const projectAddress = (id: string): string => `/p/${encodeURIComponent(id)}`;

/** A row of either list, and how to bring it up to date. */
interface Row {
  el: HTMLElement;
  update(project: ProjectSummary): void;
}

export function showProjects(host: HTMLElement, api: HostedApi, options: ProjectsOptions): ProjectsPage {
  let me = options.me;
  let list: ProjectList | null = null;
  /** why the list could not be read the last time */
  let trouble: "offline" | "signed-out" | null = null;
  let closed = false;
  let timer: number | undefined;
  /** goes up with every read and every change, so an answer from before a change is not shown after it */
  let turn = 0;
  let working = false;
  let deletedOpen = false;
  const rows = new Map<string, Row>();

  const pageActions: PageActions = {
    retry: () => void refresh(),
    back: () => void refresh(),
    reload: () => options.reload(),
  };

  /* ---------------- the frame ---------------- */

  const page = make("div", "projects");
  const bar = make("header", "topbar");
  const body = make("main", "projects__body");
  const inner = make("div", "projects__inner");
  body.append(inner);
  page.append(bar, body);

  const heading = make("h1", "projects__title");
  const intro = make("p", "projects__intro");
  const buttons = make("div", "projects__buttons");
  const top = make("div", "projects__top");
  const words = make("div");
  words.append(heading, intro);
  top.append(words, buttons);

  /** What is being done, and what came of it. In the page from the start, or it would not be read out. */
  const status = make("p", "projects__status");
  status.setAttribute("role", "status");
  const stale = make("div", "projects__stale");
  stale.setAttribute("role", "alert");
  const content = make("div", "projects__content");
  inner.append(top, status, stale, content);

  const picker = make("input");
  picker.type = "file";
  picker.accept = ".json,application/json";
  picker.hidden = true;
  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    // so that the same file can be picked again
    picker.value = "";
    if (file) void importFile(file);
  });
  page.append(picker);

  const live = make("ul", "projects__list");
  const deletedList = make("ul", "projects__list");
  const deletedBox = make("details", "projects__deleted");
  const deletedTitle = make("summary", "projects__deletedtitle");
  deletedBox.append(deletedTitle, deletedList);
  deletedBox.addEventListener("toggle", () => {
    deletedOpen = deletedBox.open;
  });

  const under = (el: HTMLElement, items: MenuItem[]): void => {
    const box = el.getBoundingClientRect();
    openMenu(box.left, box.bottom + 6, items);
  };

  function drawFrame(): void {
    heading.textContent = t("live.projects.title");
    intro.textContent = t("live.projects.intro");
    buttons.replaceChildren(
      textButton(t("live.projects.import"), () => picker.click()),
      textButton(t("live.projects.new"), () => void create(), "btn btn--primary"),
    );

    const brand = make("div", "brand");
    const mark = make("span", "brand__mark");
    mark.append(icon("wire", 17));
    brand.append(mark, make("span", "brand__name", t("app.name")));

    const person = make("button", "btn projects__me");
    person.type = "button";
    const tip = t("live.projects.you", { name: nameOf(me.person) });
    person.setAttribute("aria-label", tip);
    person.append(avatar(me.person, null), make("span", "projects__myname", nameOf(me.person)));
    person.addEventListener("click", () => void rename(person));

    const theme = make("button", "btn btn--icon");
    theme.type = "button";
    const chosen = getTheme();
    theme.append(icon(chosen === "light" ? "sun" : chosen === "dark" ? "moon" : "auto"));
    setTip(theme, t("theme.tip"));
    theme.setAttribute("aria-label", t("theme.tip"));
    theme.setAttribute("aria-haspopup", "menu");
    theme.addEventListener("click", () =>
      under(
        theme,
        THEMES.map((value) => ({
          label: `${getTheme() === value ? "●" : "○"} ${t(`theme.${value}`)}`,
          run: () => {
            setTheme(value);
            drawFrame();
          },
        })),
      ),
    );

    const language = make("button", "btn btn--icon");
    language.type = "button";
    language.append(icon("language"));
    setTip(language, t("topbar.language.tip"));
    language.setAttribute("aria-label", t("topbar.language.tip"));
    language.setAttribute("aria-haspopup", "menu");
    language.addEventListener("click", () =>
      under(
        language,
        locales().map((value) => ({
          label: `${getLocale() === value ? "●" : "○"} ${localeName(value)}`,
          run: () => setLocale(value),
        })),
      ),
    );

    bar.replaceChildren(brand, make("div", "navspacer"), person, theme, language);
  }

  /* ---------------- what is said ---------------- */

  function say(text: string, bad = false): void {
    status.textContent = text;
    status.classList.toggle("is-bad", bad);
  }

  /** Does one thing at a time, says what it is, and says what went wrong. */
  async function work(doing: string, act: () => Promise<string>, problem = problemText): Promise<void> {
    if (working) return;
    setWorking(true);
    say(doing);
    try {
      say(await act());
    } catch (error) {
      const code = problemCode(error);
      if (code === "signed-out") signedOut();
      else say(problem(code), true);
    }
    setWorking(false);
    void refresh();
  }

  /** The same for what starts with a dialog, which shows its own problems. */
  async function ask(act: () => Promise<unknown>): Promise<void> {
    if (working) return;
    say("");
    try {
      await act();
    } catch (error) {
      if (problemCode(error) === "signed-out") signedOut();
      else say(problemText(problemCode(error)), true);
    }
    void refresh();
  }

  function setWorking(on: boolean): void {
    working = on;
    page.setAttribute("aria-busy", String(on));
  }

  function signedOut(): void {
    say("");
    trouble = "signed-out";
    draw();
  }

  /** While a dialog is closed and its answer is on the way. */
  async function during<T>(doing: string, act: () => Promise<T>): Promise<T> {
    setWorking(true);
    say(doing);
    try {
      return await act();
    } finally {
      say("");
      setWorking(false);
    }
  }

  /* ---------------- what can be done ---------------- */

  const create = (): Promise<void> =>
    ask(async () => {
      const made = await askName(
        {
          title: t("live.projects.new"),
          label: t("live.dialog.projectName"),
          value: "",
          confirm: t("live.dialog.create"),
        },
        (name) => during(t("live.busy.create"), () => api.create({ name, state: options.blank() })),
      );
      if (made) enter(made);
    });

  async function importFile(file: File): Promise<void> {
    if (working) return;
    let read: { name: string; state: [Key, Json][] };
    try {
      read = await during(t("live.busy.read"), () => options.readFile(file));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      say(t("live.problem.file", { name: file.name, error: why }), true);
      return;
    }
    await ask(async () => {
      const made = await askName(
        {
          title: t("live.dialog.import.title"),
          label: t("live.dialog.projectName"),
          value: fitName(read.name, (name) => name),
          confirm: t("live.dialog.import"),
        },
        (name) => during(t("live.busy.create"), () => api.create({ name, state: read.state })),
      );
      if (made) enter(made);
    });
  }

  const renameProject = (project: ProjectSummary): Promise<void> =>
    ask(() =>
      askName(
        {
          title: t("live.dialog.rename.title"),
          label: t("live.dialog.projectName"),
          value: project.name,
          confirm: t("live.dialog.rename"),
        },
        async (name) => {
          if (name !== project.name) {
            await during(t("live.busy.rename"), () => api.rename(project.id, name));
          }
          return name;
        },
      ),
    );

  const copyProject = (project: ProjectSummary): Promise<void> =>
    ask(async () => {
      const made = await askName(
        {
          title: t("live.dialog.copy.title"),
          label: t("live.dialog.projectName"),
          value: fitName(project.name, (name) => t("live.dialog.copyName", { name })),
          confirm: t("live.dialog.copy"),
        },
        (name) => during(t("live.busy.copy"), () => api.copy(project.id, { name })),
      );
      if (made) say(t("live.done.copied", { name: made.name }));
    });

  const download = (project: ProjectSummary): Promise<void> =>
    work(t("live.busy.download"), async () => {
      const { name, state } = await api.state(project.id);
      await options.saveFile(name, state);
      return "";
    });

  async function remove(project: ProjectSummary): Promise<void> {
    const others = project.open.filter((person) => person.id !== me.person.id);
    const sure = await options.dialogs.confirm({
      title: t("live.dialog.delete.title", { name: project.name }),
      body: [
        t("live.dialog.delete.body"),
        ...(others.length ? [t("live.dialog.delete.open", { names: namesOf(others) })] : []),
      ].join("\n\n"),
      confirmLabel: t("live.dialog.delete"),
      danger: true,
      cautious: true,
    });
    if (!sure) return;
    await work(t("live.busy.delete"), async () => {
      await api.remove(project.id);
      return t("live.done.deleted", { name: project.name });
    });
  }

  const restore = (project: ProjectSummary): Promise<void> =>
    work(
      t("live.busy.restore"),
      async () => {
        await api.restore(project.id);
        return t("live.done.restored", { name: project.name });
      },
      (code) =>
        code === "name-taken" ? t("live.problem.restoreTaken", { name: project.name }) : problemText(code),
    );

  async function rename(button: HTMLElement): Promise<void> {
    await ask(async () => {
      me = await changeName(api, me);
    });
    if (closed) return;
    const held = document.activeElement === button;
    drawFrame();
    if (held) bar.querySelector<HTMLElement>(".projects__me")?.focus();
  }

  const enter = (project: ProjectSummary): void => {
    if (!closed) options.open(project);
  };

  const versions = (project: ProjectSummary): Promise<void> =>
    ask(async () => {
      const copy = await showVersions(api, project);
      if (copy) enter(copy);
    });

  const actions = (project: ProjectSummary): MenuItem[] => {
    const whole = !project.damaged;
    const item = (key: string, run: () => void): MenuItem => ({ label: t(key), run, disabled: !whole });
    return [
      item("live.projects.open", () => enter(project)),
      { separator: true },
      item("live.projects.rename", () => void renameProject(project)),
      item("live.projects.copy", () => void copyProject(project)),
      item("live.projects.download", () => void download(project)),
      item("live.projects.versions", () => void versions(project)),
      { separator: true },
      { label: t("live.projects.delete"), run: () => void remove(project), danger: true },
    ];
  };

  /* ---------------- the rows ---------------- */

  function projectRow(first: ProjectSummary): Row {
    let project = first;
    const el = make("li", "project");
    const text = make("div", "project__text");
    const line = make("div", "project__line");
    const name = make("a", "project__name");
    name.addEventListener("click", (ev) => {
      // with a modifier the browser opens it in a tab of its own
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      if (!project.damaged) enter(project);
    });
    const damaged = make("span", "chip chip--error");
    const about = make("p", "project__about");
    line.append(name, damaged);
    text.append(line, about);
    const people = make("div", "project__people");
    const more = iconButton("more", "", () => under(more, actions(project)));
    more.classList.add("project__more");
    more.setAttribute("aria-haspopup", "menu");
    el.append(text, people, more);

    const update = (next: ProjectSummary): void => {
      project = next;
      name.textContent = next.name;
      if (next.damaged) name.removeAttribute("href");
      else name.setAttribute("href", projectAddress(next.id));
      el.classList.toggle("is-damaged", next.damaged === true);
      damaged.hidden = !next.damaged;
      damaged.textContent = t("live.projects.damaged");
      about.textContent = next.damaged
        ? t("live.projects.damaged.body")
        : next.updatedBy
          ? t("live.projects.edited", { name: nameOf(next.updatedBy), when: ago(next.updatedAt) })
          : t("live.projects.created", { when: ago(next.createdAt) });
      drawOpen(people, next.open);
      more.setAttribute("aria-label", t("live.projects.actions", { name: next.name }));
    };
    update(first);
    return { el, update };
  }

  function drawOpen(box: HTMLElement, open: readonly Person[]): void {
    const people = [...new Map(open.map((person) => [person.id, person])).values()];
    box.hidden = people.length === 0;
    if (!people.length) {
      box.replaceChildren();
      return;
    }
    const names = t("live.projects.openNow", { names: namesOf(people) });
    const marks = people.slice(0, AVATARS).map((person) => avatar(person, null));
    if (people.length > AVATARS) {
      const rest = make("span", "avatar avatar--more", `+${people.length - AVATARS}`);
      rest.setAttribute("aria-hidden", "true");
      marks.push(rest);
    }
    // said in words as well: initials alone tell nobody who is meant
    box.replaceChildren(make("span", "project__open", names), ...marks);
  }

  function deletedRow(first: ProjectSummary): Row {
    let project = first;
    const el = make("li", "project project--deleted");
    const text = make("div", "project__text");
    const name = make("span", "project__name");
    const about = make("p", "project__about");
    text.append(name, about);
    const button = textButton(
      t("live.projects.restore"),
      () => void restore(project),
      "btn btn--outline btn--small",
    );
    el.append(text, button);
    const update = (next: ProjectSummary): void => {
      project = next;
      name.textContent = next.name;
      const when = ago(next.deletedAt ?? next.updatedAt);
      about.textContent = next.deletedBy
        ? t("live.projects.deletedBy", { name: nameOf(next.deletedBy), when })
        : t("live.projects.deletedAt", { when });
      button.setAttribute("aria-label", t("live.projects.restoreName", { name: next.name }));
    };
    update(first);
    return { el, update };
  }

  /** Brings a list up to date, touching only what is not where it belongs already. */
  function fill(ul: HTMLElement, kind: "project" | "deleted", projects: readonly ProjectSummary[]): void {
    const held = document.activeElement;
    const wanted = projects.map((project) => {
      const key = `${kind} ${project.id}`;
      const known = rows.get(key);
      if (known) {
        known.update(project);
        return known.el;
      }
      const row = kind === "project" ? projectRow(project) : deletedRow(project);
      rows.set(key, row);
      return row.el;
    });
    const same = wanted.length === ul.children.length && wanted.every((el, i) => ul.children[i] === el);
    if (same) return;
    ul.replaceChildren(...wanted);
    // a row that is moved drops the focus it held
    if (held instanceof HTMLElement && held !== document.activeElement && ul.contains(held)) held.focus();
  }

  function draw(): void {
    if (closed) return;
    if (!list) {
      // nothing to work with yet: no buttons that could only fail
      buttons.hidden = true;
      stale.hidden = true;
      content.replaceChildren(
        trouble
          ? statePage(trouble, pageActions)
          : statePage("loading", pageActions, t("live.projects.loading")),
      );
      return;
    }
    buttons.hidden = trouble === "signed-out";
    drawStale();

    const { projects, deleted } = list;
    const known = new Set([
      ...projects.map(({ id }) => `project ${id}`),
      ...deleted.map(({ id }) => `deleted ${id}`),
    ]);
    for (const key of rows.keys()) if (!known.has(key)) rows.delete(key);

    fill(
      live,
      "project",
      [...projects].sort((a, b) => b.updatedAt - a.updatedAt),
    );
    fill(
      deletedList,
      "deleted",
      [...deleted].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)),
    );
    deletedTitle.textContent = t(
      deleted.length === 1 ? "live.projects.deleted.one" : "live.projects.deleted.other",
      { n: deleted.length },
    );
    deletedBox.open = deletedOpen;

    const wanted = [projects.length ? live : emptyState(), ...(deleted.length ? [deletedBox] : [])];
    const now = [...content.children];
    if (projects.length && now.length === wanted.length && now.every((el, i) => el === wanted[i])) return;
    content.replaceChildren(...wanted);
  }

  function drawStale(): void {
    const said = trouble ?? "";
    if (stale.dataset["said"] === said + getLocale()) return;
    stale.dataset["said"] = said + getLocale();
    stale.hidden = !trouble;
    if (!trouble) {
      stale.replaceChildren();
      return;
    }
    const out = trouble === "signed-out";
    stale.replaceChildren(
      make(
        "span",
        "",
        out ? t("live.page.signedOut.body") : `${t("live.page.offline.body")} ${t("live.projects.stale")}`,
      ),
      out
        ? textButton(t("live.page.signIn"), () => options.reload())
        : textButton(t("live.page.tryAgain"), () => void refresh()),
    );
  }

  function emptyState(): HTMLElement {
    const box = make("div", "livepage");
    const mark = make("span", "livepage__mark");
    mark.append(icon("wire", 22));
    box.append(
      mark,
      make("h2", "livepage__title", t("live.projects.empty.title")),
      make("p", "livepage__body", t("live.projects.empty.body")),
    );
    return box;
  }

  /* ---------------- keeping up ---------------- */

  const inTheWay = (): boolean => working || isMenuOpen() || isDialogOpen();

  function later(ms: number): void {
    window.clearTimeout(timer);
    if (!closed && !document.hidden) timer = window.setTimeout(() => void refresh(), ms);
  }

  async function refresh(): Promise<void> {
    if (closed) return;
    if (list && inTheWay()) {
      later(BUSY_MS);
      return;
    }
    const mine = ++turn;
    window.clearTimeout(timer);
    let next: ProjectList | null = null;
    let failed: typeof trouble = null;
    try {
      next = await api.projects();
    } catch (error) {
      failed = problemCode(error) === "signed-out" ? "signed-out" : "offline";
    }
    if (closed || mine !== turn) return;
    // a menu opened while the answer was on its way: look again once it is gone
    if (list && inTheWay()) {
      later(BUSY_MS);
      return;
    }
    if (next) list = next;
    trouble = failed;
    draw();
    // nothing gets better by asking again without signing in
    if (failed !== "signed-out") later(REFRESH_MS);
  }

  const onVisible = (): void => {
    if (document.hidden) window.clearTimeout(timer);
    else void refresh();
  };
  document.addEventListener("visibilitychange", onVisible);
  const offLocale = onLocaleChange(() => {
    drawFrame();
    // the words in the rows are made with them
    rows.clear();
    draw();
  });

  drawFrame();
  draw();
  host.replaceChildren(page);
  void refresh();

  return {
    close: () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      offLocale();
      page.remove();
    },
  };
}
