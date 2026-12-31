import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Me } from "../../src/collab/types.ts";
import { realDisk } from "../disk.ts";
import { People } from "../people.ts";
import { startServer, type RunningServer } from "../server.ts";
import { AccessSignIn, AllowList, OpenSignIn, TokenChecker, type SigningKey } from "../signin.ts";
import { Visitor, dropFolder, makeFolder, originsAt, startOpen, test, testPort, until } from "./tools.ts";

const PORT = testPort(20);
const TEAM = "example-team";
const AUDIENCE = "a".repeat(64);

interface Keys {
  publicKey: KeyObject;
  privateKey: KeyObject;
}

const pair = (): Keys => generateKeyPairSync("rsa", { modulusLength: 2048 });
const good = pair();
const other = pair();
const jwk = (keys: Keys, kid: string): SigningKey => ({ ...keys.publicKey.export({ format: "jwk" }), kid });

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
const seconds = (): number => Math.floor(Date.now() / 1000);

function claims(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: `https://${TEAM}.cloudflareaccess.com`,
    aud: [AUDIENCE],
    exp: seconds() + 600,
    nbf: seconds() - 5,
    iat: seconds() - 5,
    type: "app",
    sub: "someone",
    email: "ann@example.org",
    ...more,
  };
}

function token(
  more: Record<string, unknown> = {},
  { keys = good, header = {} }: { keys?: Keys; header?: Record<string, unknown> } = {},
): string {
  const text = `${encode({ alg: "RS256", kid: "k1", typ: "JWT", ...header })}.${encode(claims(more))}`;
  return `${text}.${sign("RSA-SHA256", Buffer.from(text), keys.privateKey).toString("base64url")}`;
}

/** What a browser of nobody might try. None of these may get in. */
function badTokens(): Record<string, string | undefined> {
  const [head, body, signature] = token().split(".") as [string, string, string];
  const none = encode({ alg: "none", kid: "k1" });
  const hmac = `${encode({ alg: "HS256", kid: "k1" })}.${body}`;
  const publicText = good.publicKey.export({ type: "spki", format: "pem" });
  return {
    missing: undefined,
    empty: "",
    "not a token": "a.b.c",
    "another audience": token({ aud: ["b".repeat(64)] }),
    "no audience": token({ aud: undefined }),
    "another team": token({ iss: "https://evil.cloudflareaccess.com" }),
    expired: token({ exp: seconds() - 1 }),
    "never ends": token({ exp: undefined }),
    "ends in words": token({ exp: "tomorrow" }),
    "not yet": token({ nbf: seconds() + 3600 }),
    "signed by somebody else": token({}, { keys: other }),
    "signed by somebody else, under a key nobody knows": token({}, { keys: other, header: { kid: "k9" } }),
    "alg none": `${none}.${body}.`,
    "alg none, with a signature": `${none}.${body}.${signature}`,
    "alg HS256 with the public key as the secret": `${hmac}.${createHmac("sha256", publicText).update(hmac).digest("base64url")}`,
    "alg RS512": token({}, { header: { alg: "RS512" } }),
    "another body": `${head}.${encode(claims({ email: "admin@example.org" }))}.${signature}`,
    "no signature": `${head}.${body}`,
    "a fourth part": `${head}.${body}.${signature}.x`,
    "a token for the whole team": token({ type: "org" }),
    "a service": token({ email: undefined, common_name: "robot" }),
    "critical header": token({}, { header: { crit: ["exp"] } }),
    "far too long": token({ filler: "x".repeat(20_000) }),
  };
}

test("only a token of Access for this app is good", async () => {
  const checker = new TokenChecker({
    team: TEAM,
    audience: AUDIENCE,
    keys: () => Promise.resolve([jwk(good, "k1")]),
  });
  assert.equal((await checker.check(token({ email: "Ann@Example.org" })))?.email, "ann@example.org");
  assert.ok(await checker.check(token({ aud: AUDIENCE })));
  for (const [name, bad] of Object.entries(badTokens())) assert.equal(await checker.check(bad), null, name);
  const ends = seconds() + 600;
  assert.equal((await checker.check(token({ exp: ends })))?.until, ends * 1000);
  assert.equal(await checker.check(token({ exp: ends }), ends * 1000), null);
});

test("keys are asked for again when a new one shows up, but not more than once a minute", async () => {
  let asked = 0;
  let keys = [jwk(good, "k1")];
  const checker = new TokenChecker({
    team: TEAM,
    audience: AUDIENCE,
    keys: () => {
      asked++;
      return Promise.resolve(keys);
    },
  });
  // many at once share one question
  await Promise.all(Array.from({ length: 20 }, () => checker.check(token())));
  assert.equal(asked, 1);
  for (let i = 0; i < 50; i++)
    assert.equal(await checker.check(token({}, { header: { kid: `made-up-${i}` } })), null);
  assert.equal(asked, 1);
  assert.ok(await checker.check(token()));

  // the team changes its keys, and a minute goes by
  keys = [jwk(other, "k2")];
  const real = performance.now.bind(performance);
  performance.now = () => real() + 61_000;
  try {
    assert.ok(await checker.check(token({}, { keys: other, header: { kid: "k2" } })));
    assert.equal(asked, 2);
    assert.equal(await checker.check(token()), null, "a key that was withdrawn");
  } finally {
    performance.now = real;
  }
});

