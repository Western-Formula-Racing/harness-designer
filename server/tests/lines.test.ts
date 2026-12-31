import assert from "node:assert/strict";
import { connect } from "node:net";
import type { RunningServer } from "../server.ts";
import type { ServerLimits } from "../limits.ts";
import {
  Visitor,
  dropFolder,
  makeFolder,
  originsAt,
  sleep,
  startOpen,
  test,
  testPort,
  until,
} from "./tools.ts";

const PORT = testPort(35);

/** With shorter times and smaller numbers than the real ones, or the tests would take minutes. */
async function withLimits(
  limits: Partial<ServerLimits>,
  run: (server: RunningServer) => Promise<void>,
): Promise<void> {
  const folder = await makeFolder();
  const server = await startOpen(folder, PORT, { limits });
  try {
    await run(server);
  } finally {
    await server.stop();
    await dropFolder(folder);
  }
}

test("a line that went silent is closed, one that only listens is not", () =>
  withLimits({ aliveMs: 500, silentMs: 2_000 }, async () => {
    const ann = await new Visitor(PORT).introduce("Ann");
    const project = await ann.create("Silence");
    const listener = ann.open(project.id);
    await listener.join();
    const dead = await ann.open(project.id).connect({ autoPong: false });
    dead.say({ type: "join", protocol: 1, session: "dead" });
    await until("the silent one to be closed", () => dead.closed !== null, 8_000);
    await until("a word that all is well", () => listener.of("alive").length >= 2, 5_000);
    assert.equal(listener.closed, null);
  }));

test("a line that never says who it is, and half a request, do not stay", () =>
  withLimits({ joinMs: 500, headersMs: 900 }, async () => {
    const ann = await new Visitor(PORT).introduce("Ann");
    const project = await ann.create("Nothing");
    const window = await ann.open(project.id).connect();
    await until("the end", () => window.closed !== null, 5_000);
    assert.deepEqual(window.heard, [{ type: "closing", why: "refused" }]);

    let ended = false;
    const socket = connect(PORT, "127.0.0.1", () => socket.write("GET / HTTP/1.1\r\nHost: 127.0"));
    socket.on("close", () => (ended = true)).on("error", () => undefined);
    socket.resume();
    await until("half a request to be dropped", () => ended, 5_000);
  }));

test("whoever does not read is dropped, and the others go on", () =>
  withLimits({ waitingBytes: 2 * 1024 * 1024 }, async (server) => {
    const ann = await new Visitor(PORT).introduce("Ann");
    const ben = await new Visitor(PORT).introduce("Ben");
    const project = await ann.create("Slow");
    const a = ann.open(project.id);
    const slow = ben.open(project.id);
    await a.join();
    await slow.join();
    (slow.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    const there = (): number => server.store.projects.get(project.id)!.members.size;
    const value = "x".repeat(500_000);
    let edits = 0;
    while (there() === 2 && edits < 60) {
      assert.equal((await a.answer(a.edit([{ key: "k", value: value + edits }]))).type, "edit");
      edits++;
    }
    assert.equal(there(), 1);
    assert.ok(edits >= 4, `dropped after ${edits} edits`);
    slow.cut();
    await until("the end", () => slow.closed !== null);
    assert.equal((await slow.rejoin()).seq, edits);
    assert.deepEqual(slow.state, a.state);
  }));

test("a drawing cannot grow without end, and can always be made smaller", () =>
  withLimits({ stateBytes: 10_000 }, async () => {
    const ann = await new Visitor(PORT).introduce("Ann");
    const a = ann.open((await ann.create("Large", [["big", "x".repeat(20_000)]])).id);
    await a.join();
    const more = a.edit([{ key: "more", value: 1 }]);
    assert.deepEqual(await a.answer(more), { type: "refused", id: more, why: "too-large" });
    assert.equal((await a.answer(a.edit([{ key: "big", value: "x".repeat(15_000) }]))).type, "edit");
    assert.equal((await a.answer(a.edit([{ key: "big" }, { key: "small", value: 1 }]))).type, "edit");
  }));

test("a proper stop tells everybody, keeps the last edit, and lets a new server start at once", async () => {
  const folder = await makeFolder();
  let server = await startOpen(folder, PORT);
  try {
    const ann = await new Visitor(PORT).introduce("Ann");
    const project = await ann.create("Stop");
    const a = ann.open(project.id);
    await a.join();
    const last = a.edit([{ key: "k", value: "last" }]);
    const lurker = await ann.open(project.id).connect();
    await sleep(1);
    await server.stop();
    await until("both ends", () => a.closed !== null && lurker.closed !== null);
    assert.equal(a.of("closing")[0]?.why, "unavailable");
    server = await startOpen(folder, PORT, { origins: originsAt(PORT) });
    const back = await a.rejoin(last);
    const known = a.edits.some(({ id }) => id === last);
    assert.equal(back.pending, known ? "applied" : "not-applied");
    assert.equal(a.state.get("k"), known ? "last" : undefined);
  } finally {
    await server.stop();
    await dropFolder(folder);
  }
});
