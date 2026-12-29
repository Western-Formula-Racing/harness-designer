/**
 * The page inside the desktop app.
 *
 * The rest of the page does not know where it runs: here the app's own dialogs
 * and files are made to look like the ones a browser gives, and what the window
 * says (a menu item was chosen, it is about to close) is passed on. In a browser
 * there is no bridge, and nothing here is used.
 */
import type { DesktopBridge, DesktopFile } from "@/app/desktop";
import type { FileHandleLike } from "./diskfile";

/** A file of the app, which can be found again by its path. */
export type DesktopHandle = FileHandleLike & { readonly path: string };

/** How long closing may wait for the last write: a little less than the window waits for the page. */
const CLOSING_MS = 3500;

/** What went wrong, without what Electron puts in front of it on its way here. */
async function plainly<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    throw new Error(text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ""), {
      cause: err,
    });
  }
}

/** A file the person picked, used as the ones a browser gives are. */
export const desktopHandle = (bridge: DesktopBridge, file: DesktopFile): DesktopHandle => ({
  name: file.name,
  path: file.path,
  async getFile() {
    try {
      const { modified, size } = await plainly(bridge.stat(file.path));
      // read only when asked for: the file is looked at every two seconds, and is mostly the same
      const text = async (): Promise<string> => (await plainly(bridge.read(file.path))).text;
      return { name: file.name, lastModified: modified, size, text };
    } catch (err) {
      // what a browser says of a file that is no longer there
      if (!(await bridge.known(file.path))) throw new DOMException("the file is gone", "NotFoundError");
      throw err;
    }
  },
  createWritable() {
    let text = "";
    return Promise.resolve({
      write: (data: string) => {
        text += data;
        return Promise.resolve();
      },
      close: async () => void (await plainly(bridge.write(file.path, text))),
    });
  },
  queryPermission: () => Promise.resolve("granted" as const),
  requestPermission: () => Promise.resolve("granted" as const),
});

/** The path of a file of the app; null for a file a browser gave. */
export const pathOf = (handle: FileHandleLike): string | null =>
  "path" in handle && typeof handle.path === "string" ? handle.path : null;

/** The file at a path kept from before, or null when it is gone, or there is no app to ask. */
export async function knownFile(path: string): Promise<FileHandleLike | null> {
  const bridge = typeof window === "undefined" ? undefined : window.harnessDesktop;
  const file = await bridge?.known(path);
  return bridge && file ? desktopHandle(bridge, file) : null;
}

/**
 * Puts the app's dialogs where the page looks for the browser's. It has to come
 * before the file session is made, which looks once at whether there are any.
 */
export function installDesktopPickers(bridge: DesktopBridge): void {
  const handleOf = (file: DesktopFile | null): DesktopHandle => {
    // what a browser says of a dialog that was closed without choosing
    if (!file) throw new DOMException("nothing was picked", "AbortError");
    return desktopHandle(bridge, file);
  };
  Object.assign(window, {
    showOpenFilePicker: async () => [handleOf(await plainly(bridge.openDialog()))],
    showSaveFilePicker: async (options?: { suggestedName?: string }) =>
      handleOf(await plainly(bridge.saveDialog(options?.suggestedName ?? ""))),
  });
}

/** Commands that, while text is being typed, mean the text and not the drawing. */
const TEXT_COMMANDS = new Set([
  "edit.undo",
  "edit.redo",
  "edit.redo.alt",
  "edit.copy",
  "edit.paste",
  "edit.delete",
  "edit.delete.alt",
]);

/** The field the keyboard is in, if it is in one: the same rule as `src/ui/keyboard.ts`. */
function activeField(): HTMLElement | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return null;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable ? el : null;
}

export interface DesktopListeners {
  /** runs a command of the registry, which looks by itself at whether it is available */
  run(id: string): void;
  /** a modal window is open, and what is behind it must not be touched */
  isDialogOpen(): boolean;
  /** writes what is still waiting to be written */
  finish(): Promise<void>;
}

/** Listens to the window: its menu, and its closing. */
export function listenToDesktop(bridge: DesktopBridge, page: DesktopListeners): void {
  bridge.onCommand((id) => {
    if (page.isDialogOpen()) return;
    const field = activeField();
    if (field && TEXT_COMMANDS.has(id)) return;
    // what is being typed becomes part of the drawing, or Save would leave it out;
    // looking at the drawing from closer up is no reason to stop typing
    if (!id.startsWith("view.")) field?.blur();
    page.run(id);
  });

  bridge.onClosing(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      activeField()?.blur();
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSING_MS)));
      await Promise.race([page.finish(), late]);
    } catch (err) {
      // the window closes all the same: the drawing is kept beside the file as well
      console.error("[harness] closing failed", err);
    } finally {
      clearTimeout(timer);
    }
  });
}

/** The few messages that would not be true here, most of them for naming the browser. */
export const DESKTOP_MESSAGES = {
  en: {
    // said while the dialog asking where to put it is still open
    "toast.exported": "Choose where to save the file.",
    "toast.storageFull": "Autosave failed: the app's storage is full. Save to a file.",
    "toast.storageOff": "Autosave is not available. Save to a file.",
    "topbar.file.none.tip":
      "Autosave only keeps a copy inside the app. Open or Save to link a file on disk and have every edit written to it.",
    "module.keep.tip": "Keeps it in the app, to insert in other drawings",
    "module.board.help":
      "In Altium: Design → Netlist For Project → Protel. It is read here in the app and sent nowhere.",
  },
  it: {
    "toast.exported": "Scegli dove salvare il file.",
    "toast.storageFull": "Salvataggio automatico non riuscito: spazio dell'app esaurito. Salva su file.",
    "toast.storageOff": "Salvataggio automatico non disponibile. Salva su file.",
    "topbar.file.none.tip":
      "Il salvataggio automatico tiene solo una copia dentro l'app. Apri o Salva per collegare un file su disco, così ogni modifica viene salvata lì.",
    "module.keep.tip": "Lo tiene nell'app, per inserirlo in altri disegni",
    "module.board.help":
      "In Altium: Design → Netlist For Project → Protel. Viene letta qui nell'app e non è inviata da nessuna parte.",
  },
};
