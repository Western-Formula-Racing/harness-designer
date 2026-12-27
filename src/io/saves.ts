/**
 * The `saves` folder of the project, for a page run from it (see
 * `saves.plugin.ts`): files that can be written in place where the browser does
 * not let a page write to one of its own.
 */
import type { FileHandleLike } from "./diskfile";

const ROOT = "__saves/";

async function ask<T>(op: string, input: object = {}): Promise<T> {
  const res = await fetch(ROOT + op, {
    method: "POST",
    headers: { "content-type": "application/json", "x-harness-saves": "1" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`saves/${op}: ${res.status}`);
  return (await res.json()) as T;
}

/** The drawings in the folder, the latest first, or null when there is no such folder to ask. */
export async function listSaves(): Promise<string[] | null> {
  // only the project's own server has it: the published site is not asked
  if (typeof location === "undefined" || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname))
    return null;
  try {
    const files = await ask<{ name: string }[]>("list");
    return Array.isArray(files) ? files.map((f) => f.name) : null;
  } catch {
    return null;
  }
}

/** A file of the folder, used as the ones the browser gives are. */
export const saveHandle = (name: string): FileHandleLike => ({
  name,
  async getFile() {
    const { text, modified } = await ask<{ text: string; modified: number }>("read", { name });
    return new File([text], name, { lastModified: Math.round(modified) });
  },
  createWritable() {
    let text = "";
    return Promise.resolve({
      write: (data: string) => {
        text += data;
        return Promise.resolve();
      },
      close: async () => void (await ask("write", { name, text })),
    });
  },
  queryPermission: () => Promise.resolve("granted" as const),
  requestPermission: () => Promise.resolve("granted" as const),
});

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
