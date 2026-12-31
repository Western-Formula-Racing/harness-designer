/**
 * Where the hosted app starts: the list of projects at `/`, one project at
 * `/p/<id>`. The page is loaded again for every project, so that nothing of one
 * is left behind in another.
 */
import "@/styles/app.css";
import "@/styles/hosted.css";

import { page } from "@/app/page";
import type { CloseReason, Me, ServerMessage } from "@/collab/types";
import { detectLocale, getLocale, setLocale, t } from "@/i18n";
import { createDialogs } from "@/ui/dialogs";
import { initTheme } from "@/ui/theme";
import { initTooltips } from "@/ui/tooltip";
import { createApi, problemCode } from "./api";
import { Link, type LinkEvents } from "./link";
import { ensureName } from "./name";
import { showPage, type PageActions, type PageState } from "./page";
import { SharedProject } from "./project";
import { showProjects } from "./projects";
import { blankDrawing, drawingFromFile, saveDrawing } from "./drawings";

type Joined = Extract<ServerMessage, { type: "joined" }>;

const api = createApi();
const host = document.createElement("div");
host.id = "hosted";
const editor = document.querySelector<HTMLElement>("#app")!;

const go = (address: string): void => location.assign(address);
const reload = (): void => location.reload();
const actions: PageActions = { retry: reload, reload, back: () => go("/") };
const show = (state: PageState): void => showPage(host, state, actions);

const WHY: Record<CloseReason, PageState> = {
  "signed-out": "signed-out",
  protocol: "outdated",
  deleted: "no-project",
  "no-project": "no-project",
  refused: "unavailable",
  unavailable: "unavailable",
};

async function start(): Promise<void> {
  setLocale(detectLocale());
  document.documentElement.lang = getLocale();
  initTheme();
  initTooltips();
  document.body.prepend(host);
  show("loading");

  const id = /^\/p\/([^/]+)\/?$/.exec(location.pathname)?.[1];
  try {
    const me = await ensureName(api, await api.me());
    if (id) openProject(decodeURIComponent(id));
    else listProjects(me);
  } catch (error) {
    show(problemCode(error) === "signed-out" ? "signed-out" : "offline");
  }
}

function listProjects(me: Me): void {
  document.title = t("app.name");
  showProjects(host, api, {
    me,
    dialogs: createDialogs(t),
    open: (project) => go(`/p/${encodeURIComponent(project.id)}`),
    blank: blankDrawing,
    readFile: drawingFromFile,
    saveFile: saveDrawing,
    reload,
  });
}

function openProject(id: string): void {
  const session = Array.from(crypto.getRandomValues(new Uint8Array(9)), (n) =>
    n.toString(36).padStart(2, "0"),
  ).join("");
  let project: SharedProject | null = null;

  let tries = 0;

  /** It goes on trying, and meanwhile says what is known. A damaged project looks like a server that is away. */
  const explain = async (): Promise<void> => {
    let state: PageState;
    try {
      const { projects, deleted } = await api.projects();
      const damaged = [...projects, ...deleted].find((it) => it.id === id)?.damaged;
      state = damaged ? "damaged" : "unavailable";
    } catch {
      state = "offline";
    }
    if (project) return;
    if (state === "damaged") link.stop();
    show(state);
  };

  const first: LinkEvents = {
    held: () => ({}),
    joined: (message: Joined) => {
      project = new SharedProject({ api, session, joined: message, link, go, reload });
      page.project = project;
      // the editor starts itself, and finds the project there
      import("@/main").then(
        () => {
          host.remove();
          editor.hidden = false;
          window.dispatchEvent(new Event("resize"));
        },
        (error: unknown) => {
          // the line held just long enough to join, or the server has been updated since the page was loaded
          console.error("[harness] the editor could not be loaded:", error);
          link.stop();
          show("offline");
        },
      );
    },
    edit: () => {},
    behind: () => {},
    refused: () => {},
    people: () => {},
    renamed: () => {},
    down: () => {
      if (++tries >= 2) void explain();
    },
    ended: (why) => show(WHY[why]),
    broke: (error) => {
      console.error("[harness] the project could not be opened:", error);
      show("damaged");
    },
  };
  const now = (): LinkEvents => project?.events ?? first;

  const link = new Link({
    url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/v1/projects/${encodeURIComponent(id)}`,
    session,
    signedOut: () =>
      api.me().then(
        () => false,
        (error: unknown) => problemCode(error) === "signed-out",
      ),
    events: {
      held: () => now().held(),
      joined: (message) => now().joined(message),
      edit: (message) => now().edit(message),
      behind: (message) => now().behind(message),
      refused: (message) => now().refused(message),
      people: (message) => now().people(message),
      renamed: (message) => now().renamed(message),
      down: (why) => now().down(why),
      ended: (why) => now().ended(why),
      broke: (error) => now().broke(error),
    },
  });
  link.start();
}

void start();
