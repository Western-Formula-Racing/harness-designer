/** The window: what the page in it may do, where it opens, and how it closes. */
import { app, BrowserWindow, ipcMain, nativeTheme, powerMonitor, screen, session, shell } from "electron";
import type { Rectangle, Session } from "electron";
import { extname, join } from "node:path";
import { DESKTOP_ORIGIN } from "@/app/desktop";
import { fromPage } from "./ipc";
import { isPage, pathOf } from "./protocol";
import { recall, remember, startFolder } from "./state";

/** How long a closing window waits for the page to put its drawing away. */
const CLOSING_MS = 4000;

const SMALLEST = { width: 640, height: 480 };

/** Where the window was, moved and cut to fit the nearest screen there is now. */
function openingBounds(): Partial<Rectangle> {
  const { bounds } = recall();
  if (!bounds) return { width: 1400, height: 900 };
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(Math.max(bounds.width, SMALLEST.width), area.width);
  const height = Math.min(Math.max(bounds.height, SMALLEST.height), area.height);
  return {
    width,
    height,
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
  };
}

export function createWindow(): BrowserWindow {
  limitSession(session.defaultSession);
  const window = new BrowserWindow({
    ...openingBounds(),
    minWidth: SMALLEST.width,
    minHeight: SMALLEST.height,
    // shown when there is something to see, and until then in the colour of the page
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#dedcdc",
    // the page draws the bar, and the system only its buttons on it: 40 px are left over its
    // double line, see .titlebar in src/styles/app.css
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#000000", symbolColor: "#ffffff", height: 40 },
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  });
  if (recall().maximized) window.maximize();
  const show = (): void => {
    if (!window.isDestroyed() && !window.isVisible()) window.show();
  };
  window.once("ready-to-show", show);
  // a page that fails to load leaves an empty window, which can at least be closed
  window.webContents.once("did-fail-load", show);

  keepInPage(window);
  closeInOrder(window);
  return window;
}

export function loadPage(window: BrowserWindow): void {
  window
    .loadURL(`${DESKTOP_ORIGIN}/`)
    .catch((err: unknown) => console.error("[harness] the page did not load", err));
}

/** Links out of the app open in the browser; the window itself never leaves the page. */
function keepInPage(window: BrowserWindow): void {
  const openOutside = (address: string): void => {
    if (!/^(https?|mailto):/i.test(address)) return;
    shell
      .openExternal(address)
      .catch((err: unknown) => console.error("[harness] the link did not open", err));
  };
  window.webContents.on("will-navigate", (event) => {
    // loading itself again is all it may do: another file of the app would leave no way back
    if (pathOf(event.url) === "index.html") return;
    event.preventDefault();
    openOutside(event.url);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
}

function limitSession(session: Session): void {
  // Before there is a window: the spelling checker would fetch its dictionaries from Google, for
  // fields that hold part numbers. Only having no languages stops that; switching it off does not.
  session.setSpellCheckerEnabled(false);
  session.setSpellCheckerLanguages([]);

  // the one permission the page uses: the copy button of the plugin guide
  const allowed = (permission: string, address: string): boolean =>
    permission === "clipboard-sanitized-write" && isPage(address);
  session.setPermissionRequestHandler((_contents, permission, answer, details) =>
    answer(allowed(permission, details.requestingUrl)),
  );
  session.setPermissionCheckHandler((_contents, permission, origin) => allowed(permission, origin));

  // an export: the system asks where to put it, starting from the name the page gave it
  session.on("will-download", (_event, item) => {
    const name = item.getFilename();
    const extension = extname(name).slice(1);
    item.setSaveDialogOptions({
      // without one it would be the address of the export, which means nothing to a person
      title: name,
      defaultPath: join(startFolder(), name),
      filters: extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
  });
}

/**
 * Before it closes, the window lets the page finish what it was writing. Closing
 * it is also what quitting does, and quitting is called off by a window that does
 * not close at once: it is taken up again by `window-all-closed` in main.ts.
 */
function closeInOrder(window: BrowserWindow): void {
  const contents = window.webContents;
  let waiting = false;

  /** Answered by the page, given up on, or with no page left to answer. */
  const pageDone = (): Promise<void> =>
    new Promise((resolve) => {
      if (contents.isCrashed()) return resolve();
      ipcMain.on("desktop:closed-ready", (event) => {
        if (fromPage(event)) resolve();
      });
      contents.once("render-process-gone", () => resolve());
      setTimeout(resolve, CLOSING_MS);
      contents.send("desktop:closing");
    });

  window.on("close", (event) => {
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    remember({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    void pageDone().then(() => {
      contents.session.flushStorageData();
      // not `close`, which a page can refuse
      window.destroy();
    });
  });

  // The system is shutting down. macOS and Linux wait for an app that asks them to and then quits.
  powerMonitor.on("shutdown", (event?: Electron.Event) => {
    event?.preventDefault();
    app.quit();
  });
  // Windows waits for nobody for long, and closes no window: the page gets what time there is.
  window.on("query-session-end", () => contents.send("desktop:closing"));
}
