import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";
import { answerSaves, isSaveName, pageServer, putFile } from "./saves.plugin";
import type { SavesAnswer } from "./saves.plugin";

/**
 * The drawings the team shares, kept in a git repository of their own and
 * worked on from the page, so that nobody has to use git.
 *
 * `team-saves` holds this computer's copies as plain files, which the page saves
 * into as it does in `saves`. The repository beside them is bare: git never
 * touches the copies by itself, so it cannot merge, convert or replace one while
 * it is being drawn. Which shared version each copy started from is written
 * down, and that alone tells an edit from an update:
 *
 * - the copy is as it was and the shared one is newer: it can be taken;
 * - the copy was edited and the shared one is as it was: it can be shared;
 * - both: two people changed the same drawing, and a person has to choose.
 */
export const TEAM_PATH = "/__team/";

const BRANCH = "main";
/** the team's branch, as of the last time it was fetched */
const SHARED = "refs/team/main";
/** long enough for somebody to sign in to GitHub in the window git opens */
const NETWORK_MS = 5 * 60_000;
const HISTORY_LENGTH = 50;
const PUSH_TRIES = 4;

export type TeamState = "same" | "behind" | "edited" | "conflict" | "absent" | "local" | "removed";

export interface TeamFile {
  name: string;
  state: TeamState;
  /** the version the team has, to tell one update from the next */
  shared: string | null;
  who: string;
  when: string;
  note: string;
}

class Refused extends Error {
  constructor(
    readonly problem: string,
    detail = "",
  ) {
    super(detail || problem);
  }
}

interface GitOptions {
  input?: Buffer;
  env?: Record<string, string>;
  timeout?: number;
}

function runGit(cwd: string, args: string[], options: GitOptions = {}): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: "C",
    // asked in the window the app was started from, nobody would see the question
    GIT_TERMINAL_PROMPT: "0",
    ...options.env,
  };
  if (!options.env?.GIT_INDEX_FILE) delete env.GIT_INDEX_FILE;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, env, windowsHide: true, timeout: options.timeout });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (part: Buffer) => out.push(part));
    child.stderr.on("data", (part: Buffer) => err.push(part));
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(new Refused(e.code === "ENOENT" ? "git" : "failed", e.message)),
    );
    child.on("close", (code, signal) => {
      if (code === 0) resolve(Buffer.concat(out));
      else if (signal) reject(new Refused("offline"));
      else reject(refusal(Buffer.concat(err).toString("utf8").trim()));
    });
    // git may be gone before it has read everything: its exit says why
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input);
  });
}

