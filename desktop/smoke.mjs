/**
 * Proves that the packaged app starts: runs it, and waits for the page to have
 * drawn itself and to have the desktop bridge. Playwright cannot do it, because
 * the packaged app refuses to be debugged as Node; Chromium's own port still works.
 *
 *   node smoke.mjs <path of the executable> [arguments for it]
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 9339;
const READY = `Boolean(window.harnessDesktop) && document.getElementById("topbar").childElementCount > 0`;

const [executable, ...args] = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), "harness-smoke-"));
const app = spawn(executable, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, ...args], {
  stdio: "inherit",
});
let ended = null;
app.on("error", (err) => (ended = err.message));
app.on("exit", (code, signal) => (ended ??= `it ended with ${code ?? signal}`));

/** Whether the page is up. Until the app listens on the port, asking fails. */
async function ready() {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = targets.find((target) => target.url.startsWith("app://harness-designer/"));
  if (!page) return false;
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: READY } }));
      socket.onmessage = (event) => resolve(JSON.parse(event.data).result?.result?.value === true);
      socket.onerror = () => reject(new Error("the page did not answer"));
      setTimeout(() => reject(new Error("the page did not answer")), 5000);
    });
  } finally {
    socket.close();
  }
}

let up = false;
for (let tries = 0; tries < 60 && !up && ended === null; tries++) {
  await sleep(1000);
  up = await ready().catch(() => false);
}
// it has to stay up, too
if (up) await sleep(5000);
const failed = ended ?? (up ? null : "the page did not come up in a minute");

app.kill();
if (ended === null) await Promise.race([new Promise((resolve) => app.once("exit", resolve)), sleep(10_000)]);
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
console.log(failed ? `The packaged app does not start: ${failed}` : "The packaged app starts.");
process.exit(failed ? 1 : 0);
