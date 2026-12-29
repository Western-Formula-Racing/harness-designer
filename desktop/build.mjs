/**
 * Builds the desktop app into `desktop/build`: the page as the browser version
 * has it, and the two scripts that Electron runs around it.
 *
 *   node build.mjs               builds everything
 *   node build.mjs --reuse-page  takes the page already in `dist/` of the repository
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const here = import.meta.dirname;
const root = join(here, "..");
const page = join(root, "dist");
const out = join(here, "build");

function stop(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (!process.argv.includes("--reuse-page")) {
  if (!existsSync(join(root, "node_modules", "vite")))
    stop(`The page cannot be built yet. Run "npm install" in ${root} first.`);
  // One string through the shell: on Windows npm is a .cmd, which cannot be started without one.
  // The prefix is given because one set on the npm that runs this would be passed on, and the
  // build would then be this one again, without end.
  const done = spawnSync("npm --prefix . run build", { cwd: root, stdio: "inherit", shell: true });
  if (done.status !== 0) stop("The page did not build.");
}
if (!existsSync(join(page, "index.html"))) stop(`There is no built page in ${page}.`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(page, join(out, "web"), { recursive: true, filter: (from) => !from.endsWith(".map") });

// What Electron reads about the app, and all of it that is shipped. The version is the one of the
// repository, so that a release is numbered in one place.
const read = (folder) => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
const { name, productName, description, author, license, type } = read(here);
const { version } = read(root);
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    { name, productName, version, description, author, license, type, main: "main.js" },
    null,
    2,
  ),
);

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  external: ["electron"],
  alias: { "@": join(root, "src") },
  tsconfig: join(here, "tsconfig.json"),
  logLevel: "info",
};
await build({
  ...shared,
  entryPoints: [join(here, "src", "main.ts")],
  outfile: join(out, "main.js"),
  format: "esm",
});
await build({
  ...shared,
  entryPoints: [join(here, "src", "preload.ts")],
  outfile: join(out, "preload.cjs"),
  // a sandboxed preload cannot be a module
  format: "cjs",
});
