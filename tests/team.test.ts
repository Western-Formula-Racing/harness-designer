import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "@/core/store";
import { serializeDoc } from "@/io/file";
import { parseLink } from "@/io/filelink";
import { createFileSession } from "@/io/filesession";
import { createTeam, refusal, teamRepoUrl } from "../team.plugin";
import type { TeamAnswers, TeamFile } from "../team.plugin";

const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

let root = "";
let hub = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "team-"));
  hub = join(root, "hub.git");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", hub]);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

/** One person's computer. */
function person(who: string) {
  const dir = join(root, who);
  const ask: TeamAnswers = createTeam(dir, () => Promise.resolve(hub));
  const put = (name: string, text: string) => ask("write", { name, text });
  const share = (name: string, note = "") => ask("share", { name, note, who });
  const file = async (name: string, op = "check"): Promise<TeamFile | undefined> =>
    ((await ask(op, {})).body as { files: TeamFile[] }).files.find((f) => f.name === name);
  const text = (name: string) => readFile(join(dir, name), "utf8");
  return { dir, ask, put, share, file, text };
}
async function pair() {
  const [sam, moe] = [person("sam"), person("moe")];
  await sam.ask("connect", {});
  await moe.ask("connect", {});
  await sam.put("Front.json", "one");
  expect((await sam.share("Front.json", "first")).status).toBe(200);
  await moe.ask("open", { name: "Front.json" });
  return { sam, moe };
}
const inHub = (name: string): string => execFileSync("git", ["-C", hub, "show", `main:${name}`]).toString();

