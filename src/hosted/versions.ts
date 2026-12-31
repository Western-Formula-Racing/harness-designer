/**
 * Earlier versions of a project. There is no going back in place: a version is
 * opened as a copy, so nobody's current drawing changes under them.
 */
import type { Person, ProjectSummary, Version } from "@/collab/types";
import { t } from "@/i18n";
import { openDialog } from "@/ui/dialogs";
import { problemCode } from "./api";
import type { HostedApi } from "./api";
import { askName, fitName, make, textButton } from "./parts";
import { dayAndTime, dayOf, namesOf, problemText, timeOf } from "./words";

const whoOf = (by: readonly Person[]): string => (by.length ? namesOf(by) : t("live.when.someone"));

/** The list under its days, newest first as the server gives it. */
function versionList(versions: readonly Version[], pick: (version: Version) => void): HTMLElement {
  const box = make("div", "versions");
  let day = "";
  let rows: HTMLElement | null = null;
  versions.forEach((version, index) => {
    const its = dayOf(version.at);
    if (its !== day || !rows) {
      day = its;
      rows = make("ul", "versions__day");
      box.append(make("h4", "versions__date", its), rows);
    }
    const row = make("li", "versions__row");
    const text = make("div", "versions__text");
    const line = make("div", "versions__line");
    line.append(make("strong", "versions__time", timeOf(version.at)), make("span", "", whoOf(version.by)));
    if (index === 0) line.append(make("span", "chip", t("live.versions.newest")));
    // the drawing a project began with is in the list too
    const count = version.edits === 0 ? "first" : version.edits === 1 ? "edits.one" : "edits.other";
    const edits = t(`live.versions.${count}`, {
      n: version.edits,
    });
    text.append(line, make("span", "versions__edits", edits));
    const open = textButton(t("live.versions.open"), () => pick(version), "btn btn--outline btn--small");
    open.setAttribute("aria-label", t("live.versions.openAt", { when: dayAndTime(version.at) }));
    row.append(text, open);
    rows.append(row);
  });
  return box;
}

/** Shows the list and gives the version somebody wants, or null. */
function chooseVersion(
  api: HostedApi,
  project: { id: string; name: string },
  signedOut: (error: unknown) => void,
): Promise<Version | null> {
  let chosen: Version | null = null;
  return openDialog<Version | null>({
    title: t("live.versions.title", { name: project.name }),
    confirmLabel: t("live.versions.close"),
    className: "dialog--versions",
    fillBody: (body, submit) => {
      const list = make("div", "versions__box");
      list.setAttribute("aria-live", "polite");
      const load = async (): Promise<void> => {
        list.replaceChildren(make("p", "live-note", t("live.versions.loading")));
        try {
          const versions = await api.versions(project.id);
          list.replaceChildren(
            versions.length
              ? versionList(versions, (version) => {
                  chosen = version;
                  submit();
                })
              : make("p", "live-note", t("live.versions.none")),
          );
        } catch (error) {
          const code = problemCode(error);
          if (code === "signed-out") {
            signedOut(error);
            submit();
            return;
          }
          list.replaceChildren(
            make("p", "live-problem", problemText(code)),
            textButton(t("live.page.tryAgain"), () => void load()),
          );
        }
      };
      body.append(make("p", "live-note", t("live.versions.note")), list);
      void load();
      return null;
    },
    confirmValue: () => chosen,
    cancelValue: () => null,
  });
}

/**
 * The window with the earlier versions. Gives the new project when one was
 * opened as a copy, for the caller to go to, and null when it was closed.
 * Throws the `signed-out` problem of `api.ts`.
 */
export async function showVersions(
  api: HostedApi,
  project: { id: string; name: string },
): Promise<ProjectSummary | null> {
  for (;;) {
    let out: { error: unknown } | null = null;
    const version = await chooseVersion(api, project, (error) => {
      out = { error };
    });
    // it can only be the problem the API threw
    if (out) throw (out as { error: unknown }).error;
    if (!version) return null;
    const when = dayAndTime(version.at);
    const made = await askName(
      {
        title: t("live.versions.copy.title", { when }),
        label: t("live.dialog.projectName"),
        value: fitName(project.name, (name) => t("live.versions.copyName", { name, when })),
        confirm: t("live.versions.copy"),
        note: t("live.versions.copy.note"),
      },
      (name) => api.copy(project.id, { name, seq: version.seq }),
    );
    // cancelled: back to the list, where another one can be picked
    if (made) return made;
  }
}
