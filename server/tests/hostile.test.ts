import assert from "node:assert/strict";
import { connect } from "node:net";
import { after, before } from "node:test";
import { LIMITS, PROTOCOL, type ProjectSummary } from "../../src/collab/types.ts";
import {
  ServerProcess,
  Visitor,
  Window,
  dropFolder,
  makeFolder,
  newId,
  sendRaw,
  sleep,
  test,
  testPort,
  until,
} from "./tools.ts";

/**
 * Everything here is sent to a server of its own on this machine, in a process
 * of its own: what counts is that it is still there afterwards, that nothing
 * surprised it, and that somebody who works in another project did not notice.
 */
const PORT = testPort(30);
const HOST = `127.0.0.1:${PORT}`;
let folder: string;
let server: ServerProcess;
let ann: Visitor;
let eve: Visitor;
let project: ProjectSummary;
let work: Window;

before(async () => {
  folder = await makeFolder();
  server = await ServerProcess.open(folder, PORT);
  ann = await new Visitor(PORT).introduce("Ann");
  eve = await new Visitor(PORT).introduce("Eve");
  project = await eve.create("Eve's");
  work = ann.open((await ann.create("Ann's")).id);
  await work.join();
});

after(async () => {
  await server.kill("SIGTERM");
  await dropFolder(folder);
});

/** The server runs, nothing got past its own checks, and Ann's next edit goes in. */
async function assertUnmoved(what: string): Promise<void> {
  assert.equal(server.exit, null, what);
  assert.doesNotMatch(server.output, /unexpected/, what);
  assert.equal((await work.answer(work.edit([{ key: "k", value: what }]))).type, "edit", what);
}

async function eveJoins(): Promise<Window> {
  const window = eve.open(project.id);
  await window.join();
  return window;
}

/** An edit written by hand, for what `JSON.stringify` would not write. */
function rawEdit(window: Window, value: string, more = `"base":${window.seq},"label":"x"`): string {
  const id = newId("raw");
  window.say(`{"type":"edit","id":"${id}",${more},"changes":[{"key":"k","value":${value}}]}`);
  return id;
}

test("messages that make no sense end that line and nothing else", async () => {
  const bad: Record<string, string> = {
    empty: "",
    "not JSON": "{",
    "a word": "hello",
    null: "null",
    list: "[]",
    "no type": "{}",
    "a type nobody knows": '{"type":"drop table"}',
    "the type of an object": '{"type":"constructor"}',
    "an edit without an id": '{"type":"edit","base":0,"label":"","changes":[]}',
    "an id that is no text": '{"type":"edit","id":{},"base":0,"label":"","changes":[]}',
    "a second join": `{"type":"join","protocol":${PROTOCOL},"session":"x"}`,
  };
  await Promise.all(
    Object.entries(bad).map(async ([name, text]) => {
      const window = await eveJoins();
      window.say(text);
      await until(`the end after ${name}`, () => window.closed !== null);
      assert.deepEqual(window.of("closing"), [{ type: "closing", why: "refused" }], name);
    }),
  );
  await Promise.all(
    [
      '{"type":"edit","id":"x","base":0,"label":"","changes":[]}',
      '{"type":"where","where":1}',
      `{"type":"join","protocol":${PROTOCOL}}`,
      `{"type":"join","protocol":${PROTOCOL},"session":""}`,
      `{"type":"join","protocol":${PROTOCOL},"session":"s","since":7}`,
      `{"type":"join","protocol":${PROTOCOL},"session":"s","since":{"epoch":"e","seq":-1}}`,
      `{"type":"join","protocol":${PROTOCOL},"session":"s","pending":["x"]}`,
    ].map(async (first) => {
      const window = await eve.open(project.id).connect();
      window.say(first);
      await until(`the end after ${first}`, () => window.closed !== null);
      assert.deepEqual(window.heard, [{ type: "closing", why: "refused" }], first);
    }),
  );
  await assertUnmoved("nonsense");
});

