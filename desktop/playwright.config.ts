import { defineConfig } from "@playwright/test";

/**
 * Drives the built app: run `npm run build` first. On Linux a screen is needed,
 * a real one or `xvfb-run`.
 */
export default defineConfig({
  testDir: "e2e",
  // every test opens a window, and windows on one screen take the focus from each other
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env["CI"],
  // a test that passes at the second try has found something: it is not hidden
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: "list",
});
