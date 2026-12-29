/** The window around the page: what it shows, and what it does not let the page do. */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DESKTOP_ORIGIN } from "@/app/desktop";
import { electronBinary, expect, launchArgs, test } from "./app";

test("starts clean, at its own address, with the bridge and without Node", async ({ desk }) => {
  const run = await desk.start();
  const seen = async (): Promise<unknown> =>
    run.page.evaluate(() => ({
      origin: location.origin,
      secure: isSecureContext,
      node: [typeof Reflect.get(window, "require"), typeof Reflect.get(window, "process")],
      platform: window.harnessDesktop?.platform,
      bridge: Object.keys(window.harnessDesktop ?? {}).sort(),
    }));
  const expected = {
    origin: DESKTOP_ORIGIN,
    secure: true,
    node: ["undefined", "undefined"],
    platform: process.platform,
    bridge: [
      "known",
      "onClosing",
      "onCommand",
      "openDialog",
      "platform",
      "read",
      "saveDialog",
      "stat",
      "write",
    ],
  };
  expect(await seen()).toEqual(expected);
  // again, for whatever was said before the test was listening
  await run.page.reload({ waitUntil: "load" });
  await run.page.waitForFunction(() => window.harness !== undefined);
  expect(await seen()).toEqual(expected);
  await expect(run.page.locator("#svg")).toBeVisible();
  expect(run.problems).toEqual([]);
  expect((await run.recorded()).boxes).toEqual([]);
});

test("the page reaches only the files that were picked", async ({ desk }) => {
  const picked = desk.path("picked.json");
  const secret = desk.path("secret.json");
  writeFileSync(secret, "secret");
  const run = await desk.start();
  await run.saveAs(picked);
  const names = [
    secret,
    join(desk.folder, "picked.json", "..", "secret.json"),
    `${desk.folder}/picked.json/../secret.json`,
    desk.path("not there yet.json"),
    join(desk.userData, "Preferences"),
    "secret.json",
    "",
  ];
  const outcomes = await run.page.evaluate(async (paths) => {
    const bridge = window.harnessDesktop!;
    const outcome = (job: Promise<unknown>): Promise<unknown> =>
      job.then(
        (value) => value,
        () => "refused",
      );
    const all: unknown[] = [];
    // what is not even a string must not get further than the check either
    for (const path of [...paths, null, undefined, 7, {}, [paths[0]]] as string[]) {
      all.push([
        await outcome(bridge.read(path)),
        await outcome(bridge.write(path, "overwritten")),
        // no answer or a refusal: either way the page is not told that the file is there
        (await outcome(bridge.known(path))) ?? "refused",
      ]);
    }
    return all;
  }, names);
  expect(outcomes).toEqual(outcomes.map(() => ["refused", "refused", "refused"]));
  expect(outcomes).toHaveLength(names.length + 5);
  expect(readFileSync(secret, "utf8")).toBe("secret");
  // the same calls do work for the file that was picked
  const own = await run.page.evaluate((path) => window.harnessDesktop!.known(path), picked);
  expect(own).toEqual({ path: picked, name: "picked.json" });
});

