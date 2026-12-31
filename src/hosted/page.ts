/**
 * A page that says one thing and offers one way on: loading, no connection,
 * signed out. The Projects page uses it in place of its list, and it is what to
 * show when a project cannot be opened at all.
 */
import { t } from "@/i18n";
import { icon } from "@/ui/icons";
import { make, textButton } from "./parts";

export type PageState =
  | "loading"
  | "offline"
  | "signed-out"
  | "damaged"
  | "no-project"
  /** this browser runs another version of the app than the server */
  | "outdated"
  | "unavailable";

export interface PageActions {
  retry(): void;
  /** to the Projects page */
  back(): void;
  /** loads the page again: it also leads to the sign-in */
  reload(): void;
}

interface PageText {
  title: string;
  body?: string;
  action?: [label: string, run: keyof PageActions];
}

const PAGES: Record<PageState, PageText> = {
  loading: { title: "live.page.loading" },
  offline: {
    title: "live.page.offline",
    body: "live.page.offline.body",
    action: ["live.page.tryAgain", "retry"],
  },
  "signed-out": {
    title: "live.page.signedOut",
    body: "live.page.signedOut.body",
    action: ["live.page.signIn", "reload"],
  },
  damaged: {
    title: "live.page.damaged",
    body: "live.projects.damaged.body",
    action: ["live.page.back", "back"],
  },
  "no-project": {
    title: "live.page.noProject",
    body: "live.page.noProject.body",
    action: ["live.page.back", "back"],
  },
  outdated: {
    title: "live.page.outdated",
    body: "live.page.outdated.body",
    action: ["live.page.reload", "reload"],
  },
  unavailable: {
    title: "live.page.unavailable",
    body: "live.page.unavailable.body",
    action: ["live.page.tryAgain", "retry"],
  },
};

/** The page as an element. `title` replaces the heading, for a list that is loading instead of a project. */
export function statePage(state: PageState, actions: PageActions, title?: string): HTMLElement {
  const page = PAGES[state];
  const box = make("div", "livepage");
  box.setAttribute("role", state === "loading" ? "status" : "alert");
  if (state === "loading") {
    box.append(make("p", "livepage__loading", title ?? t(page.title)));
    return box;
  }
  const mark = make("span", "livepage__mark");
  mark.append(icon("wire", 22));
  box.append(mark, make("h2", "livepage__title", title ?? t(page.title)));
  if (page.body) box.append(make("p", "livepage__body", t(page.body)));
  if (page.action) {
    const [label, run] = page.action;
    box.append(textButton(t(label), () => actions[run](), "btn btn--primary"));
  }
  return box;
}

/** Fills `host` with such a page, in place of what was there. */
export function showPage(host: HTMLElement, state: PageState, actions: PageActions): void {
  const page = statePage(state, actions);
  page.classList.add("livepage--whole");
  host.replaceChildren(page);
}