describe("the drawings of the team", () => {
  it("asks to connect first, and starts from an empty repository", async () => {
    const sam = person("sam");
    expect((await sam.ask("status", {})).body).toEqual({ connected: false, files: [] });
    expect((await sam.share("Front.json")).body).toMatchObject({ error: "connect" });
    expect((await sam.ask("connect", {})).body).toEqual({ connected: true, files: [] });
    expect((await sam.ask("history", { name: "Front.json" })).body).toEqual({ versions: [] });
  });

  it("gives one person what another shared, byte for byte, with who and why", async () => {
    const [sam, moe] = [person("sam"), person("moe")];
    await sam.ask("connect", {});
    const text = 'one\r\ntwo\n{"µ": 1}';
    await sam.put("Front, left [1].json", text);
    expect((await sam.file("Front, left [1].json"))?.state).toBe("local");
    await sam.share("Front, left [1].json", "first");
    await moe.ask("connect", {});
    expect(await moe.file("Front, left [1].json")).toMatchObject({
      state: "absent",
      who: "sam",
      note: "first",
    });
    await moe.ask("open", { name: "Front, left [1].json" });
    expect(await moe.text("Front, left [1].json")).toBe(text);
    expect((await moe.file("Front, left [1].json"))?.state).toBe("same");
  });

  it("tells an update from an edit, and takes updates without touching other files", async () => {
    const { sam, moe } = await pair();
    await moe.put("Rear.json", "mine");
    await sam.put("Front.json", "two");
    expect((await sam.file("Front.json"))?.state).toBe("edited");
    await sam.share("Front.json");
    expect((await moe.file("Front.json"))?.state).toBe("behind");
    expect(await moe.text("Front.json")).toBe("one");
    await moe.ask("open", { name: "Front.json" });
    expect([await moe.text("Front.json"), await moe.text("Rear.json")]).toEqual(["two", "mine"]);
  });

  it("shares on top of a change to another drawing", async () => {
    const { sam, moe } = await pair();
    await moe.put("Rear.json", "rear");
    await moe.share("Rear.json");
    await sam.put("Front.json", "two");
    expect((await sam.share("Front.json")).status).toBe(200);
    expect([inHub("Front.json"), inHub("Rear.json")]).toEqual(["two", "rear"]);
  });

  it("gets everybody's drawing through when they share at the same moment", async () => {
    const people = ["a", "b", "c"].map(person);
    for (const p of people) await p.ask("connect", {});
    await Promise.all(people.map((p, i) => p.put(`${i}.json`, String(i))));
    const answers = await Promise.all(people.map((p, i) => p.share(`${i}.json`)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect([0, 1, 2].map((i) => inHub(`${i}.json`))).toEqual(["0", "1", "2"]);
  });

  it("never shares over, or opens over, a change made by somebody else", async () => {
    const { sam, moe } = await pair();
    await sam.put("Front.json", "sam");
    await moe.put("Front.json", "moe");
    await sam.share("Front.json");
    expect((await moe.share("Front.json")).body).toMatchObject({ error: "conflict" });
    await moe.ask("open", { name: "Front.json" });
    expect([inHub("Front.json"), await moe.text("Front.json")]).toEqual(["sam", "moe"]);
    expect((await moe.file("Front.json"))?.state).toBe("conflict");

    expect((await moe.ask("copy", { name: "Front.json", to: "front.JSON" })).body).toMatchObject({
      error: "taken",
    });
    await moe.ask("copy", { name: "Front.json", to: "Front moe.json" });
    expect([await moe.text("Front.json"), await moe.text("Front moe.json")]).toEqual(["sam", "moe"]);
    expect((await moe.share("Front moe.json")).status).toBe(200);
  });

  it("drops what was not shared, when asked to", async () => {
    const { moe } = await pair();
    await moe.put("Front.json", "scribble");
    await moe.ask("take", { name: "Front.json" });
    expect(await moe.text("Front.json")).toBe("one");
    expect((await moe.file("Front.json"))?.state).toBe("same");
  });

  it("goes back to an older version, which is then shared like any change", async () => {
    const { sam, moe } = await pair();
    await sam.put("Front.json", "two");
    await sam.share("Front.json", "second");
    const { versions } = (await moe.ask("history", { name: "Front.json" })).body as {
      versions: { id: string; note: string }[];
    };
    expect(versions.map((v) => v.note)).toEqual(["first"]);
    await moe.ask("check", {});
    const now = (await moe.ask("history", { name: "Front.json" })).body as {
      versions: { id: string; note: string }[];
    };
    expect(now.versions.map((v) => v.note)).toEqual(["second", "first"]);
    // from a copy that was behind: the older version is an edit of the latest, not a conflict
    await moe.ask("restore", { name: "Front.json", version: now.versions[1]!.id });
    expect(await moe.text("Front.json")).toBe("one");
    expect((await moe.file("Front.json"))?.state).toBe("edited");
    expect((await moe.share("Front.json")).status).toBe(200);
    expect(inHub("Front.json")).toBe("one");
    expect((await moe.ask("restore", { name: "Front.json", version: "main" })).status).toBe(409);
  });

  it("opens what is here with no connection, and says so", async () => {
    const { moe } = await pair();
    await rm(hub, { recursive: true, force: true, maxRetries: 5 });
    expect((await moe.ask("open", { name: "Front.json" })).body).toMatchObject({ offline: true });
    expect((await moe.ask("open", { name: "Rear.json" })).body).toMatchObject({ error: "missing" });
    await moe.put("Front.json", "two");
    expect((await moe.share("Front.json")).status).toBe(409);
    expect((await moe.file("Front.json", "status"))?.state).toBe("edited");
  });

  it("keeps the copy of a drawing the team removed", async () => {
    const { moe } = await pair();
    const work = join(root, "work");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", work, "-c", "user.name=x", "-c", "user.email=x@x", ...args]);
    execFileSync("git", ["clone", "--quiet", hub, work]);
    git("rm", "--quiet", "Front.json");
    git("commit", "--quiet", "-m", "gone");
    git("push", "--quiet", "origin", "HEAD:main");
    expect((await moe.file("Front.json"))?.state).toBe("removed");
    await moe.ask("open", { name: "Front.json" });
    expect(await moe.text("Front.json")).toBe("one");
  });

  it("refuses a name that leads out of the folder, and leaves nothing half done", async () => {
    const { moe } = await pair();
    for (const name of ["../x.json", ".repo", "a/b.json", 3])
      for (const op of ["write", "share", "open", "take", "restore", "history"])
        expect((await moe.ask(op, { name, text: "" })).status).toBeGreaterThanOrEqual(400);
    expect((await readdir(moe.dir)).sort()).toEqual([".repo", "Front.json"]);
  });

  it("says what git's complaints come down to", () => {
    const kinds: [string, string][] = [
      ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "signin"],
      ["git@github.com: Permission denied (publickey).", "signin"],
      ["remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found", "access"],
      [
        "remote: Permission to a/b.git denied to c.\nfatal: unable to access 'x': The requested URL returned error: 403",
        "access",
      ],
      ["fatal: unable to access 'x': Could not resolve host: github.com", "offline"],
      ["something else", "failed"],
    ];
    for (const [words, problem] of kinds) expect(refusal(words).problem).toBe(problem);
  });

  it("goes over SSH where the project does", async () => {
    const at = async (origin: string): Promise<string> => {
      const dir = await mkdtemp(join(root, "p-"));
      execFileSync("git", ["init", "--quiet", dir]);
      if (origin) execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
      return teamRepoUrl(dir, "o/r");
    };
    expect(await at("git@github.com:o/app.git")).toBe("git@github.com:o/r.git");
    expect(await at("https://github.com/o/app.git")).toBe("https://github.com/o/r.git");
    expect(await at("")).toBe("https://github.com/o/r.git");
  });
});

describe("a drawing of the team on screen", () => {
  function page(ask: TeamAnswers) {
    vi.stubGlobal("location", { hostname: "localhost" });
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      if (!url.startsWith("__team/")) return { ok: false, status: 404 };
      const { status, body } = await ask(url.slice("__team/".length), JSON.parse(init.body));
      return { ok: status === 200, status, json: () => Promise.resolve(body) };
    });
    const store = new Store();
    const confirm = vi.fn(() => Promise.resolve(false));
    const session = createFileSession({
      store,
      toast: { show: vi.fn(), error: vi.fn() },
      dialogs: { confirm, alert: vi.fn(), prompt: vi.fn(), choose: vi.fn() },
      t: (key: string) => key,
      openWithoutLink: vi.fn(),
    });
    store.setPersister(() => session.queueAutosave());
    const retitle = (title: string): void => void store.edit((d) => void (d.meta.title = title));
    return { store, session, confirm, retitle };
  }

  it("is written before it is shared, and follows its file", async () => {
    const sam = person("sam");
    await sam.ask("connect", {});
    const p = page(sam.ask);
    await p.session.restore(null);
    p.retitle("one");
    await p.session.moveToTeam("Front.json");
    expect(p.session.teamFile).toBe("Front.json");
    p.retitle("two");
    expect(await p.session.settle()).toBe(true);
    expect(await sam.text("Front.json")).toBe(serializeDoc(p.store.doc));

    await p.session.openTeam("Front.json", async () => {
      await sam.put("Front.json", (await sam.text("Front.json")).replace('"two"', '"theirs"'));
    });
    expect(p.store.doc.meta.title).toBe("theirs");
    p.session.detach();
    expect(p.session.teamFile).toBeNull();
  });

  it("is not opened over a drawing that is in no file, unless that is agreed to", async () => {
    const sam = person("sam");
    await sam.ask("connect", {});
    await sam.put("Front.json", '{"meta":{"title":"front"}}');
    const p = page(sam.ask);
    await p.session.restore(null);
    p.retitle("work");
    const prepare = vi.fn(() => Promise.resolve());
    expect(await p.session.openTeam("Front.json", prepare)).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    p.confirm.mockResolvedValueOnce(true);
    expect(await p.session.openTeam("Front.json", prepare)).toBe(true);
    expect(p.store.doc.meta.title).toBe("front");
  });

  it("is found again when the page is loaded again", async () => {
    const sam = person("sam");
    await sam.ask("connect", {});
    await sam.put("Front.json", '{"meta":{"title":"front"}}');
    const p = page(sam.ask);
    await p.session.restore(parseLink('{"kind":"team","key":"Front.json","seen":""}'));
    expect(p.session.teamFile).toBe("Front.json");
    const gone = page(sam.ask);
    await gone.session.restore(parseLink('{"kind":"team","key":"Gone.json","seen":""}'));
    expect(gone.session.attached).toBe(false);
  });
});
