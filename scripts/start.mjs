/**
 * Starts the app: installs what it needs the first time and whenever that has
 * changed, then runs it and opens the browser. `start-mac.command` and `start-windows.bat`
 * are only there to be double-clicked, and run this.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The browser keeps the drawing and the saved modules by address: on another
// port they would seem to be gone, so it is this one or none.
const PORT = 5173;
const URL_HERE = `http://localhost:${PORT}/`;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";

function stop(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12))
  stop(`Node ${process.versions.node} is too old: 22.12 or newer is needed. Get it from https://nodejs.org`);

function openBrowser() {
  const [command, args] = windows
    ? ["cmd", ["/c", "start", "", URL_HERE]]
    : [process.platform === "darwin" ? "open" : "xdg-open", [URL_HERE]];
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => console.log(`Open ${URL_HERE} in your browser.`))
    .unref();
}

/** What is on the port already: this app, something else, or nothing. */
async function onPort() {
  try {
    const page = await (await fetch(URL_HERE, { signal: AbortSignal.timeout(3000) })).text();
    return page.includes("<title>Harness Designer") ? "app" : "other";
  } catch (err) {
    return err?.cause?.code === "ECONNREFUSED" || err?.cause?.errors ? "nothing" : "other";
  }
}

const running = await onPort();
if (running === "app") {
  console.log("The app is already running. Opening it.");
  openBrowser();
  process.exit(0);
}
if (running === "other") stop(`Another program is using port ${PORT}. Close it and start again.`);

const stamp = join(root, "node_modules", ".harness-installed");
const wanted = createHash("sha256")
  .update(readFileSync(join(root, "package.json")))
  .update(readFileSync(join(root, "package-lock.json")))
  .digest("hex");
if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== wanted) {
  console.log(
    "Installing what the app needs. This takes a minute, and only happens when something changed.\n",
  );
  // without saving, or the lock file would come out changed and get in the way of the next git pull
  const done = spawnSync("npm install --no-save --no-audit --no-fund", {
    cwd: root,
    stdio: "inherit",
    shell: true,
  });
  if (done.status !== 0) stop("The install did not finish. Check the internet connection and start again.");
  writeFileSync(stamp, wanted);
}

console.log("\nStarting the app. Keep this window open, and close it to stop.\n");
const vite = join(root, "node_modules", "vite", "bin", "vite.js");
const server = spawn(process.execPath, [vite, "--port", String(PORT), "--strictPort", "--open"], {
  cwd: root,
  stdio: "inherit",
});
server.on("exit", (code) => process.exit(code ?? 0));
