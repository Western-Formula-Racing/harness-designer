/** The Projects page, the question for a name and the earlier versions. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectSummary } from "@/collab/types";
import { ApiProblem } from "@/hosted/api";
import type { HostedApi, ProblemCode } from "@/hosted/api";
import { ensureName } from "@/hosted/name";
import { showProjects } from "@/hosted/projects";
import { showVersions } from "@/hosted/versions";
import { setLocale, t } from "@/i18n";
import { createDialogs } from "@/ui/dialogs";
import { closeMenu } from "@/ui/menu";
import { HostedElement, asHtml, byClass, closePage, openPage, page, saying, settle } from "./hosteddom";

const HOSTILE = '<img src=x onerror="alert(1)">';
const me = { person: { id: "me", name: "Marco" }, needsName: false };
const sara = { id: "sara", name: "Sara" };

const project = (id: string, more: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id,
  name: id,
  seq: 1,
  createdAt: 0,
  updatedAt: Date.now() - 1000,
  updatedBy: sara,
  open: [],
  ...more,
});

let projects: ProjectSummary[];
let deleted: ProjectSummary[];
let trouble: ProblemCode | null;
let host: HostedElement;
let stop: (() => void) | null = null;

const fail = (code: ProblemCode): Promise<never> => Promise.reject(new ApiProblem(code));
const api = {
  me: vi.fn<HostedApi["me"]>(),
  setName: vi.fn<HostedApi["setName"]>(),
  projects: vi.fn<HostedApi["projects"]>(),
  create: vi.fn<HostedApi["create"]>(),
  rename: vi.fn<HostedApi["rename"]>(),
  remove: vi.fn<HostedApi["remove"]>(),
  restore: vi.fn<HostedApi["restore"]>(),
  state: vi.fn<HostedApi["state"]>(),
  versions: vi.fn<HostedApi["versions"]>(),
  copy: vi.fn<HostedApi["copy"]>(),
};
const open = vi.fn();
const reload = vi.fn();
const saveFile = vi.fn();

beforeEach(() => {
  setLocale("en");
  vi.resetAllMocks();
  const body = openPage();
  host = new HostedElement("div");
  body.append(host);
  projects = [project("a"), project("b", { updatedAt: Date.now() - 5000 })];
  deleted = [];
  trouble = null;
  api.projects.mockImplementation(() =>
    trouble ? fail(trouble) : Promise.resolve(structuredClone({ projects, deleted })),
  );
});

afterEach(() => {
  closeMenu();
  stop?.();
  stop = null;
  closePage();
  setLocale("it");
});

const show = async (): Promise<void> => {
  const shown = showProjects(asHtml(host), api, {
    me,
    dialogs: createDialogs(t),
    open,
    reload,
    saveFile,
    blank: () => [["doc/square", true]],
    readFile: () => Promise.reject(new Error("not a drawing")),
  });
  stop = () => shown.close();
  await settle();
};
const names = (): string[] => byClass("project__name").map((el) => el.textContent);
const status = (): string => byClass("projects__status")[0]!.textContent;
const input = (): HostedElement =>
  page.body
    .all()
    .find(
      (el) => el.attrs["id"] === "live-name" || (el as HostedElement & { id?: string }).id === "live-name",
    ) as HostedElement;
const pick = (row: number, entry: string): void => {
  byClass("project__more")[row]!.click();
  saying(entry).click();
};

it("shows names from people as they are, never as HTML", async () => {
  projects = [
    project("a", {
      name: HOSTILE,
      updatedBy: { id: "x", name: HOSTILE },
      open: [{ id: "x", name: HOSTILE }],
    }),
  ];
  deleted = [project("b", { name: HOSTILE, deletedBy: { id: "x", name: HOSTILE } })];
  await show();
  expect(names()).toEqual([HOSTILE, HOSTILE]);
  expect(byClass("project__about")[0]!.textContent).toBe(`Edited by ${HOSTILE}, just now`);
  expect(byClass("project__open")[0]!.textContent).toBe(`Open now: ${HOSTILE}`);
  expect(page.body.all().some((el) => el.tag === "img" || "innerHTML" in el)).toBe(false);
});

it("reads the list again every 20 s while it can be seen, keeping its rows", async () => {
  await show();
  const [row] = byClass("project");
  projects[0]!.name = "new name";
  await vi.advanceTimersByTimeAsync(19_000);
  expect(names()).toEqual(["a", "b"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(names()).toEqual(["new name", "b"]);
  expect(byClass("project")[0]).toBe(row);

  // put away while an answer is on its way
  projects[0]!.name = "newer name";
  await vi.advanceTimersByTimeAsync(19_999);
  vi.advanceTimersByTime(1);
  page.hidden = true;
  page.document.fire("visibilitychange");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.projects).toHaveBeenCalledTimes(3);
  page.hidden = false;
  page.document.fire("visibilitychange");
  await settle();
  expect(api.projects).toHaveBeenCalledTimes(4);
});

it("moves nothing under an open menu, also when the answer was on its way", async () => {
  await show();
  let arrive = (): void => {};
  api.projects.mockImplementationOnce(
    () => new Promise((resolve) => (arrive = () => resolve({ projects: [project("b")], deleted: [] }))),
  );
  await vi.advanceTimersByTimeAsync(20_000);
  byClass("project__more")[0]!.click();
  arrive();
  projects = [project("b")];
  await vi.advanceTimersByTimeAsync(40_000);
  expect(names()).toEqual(["a", "b"]);
  // nor is the server asked for what could not be shown
  expect(api.projects).toHaveBeenCalledTimes(2);
  closeMenu();
  await vi.advanceTimersByTimeAsync(1000);
  expect(names()).toEqual(["b"]);
});

it("does not show a list from before a change after it", async () => {
  await show();
  let arrive = (): void => {};
  const old = structuredClone({ projects, deleted });
  api.projects.mockImplementationOnce(() => new Promise((resolve) => (arrive = () => resolve(old))));
  await vi.advanceTimersByTimeAsync(20_000);
  api.remove.mockImplementation((id) => {
    projects = projects.filter((one) => one.id !== id);
    return Promise.resolve(project(id));
  });
  pick(0, "Delete…");
  saying("Delete").click();
  await settle();
  arrive();
  await settle();
  expect(names()).toEqual(["b"]);
  expect(status()).toContain("Deleted list");
});

it("asks before it deletes, names who has it open, and starts on cancel", async () => {
  projects[0]!.open = [me.person, sara];
  await show();
  pick(0, "Delete…");
  const text = byClass("dialog__body")[0]!.textContent;
  expect(text).toContain("Anyone can restore it");
  expect(text).toContain("open now: Sara.");
  expect(document.activeElement).toBe(saying("Cancel"));
  saying("Cancel").click();
  await settle();
  expect(api.remove).not.toHaveBeenCalled();
});

it("keeps the list when the connection goes, and offers a way on when there is none", async () => {
  trouble = "offline";
  await show();
  expect(byClass("livepage__title")[0]!.textContent).toBe("No connection");
  expect(byClass("projects__buttons")[0]!.hidden).toBe(true);
  trouble = null;
  saying("Try again").click();
  await settle();
  expect(names()).toEqual(["a", "b"]);

  trouble = "offline";
  await vi.advanceTimersByTimeAsync(20_000);
  expect(names()).toEqual(["a", "b"]);
  expect(byClass("projects__stale")[0]!.textContent).toContain("out of date");
});

it("leads to the sign-in when signed out, and stops asking", async () => {
  await show();
  trouble = "signed-out";
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.projects).toHaveBeenCalledTimes(2);
  saying("Sign in again").click();
  expect(reload).toHaveBeenCalledOnce();
});

it("does not open a damaged project, but lets it be deleted", async () => {
  projects = [project("a", { damaged: true })];
  await show();
  byClass("project__name")[0]!.click();
  expect(open).not.toHaveBeenCalled();
  byClass("project__more")[0]!.click();
  expect(saying("Open").attrs["aria-disabled"]).toBe("true");
  expect(saying("Delete…").attrs["aria-disabled"]).toBeUndefined();
});

it("leaves a click with Ctrl to the browser, which opens a tab", async () => {
  await show();
  const [name] = byClass("project__name");
  expect(name!.attrs["href"]).toBe("/p/a");
  expect(name!.fire("click", { ctrlKey: true })["preventDefault"]).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(name!.fire("click")["preventDefault"]).toHaveBeenCalled();
  expect(open).toHaveBeenCalledOnce();
});

it("asks for a name again with the reason and what was typed", async () => {
  await show();
  api.create.mockImplementationOnce(() => fail("name-taken"));
  api.create.mockImplementationOnce(({ name }) => Promise.resolve(project("new", { name })));
  saying("New project").click();
  input().value = "  ";
  saying("Create").click();
  await settle();
  expect(byClass("live-problem")[0]!.textContent).toBe("Type a name.");
  expect(api.create).not.toHaveBeenCalled();
  input().value = " Dash ";
  saying("Create").click();
  await settle();
  expect(byClass("live-problem")[0]!.textContent).toContain("already a project");
  expect(input().value).toBe("Dash");
  saying("Create").click();
  await settle();
  expect(api.create).toHaveBeenLastCalledWith({ name: "Dash", state: [["doc/square", true]] });
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }));
});

it("does not go on asking for a name once signed out", async () => {
  await show();
  api.create.mockImplementation(() => fail("signed-out"));
  trouble = "signed-out";
  saying("New project").click();
  input().value = "Dash";
  saying("Create").click();
  await settle();
  expect(byClass("dialog")).toHaveLength(0);
  expect(saying("Sign in again")).toBeDefined();
});

it("gives the drawing of the server as a file", async () => {
  await show();
  api.state.mockResolvedValue({ name: "a", seq: 4, state: [["doc/square", true]] });
  pick(0, "Download a copy");
  await settle();
  expect(saveFile).toHaveBeenCalledWith("a", [["doc/square", true]]);
});

it("stops altogether once it is closed", async () => {
  await show();
  stop!();
  page.document.fire("visibilitychange");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.projects).toHaveBeenCalledOnce();
  expect(host.children).toHaveLength(0);
});

it("asks what somebody is called only until they said it", async () => {
  expect(await ensureName(api, me)).toBe(me);
  expect(byClass("dialog")).toHaveLength(0);

  // without any name there is nothing to show the others
  const named = ensureName(api, { person: { id: "me", name: "" }, needsName: true });
  byClass("dialog")[0]!.fire("keydown", { key: "Escape" });
  await settle();
  expect(byClass("dialog__body")[0]!.textContent).toContain("Everybody in a project sees this name");
  api.setName.mockResolvedValue(me);
  input().value = "Marco";
  saying("Continue").click();
  expect(await named).toBe(me);
});

it("opens an earlier version as a new project and leaves the drawing alone", async () => {
  api.versions.mockResolvedValue([
    { seq: 9, at: new Date(2026, 11, 30, 18, 42).getTime(), by: [sara], edits: 1 },
    { seq: 4, at: new Date(2026, 11, 29, 9, 5).getTime(), by: [{ id: "x", name: HOSTILE }], edits: 3 },
    { seq: 0, at: new Date(2026, 11, 28, 9, 5).getTime(), by: [sara], edits: 0 },
  ]);
  const made = project("copy");
  api.copy.mockResolvedValue(made);
  const result = showVersions(api, { id: "a", name: "Dash" });
  await settle();
  expect(byClass("dialog__body")[0]!.textContent).toContain("the current drawing is not touched");
  expect(byClass("versions__date").map((el) => el.textContent)).toEqual([
    "December 30, 2026",
    "December 29, 2026",
    "December 28, 2026",
  ]);
  expect(byClass("versions__edits").map((el) => el.textContent)).toEqual([
    "1 edit",
    "3 edits",
    "The drawing it began with",
  ]);
  expect(byClass("versions__line")[1]!.textContent).toContain(HOSTILE);
  byClass("btn--small")[1]!.click();
  await settle();
  expect(byClass("dialog__body")[0]!.textContent).toContain("The current drawing is not touched");
  saying("Make the copy and open it").click();
  expect(await result).toBe(made);
  expect(api.copy).toHaveBeenCalledWith("a", {
    name: expect.stringMatching(/^Dash \(Dec 29/) as string,
    seq: 4,
  });
});

it("hands a sign-in that ran out to whoever opened the versions", async () => {
  api.versions.mockImplementation(() => fail("signed-out"));
  await expect(showVersions(api, { id: "a", name: "Dash" })).rejects.toMatchObject({ code: "signed-out" });
  expect(byClass("dialog")).toHaveLength(0);
});
