/** The drawing and its file, across dialogs, autosaves, quits and other programs. */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { changeOutside, expect, test, titleIn } from "./app";

test("Save As writes the file, edits follow by themselves, Save asks nothing", async ({ desk }) => {
  const path = desk.path("harness.json");
  const run = await desk.start();
  await run.edit("first");
  await run.saveAs(path);
  expect(titleIn(path)).toBe("first");
  expect((await run.file()).name).toBe("harness.json");

  await run.edit("second");
  await expect.poll(() => titleIn(path)).toBe("second");

  const before = statSync(path).mtimeMs;
  await run.page.evaluate(() => window.harness.app.file.save());
  expect(statSync(path).mtimeMs).toBeGreaterThan(before);
  expect(await run.recorded()).toMatchObject({ opens: 0, saves: 1, boxes: [] });
  await expect(run.page.locator(".dialog")).toHaveCount(0);
  expect(run.problems).toEqual([]);
});

test("a dismissed Save As links nothing", async ({ desk }) => {
  const run = await desk.start();
  await run.page.evaluate(() => window.harness.app.file.saveAs());
  expect((await run.recorded()).saves).toBe(1);
  expect((await run.file()).attached).toBe(false);
  expect(run.problems).toEqual([]);
});

for (const how of ["window", "app"] as const) {
  test(`an edit made right before leaving is kept (${how === "app" ? "Quit" : "window closed"})`, async ({
    desk,
  }) => {
    const path = desk.path("harness.json");
    const first = await desk.start();
    await first.saveAs(path);
    await first.edit("at the last moment");
    await first.quit(how);
    expect(titleIn(path)).toBe("at the last moment");

    const second = await desk.start();
    expect(await second.title()).toBe("at the last moment");
    await expect
      .poll(() => second.file())
      .toEqual({ attached: true, name: "harness.json", autosaving: true, stale: false });
    await second.edit("after coming back");
    await expect.poll(() => titleIn(path)).toBe("after coming back");
    expect(second.problems).toEqual([]);
  });
}

test("with no file, an edit made right before leaving is in the drawing", async ({ desk }) => {
  const first = await desk.start();
  await first.edit("never saved");
  await first.quit();
  const second = await desk.start();
  expect(await second.title()).toBe("never saved");
});

test("a file changed by another program while the app runs is not overwritten", async ({ desk }) => {
  const path = desk.path("harness.json");
  const run = await desk.start();
  await run.saveAs(path);
  const theirs = changeOutside(path, "theirs");
  // before the app has had time to look at the file by itself
  await run.edit("mine");
  await expect.poll(async () => (await run.file()).stale).toBe(true);
  await expect(run.page.locator(".toast")).not.toHaveCount(0);
  await run.edit("mine again");
  // leaving writes whatever is still waiting: nothing may be
  await run.quit();
  expect(readFileSync(path, "utf8")).toBe(theirs);
});

test("a file changed by another program while the app is closed is not overwritten", async ({ desk }) => {
  const path = desk.path("harness.json");
  const first = await desk.start();
  await first.saveAs(path);
  await first.quit();
  const theirs = changeOutside(path, "theirs");

  const second = await desk.start();
  await expect.poll(() => second.file()).toMatchObject({ attached: true, stale: true });
  await second.edit("mine");
  await second.quit();
  expect(readFileSync(path, "utf8")).toBe(theirs);

  // and Save does it only after asking
  const third = await desk.start();
  await expect.poll(() => third.file()).toMatchObject({ attached: true, stale: true });
  await third.command("doc.save");
  await third.page.locator(".dialog .btn--danger").click();
  await expect.poll(() => titleIn(path)).toBe("mine");
});

test("Reload takes what the other program wrote", async ({ desk }) => {
  const path = desk.path("harness.json");
  const run = await desk.start();
  await run.saveAs(path);
  changeOutside(path, "theirs");
  await expect.poll(async () => (await run.file()).stale).toBe(true);
  await run.command("doc.reload");
  await expect.poll(() => run.title()).toBe("theirs");
  await run.edit("on top of theirs");
  await expect.poll(() => titleIn(path)).toBe("on top of theirs");
});

test("Open loads a drawing and edits go to it", async ({ desk }) => {
  const path = desk.path("other drawing è.json");
  writeFileSync(path, JSON.stringify({ meta: { title: "from disk" } }));
  const run = await desk.start();
  await run.answer({ open: path });
  await run.command("doc.open");
  await expect.poll(() => run.title()).toBe("from disk");
  await expect.poll(async () => (await run.file()).name).toBe("other drawing è.json");
  await run.edit("edited");
  await expect.poll(() => titleIn(path)).toBe("edited");
  expect(run.problems).toEqual([]);
});

test("a broken file is refused with a message and nothing is overwritten", async ({ desk }) => {
  const good = desk.path("good.json");
  const broken = desk.path("broken.json");
  writeFileSync(broken, '{"meta": {"title": "cut off');
  const run = await desk.start();
  await run.edit("good");
  await run.saveAs(good);
  const goodText = readFileSync(good, "utf8");

  await run.answer({ open: broken });
  await run.command("doc.open");
  const message = run.page.locator(".dialog");
  await expect(message).toBeVisible();
  expect(await run.title()).toBe("good");
  await message.locator(".btn").last().click();
  await expect(message).toHaveCount(0);
  expect(readFileSync(good, "utf8")).toBe(goodText);

  await run.edit("still working");
  await run.quit();
  expect(readFileSync(broken, "utf8")).toBe('{"meta": {"title": "cut off');
});

test("a file deleted between runs leaves the drawing on screen", async ({ desk }) => {
  const path = desk.path("harness.json");
  const first = await desk.start();
  await first.edit("kept");
  await first.saveAs(path);
  await first.quit();
  rmSync(path);

  const second = await desk.start();
  expect(await second.title()).toBe("kept");
  // the link is settled when what is kept beside the drawing says so
  await expect.poll(() => second.page.evaluate(() => localStorage.getItem("harness.link"))).toBeNull();
  expect((await second.file()).attached).toBe(false);
  await second.edit("goes on");
  expect(second.problems).toEqual([]);
  await second.quit();
  expect(existsSync(path)).toBe(false);
});

test("with the storage full, the older drawing left in it is not saved over the file", async ({ desk }) => {
  const path = desk.path("harness.json");
  const first = await desk.start();
  await first.edit("stored");
  await first.saveAs(path);
  await expect
    .poll(() =>
      first.page.evaluate(
        () => `${localStorage.getItem("harness.doc")}${localStorage.getItem("harness.link")}`,
      ),
    )
    .toMatch(/"title":"stored".*"kind":"path"/s);
  await first.page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "harness.doc") throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await first.edit("only in the file");
  await expect.poll(() => titleIn(path)).toBe("only in the file");
  await first.quit();

  const second = await desk.start();
  expect(await second.title()).toBe("stored");
  await expect.poll(() => second.file()).toMatchObject({ attached: true, stale: true });
  await second.edit("made on the old drawing");
  await second.quit();
  expect(titleIn(path)).toBe("only in the file");
});
