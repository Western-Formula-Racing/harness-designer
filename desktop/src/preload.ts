/**
 * The bridge of `src/app/desktop.ts`, and nothing more: the page never sees
 * `ipcRenderer`, nor the events that come with a message.
 */
import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "@/app/desktop";

const commandListeners = new Set<(id: string) => void>();
let closing: (() => Promise<void>) | undefined;

const runCommand = (id: string): void => {
  for (const listener of [...commandListeners]) listener(id);
};

/** Electron puts its own words before the reason, and the page shows the reason to a person. */
async function ask<T>(channel: string, ...args: string[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message.replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, ""), {
      cause: err,
    });
  }
}

const bridge: DesktopBridge = {
  platform: process.platform as DesktopBridge["platform"],
  openDialog: () => ask("desktop:open"),
  saveDialog: (suggestedName) => ask("desktop:save", suggestedName),
  known: (path) => ask("desktop:known", path),
  stat: (path) => ask("desktop:stat", path),
  read: (path) => ask("desktop:read", path),
  write: (path, text) => ask("desktop:write", path, text),
  onCommand(listener) {
    commandListeners.add(listener);
    return () => void commandListeners.delete(listener);
  },
  onClosing(listener) {
    closing = listener;
  },
};

contextBridge.exposeInMainWorld("harnessDesktop", bridge);

ipcRenderer.on("desktop:command", (_event, id: string) => runCommand(id));

/* The Edit menu means the text while the keyboard is in a field, and the sheet otherwise. Only the
   page knows which, by the same rule as `src/ui/keyboard.ts`. */

function inField(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable;
}

const textSelected = (): boolean => (window.getSelection()?.toString().trim() ?? "") !== "";

ipcRenderer.on("desktop:edit", (_event, action: string, id: string | null) => {
  if (inField() || (action === "copy" && textSelected())) ipcRenderer.send("desktop:edit-text", action);
  else if (id) runCommand(id);
});

ipcRenderer.on("desktop:closing", () => {
  // with nobody listening there is nothing to wait for, and the window must not wait in vain
  void Promise.resolve()
    .then(() => closing?.())
    .catch((err: unknown) => console.error("[harness] closing", err))
    .then(() => ipcRenderer.send("desktop:closed-ready"));
});
