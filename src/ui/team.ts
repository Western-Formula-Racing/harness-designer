/**
 * The team's drawings: a panel to open, share and go back over the ones kept in
 * the team's repository, with no git to be seen.
 *
 * The project's server does the work (see `team.plugin.ts`). What is here is
 * what is asked of the person, and keeping the drawing on screen in step with
 * its file: it is written before the file is shared, and read again after it is
 * replaced.
 */
import type { AppContext, TeamApi } from "@/app/context";
import type { FileSession } from "@/io/filesession";
import { TeamError, askTeam, onOwnServer, saveNameFrom } from "@/io/saves";
import { isPanelOpen, openPanel, refreshPanel } from "./panel";

type State = "same" | "behind" | "edited" | "conflict" | "absent" | "local" | "removed";

interface TeamFile {
  name: string;
  state: State;
  shared: string | null;
  who: string;
  when: string;
  note: string;
}
interface Status {
  connected: boolean;
  files: TeamFile[];
}
interface Version {
  id: string;
  who: string;
  when: string;
  note: string;
}

const PANEL = "team";
/** How often the team's drawings are looked at while the page is in view. */
const CHECK_MS = 2 * 60_000;
const PROBLEMS: ReadonlySet<string> = new Set(["git", "signin", "access", "offline", "missing"]);

const CHIP: Record<State, string> = {
  same: "chip chip--ok",
  behind: "chip chip--warn",
  edited: "chip chip--warn",
  conflict: "chip chip--error",
  absent: "chip chip--off",
  local: "chip chip--warn",
  removed: "chip chip--off",
};
const SHAREABLE: ReadonlySet<State> = new Set(["edited", "conflict", "local", "removed"]);

const shown = (name: string): string => name.replace(/\.json$/i, "");

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
};

export interface TeamPanel extends TeamApi {
  /** looks for the team's folder, and starts watching it when it is there */
  start(): Promise<void>;
  /** the file of the drawing was written, or is another */
  fileChanged(): void;
}

