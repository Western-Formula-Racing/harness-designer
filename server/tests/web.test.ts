import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { ConfigError, readConfig } from "../config.ts";
import type { RunningServer } from "../server.ts";
import {
  ServerProcess,
  Visitor,
  dropFolder,
  makeFolder,
  sendRaw,
  startOpen,
  test,
  testPort,
  until,
} from "./tools.ts";

const PORT = testPort(25);
const HOST = `127.0.0.1:${PORT}`;
let folder: string;
let app: string;
let server: RunningServer;
let ann: Visitor;

before(async () => {
  folder = await makeFolder();
  app = join(folder, "app");
  await mkdir(join(app, "assets"), { recursive: true });
  await mkdir(join(app, ".git"));
  await writeFile(join(folder, "secret.txt"), "SECRET");
  await writeFile(join(app, ".env"), "SECRET");
  await writeFile(join(app, ".git", "config"), "SECRET");
  await writeFile(join(app, "index.html"), "<title>one</title>");
  await writeFile(join(app, "sw.js"), "// keeps copies");
  await writeFile(join(app, "assets", "index-BXuLpAHX.js"), "export {};");
  await writeFile(join(app, "assets", "plain.js"), "export {};");
  await symlink(join(folder, "secret.txt"), join(app, "link.txt"));
  server = await startOpen(join(folder, "data"), PORT, { app });
  ann = await new Visitor(PORT).introduce("Ann");
});

after(async () => {
  await server.stop();
  await dropFolder(folder);
});

test("the app: the page for every project, files that change are asked for each time, the others never", async () => {
  for (const path of ["/", "/p/0123456789abcdef", "/?x=1"]) {
    const page = await ann.ask("GET", path);
    assert.equal(page.status, 200);
    assert.equal(page.body, "<title>one</title>");
    assert.equal(page.headers.get("cache-control"), "no-cache");
    assert.match(page.headers.get("content-type")!, /^text\/html/);
  }
  const hashed = await ann.ask("GET", "/assets/index-BXuLpAHX.js");
  assert.equal(hashed.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.match(hashed.headers.get("content-type")!, /^text\/javascript/);
  assert.equal((await ann.ask("GET", "/assets/plain.js")).headers.get("cache-control"), "no-cache");
  const etag = hashed.headers.get("etag")!;
  assert.equal(
    (await ann.ask("GET", "/assets/index-BXuLpAHX.js", undefined, { "if-none-match": `W/${etag}` })).status,
    304,
  );
  assert.equal((await ann.ask("GET", "/sw.js")).status, 404);

  // a new build is picked up without a restart
  await rm(join(app, "assets", "plain.js"));
  await writeFile(join(app, "index.html"), "<title>number two</title>");
  assert.equal((await ann.ask("GET", "/")).body, "<title>number two</title>");
  assert.equal((await ann.ask("GET", "/assets/plain.js")).status, 404);
});

test("no path leads out of the app or to a hidden file", async () => {
  const paths = [
    "/../secret.txt",
    "/assets/../../secret.txt",
    "/..%2fsecret.txt",
    "/%2e%2e/secret.txt",
    "/%2e%2e%2fsecret.txt",
    "/..%5csecret.txt",
    "/..%252fsecret.txt",
    "//secret.txt",
    "//etc/passwd",
    "/link.txt",
    "/.env",
    "/%2eenv",
    "/.git/config",
    "/assets/",
    "/assets",
    "/index.html%00.js",
    "/p/../.env",
    "/p/x/../../../secret.txt",
    "/%c0%ae%c0%ae/secret.txt",
    "/%",
    "/%zz",
    "http://127.0.0.1/secret.txt",
    "*",
    "?",
  ];
  for (const path of paths) {
    const answer = await sendRaw(PORT, `GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`);
    assert.match(answer, /^HTTP\/1\.1 40[04]/, path);
    assert.doesNotMatch(answer, /SECRET|root:/, path);
  }
});

test("another website, another name for this machine, and a missing header are refused", async () => {
  const project = await ann.create("Origins");
  const path = `/api/v1/projects/${project.id}`;
  const evil = { origin: "http://evil.example" };
  const asked = async (method: string, headers: Record<string, string>): Promise<number> =>
    (await ann.ask(method, path, method === "PATCH" ? { name: "Hacked" } : undefined, headers)).status;
  assert.equal(await asked("DELETE", evil), 403);
  assert.equal(await asked("DELETE", { origin: "null" }), 403);
  assert.equal(await asked("DELETE", { origin: `http://${HOST}.evil.example` }), 403);
  assert.equal(await asked("DELETE", { origin: `https://${HOST}` }), 403);
  assert.equal((await ann.ask("GET", `${path}/state`, undefined, evil)).status, 403);

  const raw = (lines: string[]): Promise<string> =>
    sendRaw(PORT, [...lines, "Connection: close", "", ""].join("\r\n"));
  const cookie = `Cookie: ${ann.headers.cookie}`;
  const origin = `Origin: http://${HOST}`;
  // the way in for another website whose name was pointed at this machine
  assert.match(await raw([`GET ${path}/state HTTP/1.1`, "Host: evil.example", cookie]), /^HTTP\/1\.1 403/);
  assert.match(await raw([`GET / HTTP/1.1`, "Host: 127.0.0.1", cookie]), /^HTTP\/1\.1 403/);
  assert.match(await raw([`DELETE ${path} HTTP/1.1`, `Host: ${HOST}`, origin, cookie]), /^HTTP\/1\.1 403/);
  assert.match(
    await raw([`DELETE ${path} HTTP/1.1`, `Host: ${HOST}`, "x-harness: 1", cookie]),
    /^HTTP\/1\.1 403/,
  );
  assert.match(
    await raw([`OPTIONS ${path} HTTP/1.1`, `Host: ${HOST}`, "Origin: http://evil.example"]),
    /^HTTP\/1\.1 403/,
  );

  const upgrade = [
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  ];
  const socket = (lines: string[]): Promise<string> =>
    sendRaw(PORT, [`GET /ws/v1/projects/${project.id} HTTP/1.1`, ...lines, ...upgrade, "", ""].join("\r\n"));
  assert.match(await socket([`Host: ${HOST}`, "Origin: http://evil.example", cookie]), /^HTTP\/1\.1 403/);
  assert.match(await socket([`Host: ${HOST}`, cookie]), /^HTTP\/1\.1 403/);
  assert.match(await socket(["Host: evil.example", origin, cookie]), /^HTTP\/1\.1 403/);
  assert.match(await socket([`Host: ${HOST}`, origin, cookie]), /^HTTP\/1\.1 101/);
  assert.equal(server.store.projects.get(project.id)?.meta.name, "Origins");
});

test("every answer carries the headers that keep the page to itself", async () => {
  for (const path of ["/", "/api/v1/me", "/nothing", "/assets/index-BXuLpAHX.js"]) {
    const { headers } = await ann.ask("GET", path);
    const policy = headers.get("content-security-policy")!;
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self';/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.match(policy, new RegExp(`connect-src 'self' ws://${HOST}`));
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("access-control-allow-origin"), null);
  }
  assert.equal((await ann.ask("GET", "/api/v1/me")).headers.get("cache-control"), "no-store");
});