test("edits that can never be accepted are refused, and the line stays open", async () => {
  const window = await eveJoins();
  const refused = async (what: string, id: string, why = "invalid"): Promise<void> => {
    assert.deepEqual(await window.answer(id), { type: "refused", id, why }, what);
  };
  const deep = (levels: number): string => "[".repeat(levels) + "]".repeat(levels);
  await refused("a number that is no number", rawEdit(window, "1e999"));
  await refused("one deep inside", rawEdit(window, '{"a":[{"b":-1e999}]}'));
  await refused("half a character", rawEdit(window, '"\\ud800"'));
  await refused("__proto__ in a value", rawEdit(window, '{"__proto__":{"admin":true}}'));
  await refused("one level too deep", rawEdit(window, deep(LIMITS.depth + 1)));
  for (const more of [
    '"base":-1,"label":"x"',
    '"base":0.5,"label":"x"',
    '"base":"0","label":"x"',
    '"base":1e300,"label":"x"',
    '"label":"x"',
    '"base":0',
    '"base":0,"label":7',
    '"base":0,"label":"a\\nb"',
    `"base":0,"label":"${"x".repeat(LIMITS.labelLength + 1)}"`,
  ]) {
    await refused(more, rawEdit(window, "1", more));
  }
  const edit = (changes: unknown): string => window.edit(changes as never);
  await refused("no list", edit({ length: 3 }));
  await refused("no change", edit([null]));
  await refused("no key", edit([{ value: 1 }]));
  await refused("an empty key", edit([{ key: "", value: 1 }]));
  await refused("a key that is no text", edit([{ key: 7, value: 1 }]));
  await refused("a long key", edit([{ key: "x".repeat(LIMITS.keyLength + 1), value: 1 }]));
  await refused("__proto__ as a key", edit([{ key: "__proto__", value: 1 }]));
  await refused("__proto__ inside a key", edit([{ key: "node/__proto__/x", value: 1 }]));
  await refused(
    "a key twice",
    edit([
      { key: "a", value: 1 },
      { key: "a", value: 2 },
    ]),
  );
  const many = Array.from({ length: LIMITS.changes + 1 }, (_, i) => ({ key: `k${i}` }));
  await refused("too many changes", edit(many), "too-large");
  assert.equal(window.closed, null);
  assert.equal(window.seq, 0);

  // and what is only unusual goes in as it is
  const odd = [
    { key: "constructor", value: { toString: null, "": [] } },
    { key: 'quotes " and \t tabs \n lines \u2028', value: "\u0000 \u2028 \ud83d\ude00" },
    { key: "deep", value: JSON.parse(deep(LIMITS.depth)) as never },
    { key: "numbers", value: [1e308, -1e-308, Number.MAX_SAFE_INTEGER, 0.1] },
    { key: "null", value: null },
  ];
  assert.equal((await window.answer(edit(odd))).type, "edit");
  const other = eve.open(project.id);
  const expected = new Map<string, unknown>([
    ["meta/title", "x"],
    ...odd.map(({ key, value }) => [key, value] as const),
  ]);
  assert.deepEqual(new Map<string, unknown>((await other.join()).state), expected);
  // the same edit once more, as if the line had stuttered
  const twice = window.edits.at(-1)!.id;
  window.heard = [];
  window.edit([{ key: "x", value: 1 }], { id: twice });
  await until("an answer", () => window.of("refused").length === 1);
  await window.hangUp();
  await other.hangUp();
  await assertUnmoved("bad edits");
});

test("messages as large as they may be, made to become even larger, and larger ones", async () => {
  const size = LIMITS.messageBytes - 1000;
  const fill = (text: string): string => text.repeat(Math.floor(size / text.length));
  for (const [what, text] of Object.entries({
    "only opening brackets": "[".repeat(size),
    "only opening objects": fill('{"a":'),
    "millions of empty lists": `[${fill("[],")}[]]`,
    "one endless text": `"${"x".repeat(size)}"`,
    "one byte too many": "x".repeat(LIMITS.messageBytes + 1),
  })) {
    // somebody new each time, or the later ones would only wait for their share
    const window = (await new Visitor(PORT).introduce(what)).open(project.id);
    await window.join();
    const slowest = slowestAnswer();
    window.say(text);
    await until(`the end after ${what}`, () => window.closed !== null, 60_000);
    const worst = await slowest();
    await assertUnmoved(what);
    assert.ok(worst < 1_000, `${what}: Ann waited ${Math.round(worst)} ms`);
  }
});

