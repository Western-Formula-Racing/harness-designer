/**
 * The few things the app itself remembers from one run to the next: where the
 * window was, and the folder last used in a dialog. Losing them costs nothing,
 * so a file that cannot be read or written is no reason to stop.
 */
import { app } from "electron";
import type { Rectangle } from "electron";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface State {
  bounds?: Rectangle;
  maximized?: boolean;
  folder?: string;
}

const file = (): string => join(app.getPath("userData"), "window.json");

let state: State | undefined;

function parse(text: string): State {
  const { bounds, maximized, folder } = (JSON.parse(text) ?? {}) as State;
  const usable =
    !!bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Number.isSafeInteger(n));
  return {
    ...(usable ? { bounds } : {}),
    maximized: maximized === true,
    ...(typeof folder === "string" ? { folder } : {}),
  };
}

export function recall(): State {
  if (state) return state;
  try {
    state = parse(readFileSync(file(), "utf8"));
  } catch {
    // the first run, or a file cut short
    state = {};
  }
  return state;
}

export function remember(change: State): void {
  state = { ...recall(), ...change };
  try {
    writeFileSync(file(), JSON.stringify(state));
  } catch (err) {
    console.warn("[harness] window.json not written", err);
  }
}

/** Where a dialog starts: the folder last used, or Documents when it is gone. */
export function startFolder(): string {
  const { folder } = recall();
  try {
    if (folder && statSync(folder).isDirectory()) return folder;
  } catch {
    // a stick taken out, a folder renamed
  }
  return app.getPath("documents");
}
