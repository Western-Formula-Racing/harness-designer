/**
 * What the page may ask for. It is asked by the page alone, never by a frame
 * inside it, and the types are checked here: what crosses is only data.
 */
import { dialog, ipcMain } from "electron";
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { existsSync } from "node:fs";
import { basename, dirname, join, win32 } from "node:path";
import type { DesktopFile } from "@/app/desktop";
import type { Files } from "./files";
import { isPage } from "./protocol";
import { remember, startFolder } from "./state";

const DRAWINGS = [{ name: "Harness drawing", extensions: ["json"] }];

/** True for a message from the page itself. */
export function fromPage(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  // a frame that is gone by now has nobody to answer
  return !!frame && frame === event.sender.mainFrame && isPage(frame.url);
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("a text was expected");
  return value;
}

async function askOpen(window: BrowserWindow): Promise<string | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    defaultPath: startFolder(),
    filters: DRAWINGS,
    properties: ["openFile"],
  });
  return canceled ? null : (filePaths[0] ?? null);
}

async function mayReplace(window: BrowserWindow, path: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    message: `“${basename(path)}” already exists. Do you want to replace it?`,
    detail: "What it holds now will be lost.",
    buttons: ["Replace", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

async function askSave(window: BrowserWindow, suggested: string): Promise<string | null> {
  // only a name: the page has no say in the folder
  let defaultPath = join(startFolder(), win32.basename(suggested) || "drawing.json");
  for (;;) {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath,
      filters: DRAWINGS,
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (canceled || !filePath) return null;
    if (/\.json$/i.test(filePath)) return filePath;
    // the dialog asked about the name as it was typed, not about this one
    const path = `${filePath}.json`;
    if (!existsSync(path) || (await mayReplace(window, path))) return path;
    defaultPath = path;
  }
}

export function handlePage(window: BrowserWindow, files: Files): void {
  const handle = (channel: string, answer: (...args: unknown[]) => Promise<unknown>): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!fromPage(event)) throw new Error("not allowed");
      return answer(...args);
    });
  };
  const picked = (path: string | null): Promise<DesktopFile> | null => {
    if (path === null) return null;
    remember({ folder: dirname(path) });
    return files.grant(path);
  };

  handle("desktop:open", async () => picked(await askOpen(window)));
  handle("desktop:save", async (name) => picked(await askSave(window, text(name))));
  handle("desktop:known", async (path) => files.known(text(path)));
  handle("desktop:stat", async (path) => files.stat(text(path)));
  handle("desktop:read", async (path) => files.read(text(path)));
  handle("desktop:write", async (path, body) => files.write(text(path), text(body)));
}