/** Ann goes on working. Gives back the longest she had to wait for an edit to be saved. */
function slowestAnswer(): () => Promise<number> {
  let worst = 0;
  let stopped = false;
  const running = (async () => {
    while (!stopped) {
      const start = performance.now();
      await work.answer(work.edit([{ key: "k", value: start }]));
      worst = Math.max(worst, performance.now() - start);
      await sleep(5);
    }
  })();
  return async () => {
    stopped = true;
    await running;
    return worst;
  };
}

test("a flood of messages slows down whoever sends it, and nobody else", async () => {
  const windows = await Promise.all([eveJoins(), eveJoins(), eveJoins()]);
  const slowest = slowestAnswer();
  const listener = ann.open(project.id);
  await listener.join();
  for (let i = 0; i < 5_000; i++) for (const window of windows) window.say({ type: "where", where: i });
  for (let i = 0; i < 500; i++) windows[0].edit([{ key: "flood", value: i }]);
  await sleep(2_000);
  assert.ok((await slowest()) < 500);
  // they are read one after the other, and at this speed that takes a minute
  const seen = listener
    .of("people")
    .at(-1)!
    .people.map(({ where }) => Number(where));
  assert.ok(Math.max(...seen) < 2_000, `${seen.join()} of 5000 after two seconds`);
  await listener.hangUp();
  for (const window of windows) window.cut();
  await assertUnmoved("a flood");
});

test("where somebody is can say little, and never stops them", async () => {
  const window = await eveJoins();
  const other = await eveJoins();
  window.say({ type: "where", where: "x".repeat(LIMITS.whereBytes) });
  window.say('{"type":"where","where":{"__proto__":1}}');
  window.say({ type: "where" });
  window.say({ type: "where", where: { ok: true } });
  const last = (): unknown =>
    other
      .of("people")
      .at(-1)
      ?.people.find(({ session }) => session === window.session)?.where;
  await until("the last one", () => JSON.stringify(last()) === '{"ok":true}');
  assert.ok(other.of("people").every((message) => JSON.stringify(message).length < 5_000));
  assert.equal(window.closed, null);
  await window.hangUp();
  await other.hangUp();
});

test("bytes that are no WebSocket messages", async () => {
  const frames: Record<string, Buffer> = {
    "reserved bits": Buffer.from([0xff, 0x80, 0, 0, 0, 0]),
    "text that is no text": Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xc3, 0x28]),
    "not masked": Buffer.from([0x81, 0x02, 0x7b, 0x7d]),
    "a length nobody can have": Buffer.from([
      0x81, 0xff, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0,
    ]),
    "a long ping": Buffer.from([0x89, 0xfe, 0x10, 0x00, 0, 0, 0, 0]),
    binary: Buffer.from([0x82, 0x81, 0, 0, 0, 0, 0x7b]),
    garbage: Buffer.from(Array.from({ length: 5_000 }, (_, i) => (i * 7919) & 0xff)),
  };
  for (const [what, bytes] of Object.entries(frames)) {
    const window = await eveJoins();
    const { _socket: socket } = window.ws as unknown as { _socket: { write(bytes: Buffer): void } };
    socket.write(bytes);
    await until(`the end after ${what}`, () => window.closed !== null);
    await assertUnmoved(what);
  }
});

