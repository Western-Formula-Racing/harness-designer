/** The desktop app: one window with the page of the browser version in it. */
import { app } from "electron";
import type { BrowserWindow } from "electron";
import { join } from "node:path";
import { createFiles } from "./files";
import { handlePage } from "./ipc";
import { buildMenu, editOnRightClick } from "./menu";
import { registerScheme, servePage } from "./protocol";
import { createWindow, loadPage } from "./window";

// the tests give each run a folder of its own; it also decides what counts as a second launch
const testData = process.env["HARNESS_USER_DATA"];
if (testData && !app.isPackaged) app.setPath("userData", testData);

let window: BrowserWindow | undefined;

function start(): void {
  window = createWindow();
  servePage(window.webContents.session, join(import.meta.dirname, "web"));
  handlePage(window, createFiles({ grantsFile: join(app.getPath("userData"), "files.json") }));
  buildMenu(window);
  editOnRightClick(window);
  loadPage(window);
}

if (app.requestSingleInstanceLock()) {
  registerScheme();
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  // the Dock icon, which by itself does not bring back a minimised window
  app.on("activate", () => {
    if (window && !window.isDestroyed() && window.isMinimized()) window.restore();
  });
  // on every system: there is nothing to do in the app without its window
  app.on("window-all-closed", () => app.quit());
  app
    .whenReady()
    .then(start)
    .catch((err: unknown) => {
      console.error("[harness] the app did not start", err);
      app.exit(1);
    });
} else {
  app.quit();
}