export function createTeamPanel(getApp: () => AppContext, session: FileSession): TeamPanel {
  const listeners = new Set<() => void>();
  let available = false;
  let status: Status = { connected: false, files: [] };
  /** what is being done, while the panel waits for it */
  let busy = "";
  let problem = "";
  let history: { name: string; versions: Version[] } | null = null;
  /** the shared version each update was announced for, so that it is said once */
  const announced = new Map<string, string>();
  let checked = 0;
  let localTimer: number | undefined;

  const t: AppContext["t"] = (key, params) => getApp().t(key, params);

  const changed = (): void => {
    refreshPanel(PANEL);
    for (const fn of listeners) fn();
  };

  const explain = (err: unknown): string => {
    if (err instanceof TeamError) {
      if (PROBLEMS.has(err.problem)) return t(`team.problem.${err.problem}`);
      if (err.problem === "taken") return t("team.taken", { name: shown(err.message) });
    }
    return t("team.problem.failed", { error: err instanceof Error ? err.message : String(err) });
  };

  /** One thing at a time, with the panel saying what, and why when it does not work out. */
  const during = async (what: string, job: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = what;
    problem = "";
    changed();
    try {
      await job();
    } catch (err) {
      console.error("[harness] team saves", err);
      problem = explain(err);
      if (!isPanelOpen(PANEL)) getApp().toast.error(problem);
    } finally {
      busy = "";
      changed();
    }
  };

  /** Says when the drawing on screen has a newer version, once for each. */
  const announce = (): void => {
    const file = status.files.find((f) => f.name === session.teamFile);
    if (!file?.shared || (file.state !== "behind" && file.state !== "conflict")) return;
    if (announced.get(file.name) === file.shared) return;
    announced.set(file.name, file.shared);
    const behind = file.state === "behind";
    getApp().toast.show(
      t(behind ? "team.toast.newer" : "team.toast.conflict", { name: shown(file.name), who: file.who }),
      {
        action: behind
          ? { label: t("team.get"), run: () => void open(file.name) }
          : { label: t("team.show"), run: show },
      },
    );
  };

  const check = async (quiet: boolean): Promise<void> => {
    checked = Date.now();
    status = await askTeam<Status>("check", { quiet });
    announce();
  };

  /** The looks nobody asked for: with no connection they are simply missed. */
  const checkQuietly = (): void => {
    if (busy || !status.connected || document.visibilityState !== "visible") return;
    if (Date.now() - checked < CHECK_MS) return;
    void check(true).then(changed, () => undefined);
  };

  const connect = (): Promise<void> =>
    during(t("team.busy.connect"), async () => {
      checked = Date.now();
      status = await askTeam<Status>("connect");
    });

  const open = (name: string): Promise<void> =>
    during(t("team.busy.open"), async () => {
      const opened = await session.openTeam(name, async () => {
        const answer = await askTeam<Status & { offline: boolean }>("open", { name });
        status = answer;
        if (answer.offline) getApp().toast.show(t("team.toast.offline"), { duration: 6000 });
      });
      if (opened) getApp().toast.show(t("toast.openedFile", { name: shown(name) }));
    });

  /** The drawing on screen is in its file, or it has been said why it is not. */
  const written = async (name: string): Promise<boolean> => {
    if (session.teamFile !== name || (await session.settle())) return true;
    getApp().toast.error(t("team.notWritten"));
    return false;
  };

  const dropMine = async (name: string): Promise<void> => {
    const ok = await getApp().dialogs.confirm({
      title: t("team.drop"),
      body: t("team.drop.body", { name: shown(name) }),
      confirmLabel: t("team.drop"),
      danger: true,
    });
    if (!ok) return;
    await during(t("team.busy.open"), async () => {
      if (session.teamFile === name) await session.settle();
      status = await askTeam<Status>("take", { name });
      if (session.teamFile === name) await session.reload();
    });
  };

  const askName = async (title: string, value: string): Promise<string> => {
    const typed = await getApp().dialogs.prompt({ title, label: t("saves.name"), value });
    return typed === null ? "" : saveNameFrom(typed);
  };

  const keepCopy = async (name: string): Promise<void> => {
    const to = await askName(t("team.copy"), t("team.copy.name", { name: shown(name) }));
    if (!to) return;
    await during(t("team.busy.open"), async () => {
      if (!(await written(name))) return;
      status = await askTeam<Status>("copy", { name, to });
      // what is on screen is what went into the copy
      if (session.teamFile === name) await session.moveToTeam(to);
      getApp().toast.show(t("team.toast.copied", { name: shown(to) }), { duration: 7000 });
    });
  };

  /** Somebody else shared the same drawing first, and only a person can say which stays. */
  const settleConflict = async (name: string): Promise<void> => {
    const choice = await getApp().dialogs.choose<"copy" | "drop">({
      title: t("team.conflict.title"),
      body: t("team.conflict.body", {
        name: shown(name),
        who: status.files.find((f) => f.name === name)?.who ?? "",
      }),
      choices: [
        { label: t("team.copy"), value: "copy" },
        { label: t("team.theirs"), value: "drop" },
      ],
    });
    if (choice === "copy") await keepCopy(name);
    if (choice === "drop") await dropMine(name);
  };

  const share = async (name: string): Promise<void> => {
    const { dialogs, toast } = getApp();
    if (status.files.find((f) => f.name === name)?.state === "conflict") {
      await settleConflict(name);
      return;
    }
    const note = await dialogs.prompt({
      title: t("team.share.title", { name: shown(name) }),
      label: t("team.share.note"),
      placeholder: t("team.share.placeholder"),
    });
    if (note === null) return;
    const send = async (who: string): Promise<string> => {
      let refused = "";
      await during(t("team.busy.share"), async () => {
        if (!(await written(name))) return;
        try {
          status = await askTeam<Status>("share", { name, note, who });
          toast.show(t("team.toast.shared", { name: shown(name) }));
        } catch (err) {
          if (!(err instanceof TeamError) || (err.problem !== "name" && err.problem !== "conflict"))
            throw err;
          refused = err.problem;
          status = await askTeam<Status>("status");
        }
      });
      return refused;
    };
    let refused = await send("");
    if (refused === "name") {
      const who = await dialogs.prompt({ title: t("team.who.title"), label: t("team.who.label") });
      if (!who?.trim()) return;
      refused = await send(who.trim());
    }
    if (refused === "conflict") await settleConflict(name);
  };

  /** Puts the drawing on screen among the team's, under a name of its own. */
  const add = async (): Promise<void> => {
    const name = await askName(t("team.add"), shown(session.name ?? ""));
    if (!name) return;
    let added = false;
    await during(t("team.busy.open"), async () => {
      await check(false);
      const taken = status.files.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (taken) throw new TeamError("taken", taken.name);
      await session.moveToTeam(name);
      status = await askTeam<Status>("status");
      added = true;
    });
    if (added) await share(name);
  };

  const showHistory = (name: string): Promise<void> =>
    during(t("team.busy.history"), async () => {
      history = { name, ...(await askTeam<{ versions: Version[] }>("history", { name })) };
    });

  const restore = async (name: string, version: Version): Promise<void> => {
    const ok = await getApp().dialogs.confirm({
      title: t("team.restore"),
      body: t("team.restore.body", { name: shown(name), when: moment(version.when) }),
      confirmLabel: t("team.restore"),
    });
    if (!ok) return;
    await during(t("team.busy.open"), async () => {
      if (!(await written(name))) return;
      const here = session.teamFile === name;
      const back = async (): Promise<void> => {
        status = await askTeam<Status>("restore", { name, version: version.id });
      };
      if (here) {
        await back();
        await session.reload();
      } else if (!(await session.openTeam(name, back))) return;
      history = null;
      getApp().toast.show(t("team.toast.restored"), { duration: 7000 });
    });
  };

  /* ---------------- the panel ---------------- */

  const moment = (iso: string): string =>
    iso &&
    new Intl.DateTimeFormat(getApp().locale, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  const button = (label: string, about: string, run: () => unknown, variant = ""): HTMLButtonElement => {
    const node = make("button", `btn btn--small ${variant}`.trim(), label);
    node.type = "button";
    node.disabled = busy !== "";
    if (about) node.setAttribute("aria-label", `${label} · ${about}`);
    node.addEventListener("click", () => void run());
    return node;
  };

  const card = (
    name: string,
    chip: HTMLElement | null,
    lines: string[],
    actions: HTMLElement[],
  ): HTMLElement => {
    const box = make("div", "plugin");
    const head = make("div", "plugin__head");
    head.append(make("span", "plugin__name", name));
    if (chip) head.append(chip);
    const row = make("div", "plugin__actions");
    row.append(...actions);
    box.append(head, ...lines.filter(Boolean).map((line) => make("div", "plugin__meta", line)), row);
    return box;
  };

  const fileCard = (file: TeamFile): HTMLElement => {
    const name = shown(file.name);
    const { state } = file;
    const actions: HTMLElement[] = [];
    const current = session.teamFile === file.name;
    if (!current || state === "behind")
      actions.push(
        button(t(state === "behind" ? "team.get" : "team.open"), name, () => open(file.name), "btn--primary"),
      );
    if (SHAREABLE.has(state))
      actions.push(button(t("team.share"), name, () => share(file.name), current ? "btn--primary" : ""));
    if (state === "edited" || state === "conflict")
      actions.push(button(t("team.drop"), name, () => dropMine(file.name)));
    if (file.shared) actions.push(button(t("team.history"), name, () => showHistory(file.name)));
    const box = card(
      name,
      make("span", CHIP[state], t(`team.state.${state}`)),
      [
        current ? t("team.current") : "",
        file.when && t("team.last", { who: file.who, when: moment(file.when) }),
        file.note,
      ],
      actions,
    );
    box.classList.toggle("is-current", current);
    return box;
  };

  const render = (host: HTMLElement): void => {
    if (busy) {
      const line = make("p", "muted", busy);
      line.setAttribute("role", "status");
      host.append(line);
    }
    if (problem) {
      const line = make("p", "plugin__error", problem);
      line.setAttribute("role", "alert");
      host.append(line);
    }
    if (!status.connected) {
      host.append(
        make("p", "muted", t("team.intro")),
        button(t("team.connect"), "", connect, "btn--primary"),
      );
      return;
    }
    if (history) {
      const { name, versions } = history;
      host.append(
        button(t("team.back"), "", () => {
          history = null;
          changed();
        }),
        make("p", "muted", t("team.history.title", { name: shown(name) })),
        ...versions.map((version) =>
          card(
            moment(version.when),
            null,
            [version.who, version.note],
            [button(t("team.restore"), moment(version.when), () => restore(name, version))],
          ),
        ),
      );
      return;
    }
    if (!status.files.length) host.append(make("p", "muted", t("team.empty")));
    host.append(...status.files.map(fileCard));
    const foot = make("div", "plugin__actions");
    foot.append(
      button(t("team.add"), "", add),
      button(t("team.refresh"), "", () => during(t("team.busy.check"), () => check(false))),
    );
    host.append(foot);
  };

  const show = (): void => {
    if (!available) return;
    history = null;
    openPanel({
      id: PANEL,
      title: t("team.title"),
      titleKey: "team.title",
      width: 360,
      dock: "top-right",
      side: true,
      render,
    });
    if (status.connected && !busy) void during(t("team.busy.check"), () => check(false));
  };

  return {
    get available() {
      return available;
    },
    get updates() {
      return status.files.filter((f) => f.state === "behind" || f.state === "conflict").length;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    show,
    async start(): Promise<void> {
      if (!onOwnServer()) return;
      try {
        status = await askTeam<Status>("status");
      } catch {
        return; // served by something other than this project
      }
      available = true;
      window.setInterval(checkQuietly, 15_000);
      window.addEventListener("focus", checkQuietly);
      checkQuietly();
      getApp().refreshUi();
    },
    fileChanged(): void {
      if (!available || !status.connected) return;
      window.clearTimeout(localTimer);
      localTimer = window.setTimeout(() => {
        // whatever is being done brings the state of the files with it
        if (busy || !isPanelOpen(PANEL)) return;
        void askTeam<Status>("status").then(
          (now) => {
            if (busy) return;
            status = now;
            changed();
          },
          () => undefined,
        );
      }, 300);
    },
  };
}
