/**
 * The menu. Its items run commands of the page by id (`src/ui/commands.ts`).
 *
 * A key must run its command once, and the page already answers to its own keys,
 * with rules the menu does not know: not while typing, not behind a dialog. So
 * the menu shows those keys and never acts on them. Windows and Linux can be told
 * so item by item. macOS cannot: there the menu gets the keys the page has left
 * alone, and `shortcutsStayInPage` keeps these from it.
 */
import { app, ipcMain, Menu } from "electron";
import type { BrowserWindow, MenuItemConstructorOptions, WebContents } from "electron";
import { fromPage } from "./ipc";

const mac = process.platform === "darwin";

type EditAction = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";
const EDIT_ACTIONS: readonly string[] = ["undo", "redo", "cut", "copy", "paste", "selectAll"];

export function buildMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  /** The keys that belong to the page. */
  const pageKeys = new Set<string>();

  const command = (label: string, id: string): MenuItemConstructorOptions => ({
    label,
    click: () => contents.send("desktop:command", id),
  });
  const pageCommand = (label: string, id: string, key: string): MenuItemConstructorOptions => {
    pageKeys.add(key);
    return { ...command(label, id), accelerator: key, registerAccelerator: false };
  };
  // Not roles: a role acts on text only, and on the sheet these are the commands of the page.
  // The keys reach a field by themselves, but on macOS only through the menu.
  const edit = (
    label: string,
    action: EditAction,
    key: string,
    id: string | null,
  ): MenuItemConstructorOptions => ({
    label,
    accelerator: key,
    registerAccelerator: false,
    click: () => {
      // a system dialog over the window: its own fields are the ones being typed in
      if (mac && !window.isFocused()) Menu.sendActionToFirstResponder(`${action}:`);
      else contents.send("desktop:edit", action, id);
    },
  });
  const separator: MenuItemConstructorOptions = { type: "separator" };

  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: "appMenu" } as const] : []),
    {
      label: "&File",
      submenu: [
        command("&New", "doc.new"),
        pageCommand("&Open…", "doc.open", "CmdOrCtrl+O"),
        separator,
        pageCommand("&Save", "doc.save", "CmdOrCtrl+S"),
        pageCommand("Save &As…", "doc.saveAs", "CmdOrCtrl+Shift+S"),
        command("&Reload from File", "doc.reload"),
        separator,
        {
          label: "&Export",
          submenu: [
            command("&SVG…", "export.svg"),
            command("&PNG…", "export.png"),
            command("&Excel…", "export.xlsx"),
            command("Wire List (&CSV)…", "export.csv"),
          ],
        },
        pageCommand("&Print…", "export.print", "CmdOrCtrl+P"),
        ...(mac ? [] : [separator, { role: "quit" } as const]),
      ],
    },
    {
      label: "&Edit",
      submenu: [
        edit("&Undo", "undo", "CmdOrCtrl+Z", "edit.undo"),
        edit("&Redo", "redo", mac ? "Cmd+Shift+Z" : "Ctrl+Y", "edit.redo"),
        separator,
        // the sheet has no command to cut, nor one to select everything
        edit("Cu&t", "cut", "CmdOrCtrl+X", null),
        edit("&Copy", "copy", "CmdOrCtrl+C", "edit.copy"),
        edit("&Paste", "paste", "CmdOrCtrl+V", "edit.paste"),
        edit("Select &All", "selectAll", "CmdOrCtrl+A", null),
        separator,
        pageCommand("&Find…", "edit.find", "CmdOrCtrl+F"),
        // on macOS its key is the one that hides the app
        mac ? command("Replace…", "edit.replace") : pageCommand("R&eplace…", "edit.replace", "Ctrl+H"),
      ],
    },
    {
      label: "&View",
      submenu: [
        // The page has no use for these keys, so here the menu does act on them. In a browser they
        // enlarge the page; here they are for the drawing.
        { ...command("Zoom &In", "view.zoomIn"), accelerator: "CmdOrCtrl+Plus" },
        // the same key without Shift
        { ...command("Zoom In", "view.zoomIn"), accelerator: "CmdOrCtrl+=", visible: false },
        { ...command("Zoom &Out", "view.zoomOut"), accelerator: "CmdOrCtrl+-" },
        { ...command("&Fit to Window", "view.fit"), accelerator: "CmdOrCtrl+0" },
        separator,
        command("&Board", "view.board"),
        command("&Schematic", "view.schematic"),
        command("Side &by Side", "view.split"),
        separator,
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const]),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [pageCommand("&Guide", "app.guide", "F1"), ...(mac ? [] : [{ role: "about" } as const])],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (mac) shortcutsStayInPage(contents, pageKeys);

  ipcMain.on("desktop:edit-text", (event, action: unknown) => {
    if (fromPage(event) && typeof action === "string" && EDIT_ACTIONS.includes(action))
      contents[action as EditAction]();
  });
}

/** The page sees a key first, and the menu only if the page let it go: for these keys it never does. */
function shortcutsStayInPage(contents: WebContents, keys: ReadonlySet<string>): void {
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // the page has a command on it, but Cmd+H belongs to the system
    if (input.meta && !input.control && !input.alt && !input.shift && input.key.toLowerCase() === "h") {
      event.preventDefault();
      app.hide();
      return;
    }
    const name = `${input.meta ? "CmdOrCtrl+" : ""}${input.shift ? "Shift+" : ""}${input.key.toUpperCase()}`;
    contents.setIgnoreMenuShortcuts(!input.alt && !input.control && keys.has(name));
  });
}

/** Right click in a field, or on selected text, where the page has no menu of its own. */
export function editOnRightClick(window: BrowserWindow): void {
  window.webContents.on("context-menu", (_event, { isEditable, selectionText }) => {
    if (!isEditable && !selectionText.trim()) return;
    Menu.buildFromTemplate([
      ...(isEditable ? [{ role: "cut" } as const] : []),
      { role: "copy" },
      ...(isEditable ? [{ role: "paste" } as const, { role: "selectAll" } as const] : []),
    ]).popup({ window });
  });
}
