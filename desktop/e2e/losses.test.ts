/** Ways in which one drawing once took the place of another, or an edit never reached its file. */
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { expect, test, titleIn } from "./app";
import type { Run } from "./app";

/** Makes the app's reads slow, or fail, as on a drive that is far away or held by a sync client. */
function hinder(run: Run, how: { path: string; ms?: number; fail?: boolean }): Promise<void> {
  return run.electron.evaluate(({ ipcMain }, { path, ms, fail }) => {
    type Handler = (event: unknown, path: string) => Promise<unknown>;
    // Electron has no way to ask for a handler
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    for (const channel of ["desktop:read", "desktop:stat"]) {
      const real = handlers.get(channel);
      if (!real) continue;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, asked: string) => {
        if (asked === path && ms && channel === "desktop:read") await new Promise((r) => setTimeout(r, ms));
        if (asked === path && fail) throw new Error("in use");
        return real(event, asked);
      });
    }
  }, how);
}

/** A second drawing, made from the first. */
function another(from: string, to: string, title: string): void {
  writeFileSync(to, readFileSync(from, "utf8").replace(/"title": "[^"]*"/, `"title": "${title}"`));
}

/** Long enough for an autosave to have happened, for the tests where none may. */
const autosaved = (run: Run): Promise<void> => run.page.waitForTimeout(1500);

test("a file that could not be opened is not written over by the drawing on screen", async ({ desk }) => {
  const [a, b] = [desk.path("a.json"), desk.path("b.json")];
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(a);
  const notText = Buffer.from('{"meta":{"title":"caf\u00e9"}}', "latin1");
  writeFileSync(b, notText);
  await run.answer({ open: b });
  await run.command("doc.open");
  await expect(run.page.locator(".dialog")).toHaveCount(1);
  await run.page.keyboard.press("Escape");
  await run.edit("A again");
  await expect.poll(() => titleIn(a)).toBe("A again");
  expect(readFileSync(b).equals(notText)).toBe(true);
});

test("edits made while another file is being read go to their own file", async ({ desk }) => {
  const [a, b] = [desk.path("a.json"), desk.path("b.json")];
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(a);
  another(a, b, "B");
  await hinder(run, { path: b, ms: 2000 });
  await run.answer({ open: b });
  await run.command("doc.open");
  await run.edit("A, while waiting");
  await expect.poll(() => run.title()).toBe("B");
  expect(titleIn(a)).toBe("A, while waiting");
  await autosaved(run);
  expect(titleIn(b)).toBe("B");
});

test("an edit made right before opening another file is written first", async ({ desk }) => {
  const [a, b] = [desk.path("a.json"), desk.path("b.json")];
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(a);
  another(a, b, "B");
  await run.answer({ open: b });
  await run.edit("A, at the last moment");
  await run.command("doc.open");
  await expect.poll(() => run.title()).toBe("B");
  expect(titleIn(a)).toBe("A, at the last moment");
});

test("with the storage full, opening another file does not pair it with the older drawing", async ({
  desk,
}) => {
  const [a, b] = [desk.path("a.json"), desk.path("b.json")];
  const first = await desk.start();
  await first.edit("A");
  await first.saveAs(a);
  await expect
    .poll(() => first.page.evaluate(() => localStorage.getItem("harness.doc")))
    .toContain('"title":"A"');
  another(a, b, "B");
  await first.page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "harness.doc") throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await first.answer({ open: b });
  await first.command("doc.open");
  await expect.poll(() => first.title()).toBe("B");
  await first.quit();

  const second = await desk.start();
  await expect.poll(() => second.file()).toMatchObject({ attached: true });
  await second.edit("A, after coming back");
  await second.quit();
  expect(titleIn(b)).toBe("B");
});

test("a file that cannot be read is not written over unseen, and Save asks", async ({ desk }) => {
  const path = desk.path("a.json");
  const run = await desk.start();
  await run.edit("mine");
  await run.saveAs(path);
  await hinder(run, { path, fail: true });
  another(path, path, "theirs");
  await run.edit("mine again");
  await autosaved(run);
  expect(titleIn(path)).toBe("theirs");
  await expect(run.page.locator(".toast")).not.toHaveCount(0);
  await run.command("doc.save");
  await expect(run.page.locator(".dialog")).toHaveCount(1);
  expect(titleIn(path)).toBe("theirs");
});

test("a write that failed is tried again by itself", async ({ desk }) => {
  const path = desk.path("a.json");
  const run = await desk.start();
  await run.edit("one");
  await run.saveAs(path);
  await run.electron.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const real = handlers.get("desktop:write")!;
    let failed = false;
    ipcMain.removeHandler("desktop:write");
    ipcMain.handle("desktop:write", (event, ...args: unknown[]) => {
      if (failed) return real(event, ...args);
      failed = true;
      throw new Error("in use");
    });
  });
  await run.edit("two");
  await expect.poll(() => titleIn(path), { timeout: 15_000 }).toBe("two");
});

test("a file renamed by somebody else is not made again under its old name", async ({ desk }) => {
  const path = desk.path("a.json");
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(path);
  renameSync(path, desk.path("renamed.json"));
  await run.edit("A again");
  await autosaved(run);
  expect(readdirSync(desk.folder)).toEqual(["renamed.json"]);
  await expect(run.page.locator(".toast")).not.toHaveCount(0);
});

test("a file that is not there at the start is said to be missing", async ({ desk }) => {
  const path = desk.path("a.json");
  const first = await desk.start();
  await first.edit("A");
  await first.saveAs(path);
  await first.quit();
  renameSync(path, desk.path("away.json"));
  const second = await desk.start();
  await expect(second.page.locator(".toast").filter({ hasText: "a.json" })).toHaveCount(1);
  expect(await second.title()).toBe("A");
});

test("an edit waiting to be written is not forgotten by a Save As that is called off", async ({ desk }) => {
  const path = desk.path("a.json");
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(path);
  await run.answer({ save: null });
  await run.edit("A, edited");
  await run.command("doc.saveAs");
  await expect.poll(() => titleIn(path)).toBe("A, edited");
});

test("a slow drive does not hold up Save", async ({ desk }) => {
  const path = desk.path("a.json");
  const run = await desk.start();
  await run.edit("A");
  await run.saveAs(path);
  await hinder(run, { path, ms: 3000 });
  // time for a few looks at the file, which must not queue up
  await run.page.waitForTimeout(10_000);
  await run.edit("late");
  await run.command("doc.save");
  await expect.poll(() => titleIn(path), { timeout: 5000 }).toBe("late");
});
