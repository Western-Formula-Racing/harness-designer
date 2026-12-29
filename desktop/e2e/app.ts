/**
 * What the tests share: the real app, started on a folder of its own, with the
 * system dialogs answered by the test instead of a person.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, expect, test as base } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { AppContext } from "@/app/context";
import type { DesktopBridge } from "@/app/desktop";
import type { Store } from "@/core/store";

/** What the main process keeps for the test while the app runs. */
interface Recorded {
  /** answers of the system dialogs: a path, or null for a dialog that is dismissed */
  open: string | null;
  save: string | null;
  opens: number;
  saves: number;
  /** addresses handed to the system browser */
  external: string[];
  /** message boxes the main process put up, which would otherwise wait for a person */
  boxes: string[];
}

declare global {
  // a global of the main process, which `var` is the only way to declare
  var e2e: Recorded;
  interface Window {
    harness: { app: AppContext; store: Store };
    harnessDesktop?: DesktopBridge;
  }
}

const build = join(import.meta.dirname, "..", "build");
/** Outside Electron the package is the path of its binary. */
export const electronBinary = createRequire(import.meta.url)("electron") as unknown as string;

/** Chromium refuses its own sandbox to root, and CI machines often cannot offer it. */
const needsNoSandbox = process.platform === "linux" && (process.getuid?.() === 0 || !!process.env["CI"]);
export const launchArgs = [build, ...(needsNoSandbox ? ["--no-sandbox"] : [])];

/** The app running, once. */
export class Run {
  private readonly exited: Promise<void>;
  private gone = false;

  constructor(
    readonly electron: ElectronApplication,
    readonly page: Page,
    /** everything the page complained about, from its first line */
    readonly problems: string[],
  ) {
    this.exited = new Promise((resolve) => {
      const done = (): void => {
        this.gone = true;
        resolve();
      };
      if (electron.process().exitCode !== null) done();
      else electron.process().once("exit", done);
    });
  }

  /** One undoable edit, one that shows in the file and is easy to tell from another. */
  edit(title: string): Promise<void> {
    return this.page.evaluate((value) => {
      window.harness.store.edit((doc) => void (doc.meta.title = value));
    }, title);
  }

  title(): Promise<string> {
    return this.page.evaluate(() => window.harness.store.doc.meta.title);
  }

  command(id: string): Promise<void> {
    return this.page.evaluate((value) => window.harness.app.commands.run(value), id);
  }

  file(): Promise<{ attached: boolean; name: string | null; autosaving: boolean; stale: boolean }> {
    return this.page.evaluate(() => {
      const { attached, name, autosaving, stale } = window.harness.app.file;
      return { attached, name, autosaving, stale };
    });
  }

  /** How the next system dialogs are answered. */
  answer(answers: Partial<Pick<Recorded, "open" | "save">>): Promise<void> {
    return this.electron.evaluate((_, given) => void Object.assign(globalThis.e2e, given), answers);
  }

  recorded(): Promise<Recorded> {
    return this.electron.evaluate(() => globalThis.e2e);
  }

  /** Save As into `path`, through the command a person would use. */
  async saveAs(path: string): Promise<void> {
    await this.answer({ save: path });
    await this.command("doc.saveAs");
    await expect.poll(() => this.file()).toMatchObject({ attached: true, autosaving: true });
    await expect.poll(() => existsSync(path)).toBe(true);
  }

  /** Leaves as a person does, by the window or by the Quit command, and waits for the process to end. */
  async quit(how: "window" | "app" = "window"): Promise<void> {
    await this.electron.evaluate(({ app, BrowserWindow }, by) => {
      // after this call has answered, or its answer would be lost with the process
      setImmediate(() => {
        if (by === "app") app.quit();
        else for (const win of BrowserWindow.getAllWindows()) win.close();
      });
    }, how);
    await expect.poll(() => this.gone, { message: "the app ends", timeout: 15_000 }).toBe(true);
    await this.exited;
  }

  /** For the end of a test, whatever state it left the app in. */
  async stop(): Promise<void> {
    if (this.gone) return;
    // not a kill, which leaves the processes the app has started writing in the folder to be deleted
    await this.electron.evaluate(({ app }) => void setImmediate(() => app.exit(0))).catch(() => undefined);
    const stuck = setTimeout(() => this.electron.process().kill("SIGKILL"), 5000);
    await this.exited;
    clearTimeout(stuck);
  }
}

export interface Desk {
  /** where the test keeps its drawings */
  folder: string;
  userData: string;
  path(name: string): string;
  start(...extraArgs: string[]): Promise<Run>;
  /** the environment the app is started with */
  env: Record<string, string>;
}

export const test = base.extend<{ desk: Desk }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the names out of the braces
  desk: async ({}, use) => {
    // the real path: on a Mac the temporary folder is behind a link
    const root = realpathSync(mkdtempSync(join(tmpdir(), "harness-e2e-")));
    const folder = join(root, "drawings");
    const userData = join(root, "user data");
    mkdirSync(folder);
    mkdirSync(userData);
    const env: Record<string, string> = { HARNESS_USER_DATA: userData };
    for (const [key, value] of Object.entries(process.env)) {
      // set by whatever runs the tests from Electron itself, it would start plain Node
      if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") env[key] ??= value;
    }
    env["HARNESS_USER_DATA"] = userData;

    const runs: Run[] = [];
    const start = async (...extraArgs: string[]): Promise<Run> => {
      const electron = await _electron.launch({
        executablePath: electronBinary,
        args: [...launchArgs, ...extraArgs],
        env,
      });
      const problems: string[] = [];
      const listen = (page: Page): void => {
        page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
        page.on("console", (message) => {
          if (message.type() === "error" || message.type() === "warning")
            problems.push(`console ${message.type()}: ${message.text()} (${message.location().url})`);
        });
      };
      electron.on("window", listen);
      await electron.evaluate(({ dialog, shell }) => {
        const kept: Recorded = { open: null, save: null, opens: 0, saves: 0, external: [], boxes: [] };
        globalThis.e2e = kept;
        dialog.showOpenDialog = () => {
          kept.opens++;
          return Promise.resolve({
            canceled: kept.open === null,
            filePaths: kept.open === null ? [] : [kept.open],
          });
        };
        dialog.showSaveDialog = () => {
          kept.saves++;
          return Promise.resolve({ canceled: kept.save === null, filePath: kept.save ?? "" });
        };
        dialog.showMessageBox = (...args: unknown[]) => {
          kept.boxes.push(JSON.stringify(args.at(-1)));
          return Promise.resolve({ response: 0, checkboxChecked: false });
        };
        dialog.showErrorBox = (title, content) => void kept.boxes.push(`${title}: ${content}`);
        shell.openExternal = (url) => {
          kept.external.push(url);
          return Promise.resolve();
        };
      });
      const page = await electron.firstWindow();
      const run = new Run(electron, page, problems);
      runs.push(run);
      await page.waitForFunction(() => window.harness !== undefined);
      return run;
    };

    await use({ folder, userData, path: (name) => join(folder, name), start, env });

    for (const run of runs) await run.stop();
    // on Windows a file of a process that has just ended can stay locked a moment longer
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
});

/** The title in a drawing on disk; null for a file that is missing or is not a drawing. */
export function titleIn(path: string): string | null {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { meta: { title: string } }).meta.title;
  } catch {
    return null;
  }
}

/** The drawing at `path` as some other program would change it. */
export function changeOutside(path: string, title: string): string {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { meta: { title: string } };
  doc.meta.title = title;
  const text = JSON.stringify(doc, null, 2);
  writeFileSync(path, text);
  return text;
}

export { expect };
