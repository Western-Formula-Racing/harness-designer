/**
 * What the desktop app gives the page: the contract between the Electron side
 * (`desktop/`) and the page (`src/io/desktop.ts`). Both import it from here, so
 * neither can change it alone. In a browser `window.harnessDesktop` is missing.
 *
 * The page never gets the file system: it can name only files the person has
 * picked in a system dialog, now or an earlier time the app was run.
 */

/** Where the page is served from. It never changes: what the page keeps is filed under it. */
export const DESKTOP_ORIGIN = "app://harness-designer";

export interface DesktopFile {
  /** absolute path, as the system gave it */
  path: string;
  /** the last part of it, to show */
  name: string;
}

export interface DesktopBridge {
  readonly platform: "darwin" | "win32" | "linux";
  /** System dialog for a drawing to open; null when dismissed. */
  openDialog(): Promise<DesktopFile | null>;
  /** System dialog for where to save, which asks about overwriting; null when dismissed. */
  saveDialog(suggestedName: string): Promise<DesktopFile | null>;
  /** The file, if it was picked before and is still there; null otherwise. */
  known(path: string): Promise<DesktopFile | null>;
  /** What tells whether the file has changed, without reading it: on a network drive that can be slow. */
  stat(path: string): Promise<{ modified: number; size: number }>;
  /** Rejects for a file that was not picked, or cannot be read. `modified` is in milliseconds. */
  read(path: string): Promise<{ text: string; modified: number }>;
  /** Writes the whole file, all or nothing. Rejects for a file that was not picked, or cannot be written. */
  write(path: string, text: string): Promise<{ modified: number }>;
  /** A menu item was chosen: the id of a command of the registry. Returns how to stop listening. */
  onCommand(listener: (id: string) => void): () => void;
  /** Run before the window closes, which waits for it, up to a few seconds. One listener. */
  onClosing(listener: () => Promise<void>): void;
}

declare global {
  interface Window {
    harnessDesktop?: DesktopBridge;
  }
}