/** What git's complaint comes down to, for the page to say in its own words. */
export function refusal(stderr: string): Refused {
  const is = (words: RegExp): boolean => words.test(stderr);
  if (is(/could not read (Username|Password)|terminal prompts disabled|Authentication failed|publickey/i))
    return new Refused("signin", stderr);
  if (is(/repository .*not found|does not appear to be a git repository|denied to|error: 403/i))
    return new Refused("access", stderr);
  if (
    is(
      /could ?n[o']t resolve|unable to access|timed out|failed to connect|connection (was )?(refused|reset|closed)/i,
    )
  )
    return new Refused("offline", stderr);
  return new Refused("failed", stderr);
}

/** The team moved its branch while this was being sent: to be tried again on top of it. */
const isOvertaken = (err: unknown): boolean =>
  err instanceof Refused && /non-fast-forward|fetch first|cannot lock ref|stale info/i.test(err.message);

/** The name git itself gives to these contents. */
const blobId = (data: Buffer): string =>
  createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

/** Over SSH for whoever has this project over SSH, since that is the sign-in they have. */
export async function teamRepoUrl(root: string, repo: string): Promise<string> {
  const origin = await runGit(root, ["config", "--get", "remote.origin.url"]).then(String, () => "");
  return /^(git@|ssh:)/.test(origin) ? `git@github.com:${repo}.git` : `https://github.com/${repo}.git`;
}

export type TeamAnswers = (op: string, input: unknown) => Promise<SavesAnswer>;

export function createTeam(dir: string, url: () => Promise<string>): TeamAnswers {
  const repo = join(dir, ".repo");
  const startedFile = join(repo, "started-from.json");
  const git = (args: string[], options?: GitOptions): Promise<Buffer> =>
    runGit(repo, ["--git-dir=.", "--literal-pathspecs", ...args], options);
  const text = async (args: string[], options?: GitOptions): Promise<string> =>
    (await git(args, options)).toString("utf8").trim();

  /** The shared version each copy started from, or null before the first connection. */
  const readStarted = async (): Promise<Map<string, string> | null> => {
    try {
      return new Map(
        Object.entries(JSON.parse(await readFile(startedFile, "utf8")) as Record<string, string>),
      );
    } catch {
      return null;
    }
  };
  const writeStarted = (started: Map<string, string>): Promise<void> =>
    writeFile(startedFile, JSON.stringify(Object.fromEntries(started)));

  const fetchShared = async (quiet = false): Promise<void> => {
    try {
      await git(["fetch", "--quiet", "--no-tags", await url(), `+refs/heads/${BRANCH}:${SHARED}`], {
        timeout: NETWORK_MS,
        // a sign-in window is only for somebody who has just pressed something
        env: quiet ? { GCM_INTERACTIVE: "never" } : {},
      });
    } catch (err) {
      // a repository nothing has been shared in yet has no branch to fetch
      if (!(err instanceof Refused && /couldn't find remote ref/i.test(err.message))) throw err;
    }
  };

  const sharedTip = (): Promise<string | null> =>
    text(["rev-parse", "--verify", "--quiet", SHARED]).catch(() => null);

  const sharedFiles = async (): Promise<Map<string, string>> => {
    const files = new Map<string, string>();
    if (!(await sharedTip())) return files;
    for (const line of (await git(["ls-tree", "-z", SHARED])).toString("utf8").split("\0")) {
      const [, type, id, name] = /^\d+ (\w+) (\w+)\t([^]*)$/.exec(line) ?? [];
      if (type === "blob" && id && isSaveName(name)) files.set(name, id);
    }
    return files;
  };

  const localCopy = (name: string): Promise<Buffer | null> => readFile(join(dir, name)).catch(() => null);

  const stateOf = (
    local: string | null,
    started: string | undefined,
    shared: string | undefined,
  ): TeamState => {
    if (local === null) return "absent";
    if (local === shared) return "same";
    if (!shared) return started && local === started ? "removed" : "local";
    if (shared === started) return "edited";
    return local === started ? "behind" : "conflict";
  };

  const need = async (): Promise<Map<string, string>> => {
    const started = await readStarted();
    if (!started) throw new Refused("connect");
    return started;
  };

  const lookAt = async (
    name: string,
  ): Promise<{
    started: Map<string, string>;
    data: Buffer | null;
    shared: string | undefined;
    state: TeamState;
  }> => {
    const [started, files, data] = [await need(), await sharedFiles(), await localCopy(name)];
    const shared = files.get(name);
    return { started, data, shared, state: stateOf(data && blobId(data), started.get(name), shared) };
  };

  const takeShared = async (name: string, shared: string, started: Map<string, string>): Promise<void> => {
    await putFile(dir, name, await git(["cat-file", "blob", shared]));
    await writeStarted(started.set(name, shared));
  };

  const status = async (): Promise<{ connected: boolean; files: TeamFile[] }> => {
    const started = await readStarted();
    if (!started) return { connected: false, files: [] };
    const shared = await sharedFiles();
    const here = (await readdir(dir)).filter(isSaveName);
    const files = await Promise.all(
      [...new Set([...shared.keys(), ...here])].map(async (name): Promise<TeamFile> => {
        const data = await localCopy(name);
        const id = shared.get(name);
        const last = id ? await text(["log", "-1", "--format=%an%x00%aI%x00%s", SHARED, "--", name]) : "";
        const [who = "", when = "", note = ""] = last.split("\0");
        const local = data && blobId(data);
        // sent by a push whose answer was lost, or the same change made twice
        if (id && local === id) started.set(name, id);
        return { name, state: stateOf(local, started.get(name), id), shared: id ?? null, who, when, note };
      }),
    );
    await writeStarted(started);
    return { connected: true, files: files.sort((a, b) => a.name.localeCompare(b.name)) };
  };

  /** One more commit on top of the team's, with this one file changed. */
  const commit = async (name: string, data: Buffer, note: string, who: string): Promise<string> => {
    const parent = await sharedTip();
    const index = join(repo, "sharing.index");
    const env = { GIT_INDEX_FILE: index };
    await rm(index, { force: true });
    try {
      const id = await text(["hash-object", "-w", "--stdin"], { input: data });
      if (parent) await git(["read-tree", parent], { env });
      await git(["update-index", "--add", "--cacheinfo", `100644,${id},${name}`], { env });
      const tree = await text(["write-tree"], { env });
      const email = await text(["config", "user.email"]).catch(() => "harness-designer@localhost");
      return await text(["commit-tree", tree, ...(parent ? ["-p", parent] : [])], {
        input: Buffer.from(note),
        env: {
          GIT_AUTHOR_NAME: who,
          GIT_AUTHOR_EMAIL: email,
          GIT_COMMITTER_NAME: who,
          GIT_COMMITTER_EMAIL: email,
        },
      });
    } finally {
      await rm(index, { force: true });
    }
  };

  const share = async (name: string, note: string, who: string): Promise<void> => {
    await need();
    if (who) await git(["config", "user.name", who]);
    const author = who || (await text(["config", "user.name"]).catch(() => ""));
    if (!author) throw new Refused("name");
    for (let tries = 1; ; tries++) {
      await fetchShared();
      const { started, data, shared, state } = await lookAt(name);
      if (!data) throw new Refused("missing");
      if (state === "same") return;
      if (state === "behind" || state === "conflict") throw new Refused("conflict");
      if (!shared) {
        // on Windows and on a Mac the two would be one file
        const twin = [...(await sharedFiles()).keys()].find((n) => n.toLowerCase() === name.toLowerCase());
        if (twin) throw new Refused("taken", twin);
      }
      const made = await commit(name, data, note || `Update ${name.replace(/\.json$/i, "")}`, author);
      try {
        await git(["push", "--quiet", "--no-verify", await url(), `${made}:refs/heads/${BRANCH}`], {
          timeout: NETWORK_MS,
        });
      } catch (err) {
        if (isOvertaken(err) && tries < PUSH_TRIES) continue;
        throw err;
      }
      await git(["update-ref", SHARED, made]);
      await writeStarted(started.set(name, blobId(data)));
      return;
    }
  };

  const connect = async (): Promise<void> => {
    await mkdir(repo, { recursive: true });
    await runGit(repo, ["init", "--quiet", "--bare", "."]);
    await fetchShared();
    if (!(await readStarted())) await writeStarted(new Map());
  };

  const history = async (
    name: string,
  ): Promise<{ id: string; who: string; when: string; note: string }[]> => {
    await need();
    if (!(await sharedTip())) return [];
    const log = await text([
      "log",
      `-${HISTORY_LENGTH}`,
      // a version that took the file away has nothing to go back to
      "--diff-filter=AMT",
      "--format=%H%x00%an%x00%aI%x00%s",
      SHARED,
      "--",
      name,
    ]);
    return log
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [id = "", who = "", when = "", note = ""] = line.split("\0");
        return { id, who, when, note };
      });
  };

  const run = async (op: string, input: unknown): Promise<unknown> => {
    const given = (input ?? {}) as Record<string, unknown>;
    const word = (key: string): string => (typeof given[key] === "string" ? given[key].trim() : "");
    if (op === "status") return status();
    if (op === "connect") {
      await connect();
      return status();
    }
    if (op === "check") {
      await need();
      await fetchShared(given.quiet === true);
      return status();
    }
    const { name } = given;
    if (!isSaveName(name)) throw new Refused("request");
    if (op === "share") {
      await share(name, word("note"), word("who"));
      return status();
    }
    if (op === "history") return { versions: await history(name) };
    if (op === "open") {
      // what is here can be opened without a connection
      const offline = await fetchShared().then(
        () => false,
        () => true,
      );
      const { started, data, shared, state } = await lookAt(name);
      if (shared && (state === "absent" || state === "behind")) await takeShared(name, shared, started);
      else if (!data) throw new Refused("missing");
      return { ...(await status()), offline };
    }
    if (op === "take") {
      const { started, shared } = await lookAt(name);
      if (!shared) throw new Refused("missing");
      await takeShared(name, shared, started);
      return status();
    }
    if (op === "copy") {
      const { to } = given;
      const { started, data, shared } = await lookAt(name);
      if (!isSaveName(to) || !data || !shared) throw new Refused("request");
      const names = [...(await sharedFiles()).keys(), ...(await readdir(dir))];
      const twin = names.find((n) => n.toLowerCase() === to.toLowerCase());
      if (twin) throw new Refused("taken", twin);
      await putFile(dir, to, data);
      await takeShared(name, shared, started);
      return status();
    }
    if (op === "restore") {
      const version = word("version");
      if (!/^[0-9a-f]{40}$/.test(version)) throw new Refused("request");
      const old = await git(["cat-file", "blob", `${version}:${name}`]);
      const { started, shared, state } = await lookAt(name);
      await putFile(dir, name, old);
      // with nothing of this computer's in it, it counts as an edit of what the team has now
      if (shared && (state === "absent" || state === "behind")) await writeStarted(started.set(name, shared));
      return status();
    }
    throw new Refused("request");
  };

  // one at a time: they share the repository and the note of what each copy started from
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const mine = last.then(job, job);
    last = mine.catch(() => undefined);
    return mine;
  };

  return async (op, input) => {
    // saving goes on while the network is slow
    if (op === "read" || op === "write") return answerSaves(dir, op, input);
    try {
      return { status: 200, body: await inTurn(() => run(op, input)) };
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      return { status: 409, body: { error: err.problem, detail: err.message } };
    }
  };
}

export const teamFolder = (dir: string, url: () => Promise<string>): Plugin =>
  pageServer("harness-team", TEAM_PATH, createTeam(dir, url));