test("settings that are missing or wrong are named, and the server does not start", async () => {
  const access = {
    HARNESS_AUTH: "access",
    HARNESS_DATA: "/tmp/x",
    HARNESS_ORIGIN: "https://harness.example.org",
    HARNESS_ACCESS_TEAM: "team",
    HARNESS_ACCESS_AUD: "aud",
  };
  assert.equal(readConfig(access).auth, "access");
  assert.equal(readConfig(access).host, "127.0.0.1");
  for (const [name, value] of [
    ["HARNESS_AUTH", undefined],
    ["HARNESS_AUTH", "none"],
    ["HARNESS_AUTH", "Open"],
    ["HARNESS_DATA", " "],
    ["HARNESS_ORIGIN", undefined],
    ["HARNESS_ORIGIN", "harness.example.org"],
    ["HARNESS_ORIGIN", "https://harness.example.org/"],
    ["HARNESS_ORIGIN", "http://harness.example.org"],
    ["HARNESS_ORIGIN", "https://a.example.org,https://b.example.org"],
    ["HARNESS_ACCESS_TEAM", undefined],
    ["HARNESS_ACCESS_TEAM", "team.cloudflareaccess.com"],
    ["HARNESS_ACCESS_AUD", undefined],
    ["HARNESS_PORT", "http"],
    ["HARNESS_HOST", "everywhere"],
  ] as const) {
    assert.throws(
      () => readConfig({ ...access, [name]: value }),
      (error) => error instanceof ConfigError && error.message.includes(name),
      `${name}=${value}`,
    );
  }
  const open = {
    HARNESS_AUTH: "open",
    HARNESS_ORIGIN: `http://${HOST}`,
    HARNESS_DATA: join(folder, "never"),
  };
  await Promise.all(
    [
      [{}, /^HARNESS_AUTH is not set/m],
      [{ ...open, HARNESS_PORT: String(PORT) }, /^Cannot listen on port/m],
      [
        { ...open, HARNESS_DATA: join(folder, "never either"), HARNESS_APP: folder },
        /^There is no built app in/m,
      ],
    ].map(async ([env, message]) => {
      const child = new ServerProcess(env as Record<string, string>);
      await until("the end", () => child.exit !== null);
      assert.equal(child.exit!.code, 1);
      assert.match(child.output, message as RegExp);
      assert.doesNotMatch(child.output, /at .*\.ts:/);
    }),
  );
});

test("the keep-alive outlasts the tunnel's, and the open mode warns at the start", async () => {
  const answer = await sendRaw(PORT, `GET /healthz HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`);
  assert.match(answer, /Keep-Alive: timeout=120/);
  const child = await ServerProcess.open(join(folder, "other"), PORT + 1);
  await child.kill("SIGTERM");
  assert.match(child.output, /WARNING: nobody has to sign in/);
});

test("the readme names every setting", async () => {
  const readme = await readFile(fileURLToPath(new URL("../README.md", import.meta.url)), "utf8");
  const config = await readFile(fileURLToPath(new URL("../config.ts", import.meta.url)), "utf8");
  for (const [name] of config.matchAll(/HARNESS_[A-Z_]+/g)) assert.ok(readme.includes(name), name);
});
