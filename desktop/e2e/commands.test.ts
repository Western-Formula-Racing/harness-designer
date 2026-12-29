/**
 * The keyboard and the menu bar, which could both answer the same keys.
 *
 * Keys are sent in two ways: by Playwright, into the page, and by Electron,
 * into the window. Neither starts at the keyboard of the machine, so that the
 * system itself gives the menu the keys is not shown here.
 */
import type { MenuItem } from "electron";
import type { Run } from "./app";
import { expect, test } from "./app";

type Ran = { ran: string[] };

/** From here on commands are noted down instead of run, and all of them can be. */
function noteCommands(run: Run): Promise<void> {
  return run.page.evaluate(() => {
    const { commands } = window.harness.app;
    const ran: string[] = [];
    Object.assign(window, { ran });
    for (const command of commands.all()) delete command.enabled;
    commands.run = (id) => void ran.push(id);
  });
}

const ran = (run: Run): Promise<string[]> =>
  run.page.evaluate(() => (window as unknown as Ran).ran.splice(0));

/** Every entry of the menu bar, submenus included, as far as the tests need to know it. */
function menuEntries(
  run: Run,
): Promise<
  { label: string; role: string | null; accelerator: string | null; custom: boolean; acts: boolean }[]
> {
  return run.electron.evaluate(({ Menu }) => {
    const all: {
      label: string;
      role: string | null;
      accelerator: string | null;
      custom: boolean;
      acts: boolean;
    }[] = [];
    const walk = (items: MenuItem[]): void => {
      for (const item of items) {
        if (item.submenu) walk(item.submenu.items);
        else if (item.type !== "separator")
          all.push({
            label: item.label,
            role: item.role ?? null,
            accelerator: item.accelerator ? String(item.accelerator) : null,
            custom: !item.role,
            acts: item.registerAccelerator,
          });
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return all;
  });
}

const mac = process.platform === "darwin";

/** Chooses an entry of the menu bar by its label, as a click on it would. */
function choose(run: Run, label: string): Promise<void> {
  return run.electron.evaluate(({ Menu, BrowserWindow }, wanted) => {
    const find = (items: MenuItem[]): MenuItem | undefined => {
      for (const item of items) {
        const found = item.submenu ? find(item.submenu.items) : item.label === wanted ? item : undefined;
        if (found) return found;
      }
      return undefined;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu entry "${wanted}"`);
    const win = BrowserWindow.getAllWindows()[0]!;
    // typed as any function by Electron
    (item.click as (event: object, window: unknown, contents: unknown) => void)({}, win, win.webContents);
  }, label);
}

/**
 * What ran up to now. A command that the menu sends travels from the main
 * process, and a second one would come after the first: one more is sent the
 * same way, and when it arrives everything before it has.
 */
async function ranSoFar(run: Run): Promise<string[]> {
  await run.electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.send("desktop:command", "app.guide"),
  );
  const isIn = (): Promise<boolean> =>
    run.page.evaluate(() => (window as unknown as Ran).ran.at(-1) === "app.guide");
  await expect.poll(isIn).toBe(true);
  return (await ran(run)).slice(0, -1);
}

const shortcuts = (run: Run): Promise<{ id: string; shortcut: string }[]> =>
  run.page.evaluate(() =>
    window.harness.app.commands
      .all()
      .flatMap((command) => (command.shortcut ? [{ id: command.id, shortcut: command.shortcut }] : [])),
  );

test("every shortcut runs its command once", async ({ desk }) => {
  const run = await desk.start();
  const all = await shortcuts(run);
  expect(all.map((s) => s.shortcut)).toEqual(
    expect.arrayContaining(["Ctrl+S", "Ctrl+Shift+S", "Ctrl+O", "Ctrl+Z", "Ctrl+Y", "Ctrl+P", "N", "F", "+"]),
  );
  await noteCommands(run);
  for (const { id, shortcut } of all) {
    await run.page.keyboard.press(shortcut.replace(/^Ctrl\+/, "ControlOrMeta+"));
    expect(await ranSoFar(run), `${shortcut}, typed into the page`).toEqual([id]);
  }
});

test("every shortcut runs its command once when the window gets the key", async ({ desk }) => {
  const run = await desk.start();
  const all = await shortcuts(run);
  await noteCommands(run);
  for (const { id, shortcut } of all) {
    // on a Mac that key hides the app: see the next test
    if (mac && shortcut === "Ctrl+H") continue;
    const key = shortcut === "+" ? "+" : shortcut.split("+").at(-1)!;
    await run.electron.evaluate(
      ({ BrowserWindow }, given) => {
        const { webContents } = BrowserWindow.getAllWindows()[0]!;
        const modifiers: ("control" | "meta" | "shift")[] = [];
        if (given.shortcut.startsWith("Ctrl+"))
          modifiers.push(process.platform === "darwin" ? "meta" : "control");
        if (given.shortcut.includes("Shift+")) modifiers.push("shift");
        webContents.sendInputEvent({ type: "keyDown", keyCode: given.key, modifiers });
        webContents.sendInputEvent({ type: "keyUp", keyCode: given.key, modifiers });
      },
      { key, shortcut },
    );
    await expect
      .poll(() => run.page.evaluate(() => (window as unknown as Ran).ran.length), { message: shortcut })
      .toBeGreaterThan(0);
    expect(await ranSoFar(run), `${shortcut}, sent to the window`).toEqual([id]);
  }
});

test("on a Mac, Cmd+H hides the app and replaces nothing", async ({ desk }) => {
  test.skip(!mac, "elsewhere it is Replace");
  const run = await desk.start();
  await noteCommands(run);
  await run.electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.sendInputEvent({
      type: "keyDown",
      keyCode: "H",
      modifiers: ["meta"],
    }),
  );
  await expect.poll(() => run.electron.evaluate(({ app }) => app.isHidden())).toBe(true);
  await run.electron.evaluate(({ app }) => app.show());
  expect(await ranSoFar(run)).toEqual([]);
});

test("undo typed on the sheet takes back one edit, not two", async ({ desk }) => {
  const run = await desk.start();
  for (const title of ["one", "two", "three"]) await run.edit(title);
  await run.page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => run.title()).toBe("two");
  await noteCommands(run);
  await ranSoFar(run);
  expect(await run.title()).toBe("two");
});

test("undo inside a text field is the field's", async ({ desk }) => {
  const run = await desk.start();
  await run.edit("drawing");
  await run.command("edit.find");
  const field = run.page.locator(".panel input").first();
  await field.click();
  await run.page.keyboard.type("words");
  await expect(field).toHaveValue("words");
  await noteCommands(run);
  await run.page.keyboard.press("ControlOrMeta+z");
  await expect(field).not.toHaveValue("words");
  expect(await ranSoFar(run)).toEqual([]);
  expect(await run.title()).toBe("drawing");

  // and so is the one of the menu bar
  await field.fill("");
  await run.page.keyboard.type("more");
  const undo = (await menuEntries(run)).find((entry) => entry.label.replace("&", "") === "Undo");
  expect(undo, "the menu has Undo").toBeDefined();
  await choose(run, undo!.label);
  await expect(field).not.toHaveValue("more");
  expect(await run.title()).toBe("drawing");
});

test("every entry of the menu bar is a command the page has, and runs it once", async ({ desk }) => {
  const run = await desk.start();
  const known = await run.page.evaluate(() => window.harness.app.commands.all().map((c) => c.id));
  await noteCommands(run);
  const entries = (await menuEntries(run)).filter((entry) => entry.custom);
  const sent: Record<string, string[]> = {};
  for (const { label } of entries) {
    await choose(run, label);
    sent[label] = await ranSoFar(run);
  }
  const ids = Object.values(sent).flat();
  expect(ids).toEqual(expect.arrayContaining(["doc.new", "doc.open", "doc.save", "doc.saveAs"]));
  for (const [label, commands] of Object.entries(sent)) {
    // an entry that is the shell's own business (About, a link) sends none
    expect(commands.length, label).toBeLessThanOrEqual(1);
    for (const id of commands) expect(known, label).toContain(id);
  }
});

test("the keys in the menu bar are shown for the page to answer, or are not the page's", async ({ desk }) => {
  const run = await desk.start();
  const keysOf = new Map((await shortcuts(run)).map(({ id, shortcut }) => [id, shortcut.toLowerCase()]));
  await noteCommands(run);
  let shown = 0;
  for (const { label, accelerator, acts } of (await menuEntries(run)).filter((entry) => entry.custom)) {
    if (!accelerator) continue;
    await choose(run, label);
    const [id] = await ranSoFar(run);
    const key = accelerator
      .replace(/CommandOrControl|CmdOrCtrl|Cmd/i, "Ctrl")
      .replace("Plus", "+")
      .toLowerCase();
    // one that the menu acts on itself would run the page's command a second time
    if (acts) expect([...keysOf.values()], label).not.toContain(key);
    else if (id) {
      shown++;
      // two keys redo, and which one the menu shows depends on the system
      const own = id === "edit.redo" ? [keysOf.get(id), keysOf.get("edit.redo.alt")] : [keysOf.get(id)];
      expect(own, label).toContain(key);
    }
  }
  expect(shown).toBeGreaterThan(5);
});