test("the page cannot be taken elsewhere", async ({ desk }) => {
  // a site that would answer, so that only the app can be what stops the visit
  let visits = 0;
  const server = createServer((_, response) => {
    visits++;
    response.end("elsewhere");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const elsewhere = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    const run = await desk.start();
    const address = run.page.url();
    await run.electron.evaluate(({ BrowserWindow }) => {
      const stopped: boolean[] = [];
      Object.assign(globalThis, { stopped });
      BrowserWindow.getAllWindows()[0]!.webContents.on(
        "will-navigate",
        (event) =>
          // behind the app's own listener, which has decided by then
          void stopped.push(event.defaultPrevented),
      );
    });
    await run.page.evaluate((url) => void (location.href = url), elsewhere);
    await expect
      .poll(() => run.electron.evaluate(() => (globalThis as unknown as { stopped: boolean[] }).stopped))
      .toEqual([true]);
    expect(run.page.url()).toBe(address);
    expect(await run.page.evaluate(() => window.harness !== undefined)).toBe(true);
    expect(visits).toBe(0);
  } finally {
    server.close();
  }
});

test("links outside go to the system browser, and only web ones", async ({ desk }) => {
  const run = await desk.start();
  await run.page.evaluate(() => {
    const follow = (href: string): void => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      document.body.append(a);
      a.click();
      a.remove();
    };
    follow("file:///etc/passwd");
    follow("ms-settings:");
    window.open("smb://server/share");
    // last, so that the others have been dealt with when this one arrives
    follow("https://example.com/guide");
  });
  await expect.poll(async () => (await run.recorded()).external).toContain("https://example.com/guide");
  expect((await run.recorded()).external).toEqual(["https://example.com/guide"]);
  expect(await run.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("the address of the page gives its own files and nothing around them", async ({ desk }) => {
  const run = await desk.start();
  const status = (path: string): Promise<number> =>
    run.page.evaluate((url) => fetch(url).then((answer) => answer.status), DESKTOP_ORIGIN + path);
  expect(await status("/")).toBe(200);
  expect(await status("/index.html")).toBe(200);
  for (const path of [
    "/..%2fmain.js",
    "/%2e%2e%2fmain.js",
    "/assets/..%2f..%2fmain.js",
    "/..%5cmain.js",
    "/assets%2f..%2f..%2fpreload.cjs",
    "/..%2f..%2fpackage.json",
    "/%2fetc%2fpasswd",
    "/C:%5cWindows%5cwin.ini",
    "/not-there.js",
  ])
    expect(await status(path), path).toBe(404);
  // nonsense is an error of whoever asked, and must not bring anything down
  for (const path of ["/%00", "/%E0%A4%A"]) expect([400, 404], path).toContain(await status(path));
  expect(await status("/index.html")).toBe(200);
});

test("the app calls nobody by itself", async ({ desk }) => {
  // Chromium's own record of the network: what the browser half of it asks for never passes by the page
  const log = desk.path("net.json");
  const run = await desk.start(`--log-net-log=${log}`);
  await expect(run.page.locator("#svg")).toBeVisible();
  await run.quit();
  const addresses = readFileSync(log, "utf8").match(/\b(?:https?|wss?):\/\/[^"\\\s]+/g) ?? [];
  expect([...new Set(addresses)]).toEqual([]);
});

test("starting it again does not open a second window", async ({ desk }) => {
  const run = await desk.start();
  await run.electron.evaluate(({ app }) => {
    Object.assign(globalThis, { again: 0 });
    app.on("second-instance", () => (globalThis as unknown as { again: number }).again++);
  });
  const second = spawn(electronBinary, launchArgs, { env: desk.env, stdio: "ignore" });
  try {
    let code: number | null | undefined;
    second.once("exit", (value) => (code = value));
    await expect.poll(() => code, { message: "the second one leaves", timeout: 20_000 }).toBe(0);
  } finally {
    second.kill();
  }
  await expect
    .poll(() => run.electron.evaluate(() => (globalThis as unknown as { again: number }).again))
    .toBe(1);
  expect(await run.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await run.title()).not.toBe("");
});

test("the plugins that ship with it load, and preferences survive a restart", async ({ desk }) => {
  const first = await desk.start();
  const plugins = (): Promise<string[]> =>
    first.page.evaluate(() =>
      window.harness.app.plugins.list().map((p) => `${p.source.kind} ${p.status} ${p.error ?? ""}`.trim()),
    );
  await expect.poll(plugins).toEqual(["builtin enabled", "builtin enabled"]);
  await first.page.evaluate(() => localStorage.setItem("harness.e2e", "kept"));
  await first.quit();
  const second = await desk.start();
  expect(await second.page.evaluate(() => localStorage.getItem("harness.e2e"))).toBe("kept");
});

test("starts in English and in Italian", async ({ desk }) => {
  for (const [locale, save] of [
    ["en", "Save"],
    ["it", "Salva"],
  ] as const) {
    const first = await desk.start();
    await first.page.evaluate((value) => localStorage.setItem("harness.locale", value), locale);
    await first.quit();
    const run = await desk.start();
    await expect(run.page.locator("html")).toHaveAttribute("lang", locale);
    await expect(run.page.locator("#topbar .btn--primary")).toHaveText(save);
    expect(run.problems).toEqual([]);
    await run.quit();
  }
});

test("the band across the top names the file, and the buttons of the window leave its logo clear", async ({
  desk,
}) => {
  const run = await desk.start();
  await run.saveAs(desk.path("Front.json"));
  await expect(run.page.locator(".titlebar__file")).toHaveText("Front.json");
  const { area, logo, file, width } = await run.page.evaluate(() => {
    const overlay = (navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } })
      .windowControlsOverlay;
    const box = (selector: string): DOMRect => document.querySelector(selector)!.getBoundingClientRect();
    const plain = ({ left, right, top, bottom }: DOMRect) => ({ left, right, top, bottom });
    return {
      area: plain(overlay.getTitlebarAreaRect()),
      logo: plain(box(".titlebar__logo")),
      file: plain(box(".titlebar__file")),
      width: innerWidth,
    };
  });
  // the system has put its buttons on one end or the other
  expect(area.right - area.left).toBeLessThan(width);
  for (const it of [logo, file]) {
    expect(it.left).toBeGreaterThanOrEqual(area.left);
    expect(it.right).toBeLessThanOrEqual(area.right);
  }
  expect(logo.top).toBeGreaterThanOrEqual(0);
  expect(logo.bottom).toBeLessThanOrEqual(area.bottom);
});