async function withAccess(
  run: (server: RunningServer, folder: string) => Promise<void>,
  { allowed, keys }: { allowed?: string; keys?: () => Promise<SigningKey[]> } = {},
): Promise<void> {
  const folder = await makeFolder();
  if (allowed !== undefined) await writeFile(join(folder, "allowed.txt"), allowed);
  const server = await startServer({
    data: join(folder, "data"),
    port: PORT,
    origins: originsAt(PORT),
    signIn: (people) =>
      new AccessSignIn({
        tokens: new TokenChecker({
          team: TEAM,
          audience: AUDIENCE,
          keys: keys ?? (() => Promise.resolve([jwk(good, "k1")])),
        }),
        allowed: allowed === undefined ? null : new AllowList(join(folder, "allowed.txt")),
        people,
      }),
  });
  try {
    await run(server, folder);
  } finally {
    await server.stop();
    await dropFolder(folder);
  }
}

const signedIn = (value: string): Visitor => new Visitor(PORT, { "cf-access-jwt-assertion": value });

test("every request and every WebSocket needs a good token, and no other header counts", () =>
  withAccess(async (server) => {
    const ann = signedIn(token());
    const project = await ann.create("Behind Access");
    for (const [name, bad] of Object.entries(badTokens())) {
      const headers: Record<string, string> = {
        "cf-access-authenticated-user-email": "ann@example.org",
        cookie: `CF_Authorization=${token()}`,
        ...(bad === undefined ? {} : { "cf-access-jwt-assertion": bad }),
      };
      const nobody = new Visitor(PORT, headers);
      for (const [method, path] of [
        ["GET", "/api/v1/me"],
        ["GET", "/api/v1/projects"],
        ["GET", `/api/v1/projects/${project.id}/state`],
        ["DELETE", `/api/v1/projects/${project.id}`],
        ["GET", "/"],
        ["GET", "/nothing/here"],
      ] as const) {
        const answer = await nobody.ask(method, path);
        assert.ok([401, 431].includes(answer.status), `${name}: ${method} ${path} gave ${answer.status}`);
        assert.equal(answer.headers.get("set-cookie"), null);
      }
      const window = await nobody.open(project.id).connect();
      assert.match(window.failed, /401|431/, name);
    }
    assert.equal(server.store.projects.get(project.id)?.meta.deletedAt, undefined);
  }));

test("the same email is the same person, and the email is told to nobody", () =>
  withAccess(async (_, folder) => {
    const ann = signedIn(token());
    const me = (await ann.ask<Me>("GET", "/api/v1/me")).body;
    assert.equal(me.needsName, true);
    const project = await ann.create("Emails");
    const again = signedIn(token({ email: " ANN@example.org", sub: "changed" }));
    assert.equal((await again.ask<Me>("GET", "/api/v1/me")).body.person.id, me.person.id);
    const ben = signedIn(token({ email: "ben@example.org" }));
    await ben.introduce("Ben");
    const window = ben.open(project.id);
    await ann.open(project.id).join();
    await window.join();
    const everything = JSON.stringify([
      window.heard,
      (await ben.ask("GET", "/api/v1/projects")).body,
      (await ben.ask("GET", "/api/v1/me")).body,
      (await ben.ask("GET", `/api/v1/projects/${project.id}/versions`)).body,
    ]);
    assert.doesNotMatch(everything, /example\.org/i);
    // the folder that people run backups of and look into has it in one file only
    const files = execFileSync("grep", ["-rli", "example.org", join(folder, "data")], { encoding: "utf8" });
    assert.match(files.trim(), /people\.json$/);
    assert.equal(files.trim().split("\n").length, 1);
  }));

test("a line ends when the sign-in does", () =>
  withAccess(async () => {
    const ann = signedIn(token({ exp: seconds() + 2 }));
    const project = await ann.create("Short");
    const window = ann.open(project.id);
    await window.join();
    await until("the end", () => window.closed !== null, 5_000);
    assert.deepEqual(window.of("closing"), [{ type: "closing", why: "signed-out" }]);
    assert.equal((await ann.ask("GET", "/api/v1/me")).status, 401);
  }));

test("a sign-in that lasts a month does not end at once", () =>
  withAccess(async () => {
    const ann = signedIn(token({ exp: seconds() + 31 * 24 * 3600 }));
    const window = ann.open((await ann.create("Long")).id);
    await window.join();
    await new Promise((done) => setTimeout(done, 1_500));
    assert.equal(window.closed, null);
  }));

