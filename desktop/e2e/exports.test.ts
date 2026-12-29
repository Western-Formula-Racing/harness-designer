/** What leaves the app as a file of another kind, or on paper. */
import { readFileSync } from "node:fs";
import type { Run } from "./app";
import { expect, test } from "./app";

/** Every download lands in `folder` with no dialog; the ones that are complete are listed. */
async function catchDownloads(
  run: Run,
  folder: string,
): Promise<() => Promise<{ name: string; path: string }[]>> {
  await run.electron.evaluate(({ session, BrowserWindow }, into) => {
    const done: { name: string; path: string }[] = [];
    Object.assign(globalThis, { downloads: done });
    const page = BrowserWindow.getAllWindows()[0]!.webContents.session;
    if (page !== session.defaultSession) console.warn("the page has a session of its own");
    page.on("will-download", (_event, item) => {
      const name = item.getFilename();
      const path = `${into}/${done.length} ${name}`;
      item.setSavePath(path);
      item.once("done", (_, state) => void done.push({ name: state === "completed" ? name : state, path }));
    });
  }, folder);
  return () =>
    run.electron.evaluate(
      () => (globalThis as unknown as { downloads: { name: string; path: string }[] }).downloads,
    );
}

const kinds: { command: string; extension: string; holds(bytes: Buffer): void }[] = [
  {
    command: "export.svg",
    extension: "svg",
    holds: (bytes) => expect(bytes.toString("utf8")).toMatch(/^<\?xml[^]*<svg[^]*<\/svg>\s*$/),
  },
  {
    command: "export.png",
    extension: "png",
    // the signature, and a picture of some size after it
    holds: (bytes) => {
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(16)).toBeGreaterThan(500);
      expect(bytes.length).toBeGreaterThan(20_000);
    },
  },
  {
    command: "export.xlsx",
    extension: "xlsx",
    holds: (bytes) => {
      expect(bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
      expect(bytes.includes("xl/workbook.xml")).toBe(true);
    },
  },
  {
    command: "export.csv",
    extension: "csv",
    holds: (bytes) => expect(bytes.toString("utf8").trim().split("\n").length).toBeGreaterThan(5),
  },
];

test("SVG, PNG, Excel and CSV are written with something in them", async ({ desk }) => {
  const run = await desk.start();
  const downloads = await catchDownloads(run, desk.folder);
  for (const [i, kind] of kinds.entries()) {
    await run.command(kind.command);
    await expect.poll(async () => (await downloads()).length, { message: kind.command }).toBe(i + 1);
    const { name, path } = (await downloads())[i]!;
    expect(name).toMatch(new RegExp(`\\.${kind.extension}$`));
    kind.holds(readFileSync(path));
  }
  await expect(run.page.locator(".toast--error")).toHaveCount(0);
  expect(run.problems).toEqual([]);
});

test("printing gets as far as the system", async ({ desk }) => {
  const run = await desk.start();
  // the system's own print window would wait for a person: it is replaced in
  // every frame, and the drawing is printed from a frame of its own
  await run.page.addInitScript(() => {
    window.print = () => {
      const top = window.top as unknown as { printed?: string[] };
      (top.printed ??= []).push(document.querySelector("svg") ? "drawing" : "no drawing");
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await run.page.reload();
  await run.page.waitForFunction(() => window.harness !== undefined);
  await run.command("export.print");
  await expect
    .poll(() => run.page.evaluate(() => (window as unknown as { printed?: string[] }).printed))
    .toEqual(["drawing"]);
  await expect(run.page.locator("iframe")).toHaveCount(0);
  await expect(run.page.locator(".toast--error")).toHaveCount(0);
  expect(run.problems).toEqual([]);
});
