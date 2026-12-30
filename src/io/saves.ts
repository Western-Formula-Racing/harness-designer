/**
 * The `saves` and `team-saves` folders of the project, for a page run from it (see
 * `saves.plugin.ts` and `team.plugin.ts`): files that can be written in place where the browser does
 * not let a page write to one of its own.
 */
import type { FileHandleLike } from "./diskfile";

const SAVES = "__saves/";
const TEAM = "__team/";

/** A request to the project's own server, whatever it answers. */
const post = (path: string, input: object): Promise<Response> =>
  fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-harness-saves": "1" },
    body: JSON.stringify(input),
  });

/** For what cannot be asked of the team's folder: `problem` says why, in a word. */
export class TeamError extends Error {
  constructor(
    readonly problem: string,
    detail = "",
  ) {
    super(detail || problem);
  }
}

export async function askTeam<T>(op: string, input: object = {}): Promise<T> {
  const res = await post(TEAM + op, input);
  const body = (await res.json()) as { error?: string; detail?: string };
  if (!res.ok) throw new TeamError(body.error ?? "failed", body.detail);
  return body as T;
}

async function ask<T>(root: string, op: string, input: object = {}): Promise<T> {
  const res = await post(root + op, input);
  if (!res.ok) throw new Error(`${root}${op}: ${res.status}`);
  return (await res.json()) as T;
}

/** Only the project's own server has the folders: the published site is not asked. */
export const onOwnServer = (): boolean =>
  typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/** The drawings in the folder, the latest first, or null when there is no such folder to ask. */
export async function listSaves(): Promise<string[] | null> {
  if (!onOwnServer()) return null;
  try {
    const files = await ask<{ name: string }[]>(SAVES, "list");
    return Array.isArray(files) ? files.map((f) => f.name) : null;
  } catch {
    return null;
  }
}

/** A file of the folder, used as the ones the browser gives are. */
const handleIn = (root: string, name: string): FileHandleLike => ({
  name,
  async getFile() {
    const { text, modified } = await ask<{ text: string; modified: number }>(root, "read", { name });
    return new File([text], name, { lastModified: Math.round(modified) });
  },
  createWritable() {
    let text = "";
    return Promise.resolve({
      write: (data: string) => {
        text += data;
        return Promise.resolve();
      },
      close: async () => void (await ask(root, "write", { name, text })),
    });
  },
  queryPermission: () => Promise.resolve("granted" as const),
  requestPermission: () => Promise.resolve("granted" as const),
});

export const saveHandle = (name: string): FileHandleLike => handleIn(SAVES, name);
/** This computer's copy of a drawing of the team. */
export const teamHandle = (name: string): FileHandleLike => handleIn(TEAM, name);

/** What was typed as a file name: without what a file cannot be called, and with its ending. */
export function saveNameFrom(typed: string): string {
  const base = typed
    .replace(/\.json$/i, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 100)
    .trim();
  return base && `${base}.json`;
}