test("somebody taken off the list is out within seconds, without a restart", () =>
  withAccess(
    async (_, folder) => {
      const ann = signedIn(token());
      const ben = signedIn(token({ email: "ben@example.org" }));
      const eve = signedIn(token({ email: "eve@example.org" }));
      assert.deepEqual((await eve.ask("GET", "/api/v1/me")).body, { error: { code: "forbidden" } });
      const project = await ann.create("List");
      const a = ann.open(project.id);
      const b = ben.open(project.id);
      await a.join();
      await b.join();
      await writeFile(join(folder, "allowed.txt"), "ann@example.org\n");
      await until("Ben to be out", () => b.closed !== null, 8_000);
      assert.equal(b.of("closing")[0]?.why, "signed-out");
      assert.equal((await ben.ask("GET", "/api/v1/projects")).status, 403);
      assert.match((await b.connect()).failed, /403/);
      assert.equal((await a.answer(a.edit([{ key: "k", value: 1 }]))).type, "edit");
    },
    { allowed: "# the team\nAnn@Example.org  # captain\n\n ben@example.org\n" },
  ));

test("without keys nobody gets in, and nobody is told to sign in again", async () => {
  let online = false;
  await withAccess(
    async () => {
      const ann = signedIn(token());
      const answer = await ann.ask("GET", "/api/v1/me");
      assert.equal(answer.status, 503);
      online = true;
      const end = Date.now() + 9_000;
      let status = 0;
      while (status !== 200 && Date.now() < end) {
        await new Promise((done) => setTimeout(done, 200));
        ({ status } = await ann.ask("GET", "/api/v1/me"));
      }
      assert.equal(status, 200);
    },
    { keys: () => (online ? Promise.resolve([jwk(good, "k1")]) : Promise.reject(new Error("no network"))) },
  );
});

test("an open server refuses everything that came through a proxy", async () => {
  const folder = await makeFolder();
  const server = await startOpen(folder, PORT + 1);
  try {
    const ann = await new Visitor(PORT + 1).introduce("Ann");
    const project = await ann.create("At home");
    for (const name of [
      "Cf-Ray",
      "CF-Connecting-IP",
      "X-Forwarded-For",
      "x-forwarded-proto",
      "Forwarded",
      "Cdn-Loop",
      "Via",
    ]) {
      const headers = { [name]: "1" };
      assert.equal((await ann.ask("GET", "/", undefined, headers)).status, 403, name);
      assert.equal((await ann.ask("GET", "/api/v1/projects", undefined, headers)).status, 403, name);
      assert.equal((await ann.ask("GET", "/healthz", undefined, headers)).status, 404, name);
      assert.match((await ann.open(project.id).connect({ headers })).failed, /403/, name);
    }
    // without the cookie from the page nobody could come back as the same person
    assert.match((await new Visitor(PORT + 1).open(project.id).connect()).failed, /401/);
  } finally {
    await server.stop();
    await dropFolder(folder);
  }
});

test("an open server lets in only addresses of a home network", async () => {
  const folder = await makeFolder();
  try {
    const open = new OpenSignIn(await People.open(realDisk, folder, 10));
    const from = async (remoteAddress: string | undefined): Promise<boolean> =>
      typeof (await open.check({ headers: {}, socket: { remoteAddress } } as IncomingMessage)) === "object";
    for (const address of [
      "127.0.0.1",
      "::1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.20",
      "169.254.7.7",
      "::ffff:192.168.1.20",
      "fd12:3456::1",
      "fe80::1",
    ])
      assert.ok(await from(address), address);
    for (const address of [
      "8.8.8.8",
      "1.10.0.1",
      "110.0.0.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.1.1",
      "::ffff:8.8.8.8",
      "2001:db8::1",
      "2001:db8::10.0.0.1",
      "",
      undefined,
    ])
      assert.ok(!(await from(address)), String(address));
  } finally {
    await dropFolder(folder);
  }
});

test("the cookie of an open server is kept from scripts and from other websites", async () => {
  const folder = await makeFolder();
  const server = await startOpen(folder, PORT + 1);
  try {
    const ann = new Visitor(PORT + 1);
    const cookie = (await ann.ask("GET", "/api/v1/me")).headers.get("set-cookie")!;
    const [value, ...rest] = cookie.split("; ");
    assert.match(value!, /^harness_person=[0-9a-f]{32}$/);
    for (const part of ["HttpOnly", "SameSite=Lax", "Path=/"]) assert.ok(rest.includes(part), cookie);
    // once it is there it is not set again
    assert.equal((await ann.ask("GET", "/api/v1/me")).headers.get("set-cookie"), null);
  } finally {
    await server.stop();
    await dropFolder(folder);
  }
});