test("requests that are broken, unfinished or endless", async () => {
  const cookie = `Cookie: ${eve.headers.cookie}`;
  const start = `POST /api/v1/projects HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: http://${HOST}\r\nx-harness: 1\r\n${cookie}\r\n`;
  const upgrade = `Host: ${HOST}\r\nOrigin: http://${HOST}\r\n${cookie}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`;
  const requests: Record<string, string> = {
    "no request": "\r\n\r\n\u0000\u0001\u0002",
    "a bad path for a WebSocket": `GET /ws/v1/projects/%ZZ HTTP/1.1\r\n${upgrade}Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    "a WebSocket without a key": `GET /ws/v1/projects/${project.id} HTTP/1.1\r\n${upgrade}\r\n`,
    "another WebSocket version": `GET /ws/v1/projects/${project.id} HTTP/1.1\r\n${upgrade}Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 99\r\n\r\n`,
    "two slashes": `GET // HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`,
    "no host": "GET / HTTP/1.1\r\n\r\n",
    connect: `CONNECT ${HOST} HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`,
    trace: `TRACE / HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`,
    "a very long header": `GET / HTTP/1.1\r\nHost: ${HOST}\r\nx-long: ${"x".repeat(100_000)}\r\n\r\n`,
    "both ways of saying how long": `${start}Content-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`,
    "a chunk without an end": `${start}Transfer-Encoding: chunked\r\n\r\nffffffff\r\nxxxx`,
    "less than it promised": `${start}Content-Length: 1000\r\n\r\n{"name":`,
    "far more than allowed": `${start}Content-Length: 99999999999\r\n\r\n`,
  };
  await Promise.all(
    Object.entries(requests).map(async ([what, bytes]) => {
      const answer = await sendRaw(PORT, bytes, 300);
      assert.doesNotMatch(answer, /^HTTP\/1\.1 [235]/, what);
    }),
  );
  for (const [body, status] of [
    ["", 400],
    ["[]", 400],
    ['{"name":"x"}', 400],
    ['{"name":"x","state":{}}', 400],
    ['{"name":"x","state":[["k"]]}', 400],
    ['{"name":"x","state":[["k",1],["k",2]]}', 400],
    ['{"name":"x","state":[["__proto__",1]]}', 400],
    [`{"name":"x","state":[["k",${"[".repeat(50_000)}${"]".repeat(50_000)}]]}`, 400],
    [`{"name":"${"x".repeat(LIMITS.nameLength + 1)}","state":[]}`, 400],
    ['{"name":" \\u200b\\u202e ","state":[]}', 400],
    ['{"name":7,"state":[]}', 400],
  ] as const) {
    assert.equal((await eve.ask("POST", "/api/v1/projects", body)).status, status, body.slice(0, 60));
  }
  const lists = `{"name":"x","state":[["k",[${"[],".repeat(3_000_000)}[]]]]}`;
  assert.equal((await eve.ask("POST", "/api/v1/projects", lists)).status, 413);
  const invalid = Buffer.concat([
    Buffer.from('{"name":"'),
    Buffer.from([0xc3, 0x28]),
    Buffer.from('","state":[]}'),
  ]);
  const head = Buffer.from(`${start}Connection: close\r\nContent-Length: ${invalid.length}\r\n\r\n`);
  assert.match(await sendRaw(PORT, Buffer.concat([head, invalid])), /^HTTP\/1\.1 400/);
  // hung up without a goodbye, in the middle of everything
  for (let i = 0; i < 20; i++) {
    const socket = connect(PORT, "127.0.0.1", () => {
      socket.write(`${start}Content-Length: 100000\r\n\r\n{`);
      socket.resetAndDestroy();
    });
    socket.on("error", () => undefined);
  }
  await sleep(100);
  await assertUnmoved("bad requests");
});

test("one person can open only so many windows, and only so fast", async () => {
  const mob = await new Visitor(PORT).introduce("Mob");
  const windows = await Promise.all(Array.from({ length: 30 }, () => mob.open(project.id).connect()));
  const open = windows.filter(({ failed }) => failed === "");
  assert.ok(open.length <= 12, `${open.length} are open`);
  assert.match(windows.find(({ failed }) => failed !== "")!.failed, /429/);
  for (const window of open) window.cut();
  await sleep(50);
  let entered = 0;
  for (let i = 0; i < 100; i++) {
    const window = await mob.open(project.id).connect();
    if (window.failed === "") entered++;
    window.cut();
  }
  assert.ok(entered < 60, `${entered} got in`);
  const statuses = new Set<number>();
  for (let i = 0; i < 6; i++) {
    const answers = await Promise.all(Array.from({ length: 50 }, () => mob.ask("GET", "/api/v1/projects")));
    for (const { status } of answers) statuses.add(status);
  }
  assert.deepEqual(statuses, new Set([200, 429]));
  // somebody else is not made to wait for it
  assert.equal((await ann.ask("GET", "/api/v1/projects")).status, 200);
  await assertUnmoved("a mob");
});
