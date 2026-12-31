import assert from "node:assert/strict";
import type { StatsFs } from "node:fs";
import { connect, type Socket } from "node:net";
import type { ProjectSummary } from "../../src/collab/types.ts";
import type { ServerLimits } from "../limits.ts";
import type { Project } from "../project.ts";
import type { RunningServer, ServerOptions } from "../server.ts";
import { OpenSignIn } from "../signin.ts";
import { TestDisk } from "./disks.ts";
import {
  Visitor,
  dropFolder,
  makeFolder,
  sleep,
  startOpen,
  test,
  testPort,
  until,
  type Window,
} from "./tools.ts";

/** What everybody together may use of the memory and of the disk. */
const PORT = testPort(45);
const MB = 1024 * 1024;

interface Bench {
  disk: TestDisk;
  server: RunningServer;
  ann: Visitor;
  ben: Visitor;
}

async function bench(
  limits: Partial<ServerLimits>,
  run: (bench: Bench) => Promise<void>,
  more: Partial<ServerOptions> = {},
): Promise<void> {
  const folder = await makeFolder();
  const disk = new TestDisk();
  const server = await startOpen(folder, PORT, { disk, limits, ...more });
  try {
    const ann = await new Visitor(PORT).introduce("Ann");
    await run({ disk, server, ann, ben: await new Visitor(PORT).introduce("Ben") });
  } finally {
    disk.meddle = () => undefined;
    await server.stop();
    await dropFolder(folder);
  }
}

/** A project with one piece of this size. */
function large(server: RunningServer, name: string, bytes: number): Promise<Project> {
  const value = JSON.stringify("x".repeat(bytes));
  return server.store.create(name, [{ key: '"big"', value }], { id: "p", name: "Ann" });
}

/** A project whose first state has to be read from the log, and a disk that waits with it until it is let go. */
async function heldBack({ disk, ann }: Bench): Promise<{
  path: string;
  /** how many are waiting */
  held(): number;
  release(): void;
}> {
  const project = await ann.create("Held back");
  const window = ann.open(project.id);
  await window.join();
  await window.answer(window.edit([{ key: "k", value: 1 }]));
  let held = 0;
  let release = (): void => undefined;
  const gate = new Promise<void>((done) => (release = done));
  disk.meddle = (operation, path) => {
    if (operation !== "open" || !path.includes(project.id)) return undefined;
    held++;
    return gate;
  };
  return { path: `/api/v1/projects/${project.id}`, held: () => held, release };
}

const statusOf = async (visitor: Visitor, path: string): Promise<number> =>
  (await visitor.ask("GET", path)).status;

/** For somebody who must not be let in: 0 when they were, and now wait with the others. */
const refusal = (visitor: Visitor, path: string): Promise<number> =>
  Promise.race([statusOf(visitor, path), sleep(2_000).then(() => 0)]);

/** The server hears a moment later that somebody is gone. */
async function untilLetIn(visitor: Visitor, path: string): Promise<void> {
  const end = performance.now() + 5_000;
  while ((await statusOf(visitor, path)) !== 200) {
    assert.ok(performance.now() < end, "the place is never free again");
    await sleep(100);
  }
}

test("only so many drawings are read at once, by one person and by everybody", () =>
  bench({}, async (one) => {
    const { path, held, release } = await heldBack(one);
    const people = [one.ann, one.ben];
    for (const name of ["Cid", "Dan", "Eve"]) people.push(await new Visitor(PORT).introduce(name));
    const late = people.pop()!;
    const first = `${path}/state?seq=0`;
    const reading = [statusOf(one.ann, first), statusOf(one.ann, first)];
    await until("two of Ann's", () => held() === 2);
    assert.equal(await refusal(one.ann, first), 429);
    for (const person of people.slice(1)) reading.push(statusOf(person, first), statusOf(person, first));
    await until("eight in all", () => held() === 8);
    assert.equal(await refusal(late, first), 429);
    assert.equal((await late.ask("POST", `${path}/copy`, { name: "Copy", seq: 0 })).status, 429);
    // the list of projects costs next to nothing
    assert.equal(await statusOf(late, "/api/v1/projects"), 200);
    release();
    assert.deepEqual(await Promise.all(reading), Array(8).fill(200));
    await untilLetIn(late, first);
  }));

test("hanging up does not make room for one more while the server still works on it", () =>
  bench({}, async (one) => {
    const { path, held, release } = await heldBack(one);
    const hangUp = new AbortController();
    const headers = { cookie: one.ann.headers.cookie!, origin: `http://127.0.0.1:${PORT}`, "x-harness": "1" };
    const gone = Promise.allSettled([
      fetch(`http://127.0.0.1:${PORT}${path}/state?seq=0`, { headers, signal: hangUp.signal }),
      fetch(`http://127.0.0.1:${PORT}${path}/copy`, {
        method: "POST",
        headers,
        body: '{"name":"Copy","seq":0}',
        signal: hangUp.signal,
      }),
    ]);
    await until("both", () => held() === 2);
    hangUp.abort();
    await gone;
    await sleep(100);
    assert.equal(await refusal(one.ann, `${path}/state?seq=0`), 429);
    release();
    await untilLetIn(one.ann, `${path}/state?seq=0`);
  }));

test("a drawing on its way to a slow reader takes a place until the reader has it or is gone", () =>
  bench({}, async ({ server, ann }) => {
    // more than the system takes off the server's hands
    const project = await large(server, "Large", 20 * MB);
    const request = `GET /api/v1/projects/${project.meta.id}/state HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nCookie: ${ann.headers.cookie}\r\n\r\n`;
    const slow = await Promise.all(
      [1, 2].map(
        () =>
          new Promise<Socket>((done) => {
            const socket = connect(PORT, "127.0.0.1", () => socket.write(request));
            socket.on("error", () => undefined);
            socket.once("data", () => done(socket.pause()));
          }),
      ),
    );
    const small = `/api/v1/projects/${(await ann.create("Small")).id}/state`;
    assert.equal(await statusOf(ann, small), 429);
    for (const socket of slow) socket.destroy();
    await untilLetIn(ann, small);
  }));

test("somebody who hung up before their turn takes no place for good", async () => {
  let gate = Promise.resolve();
  let waiting = 0;
  await bench(
    {},
    async ({ ann }) => {
      const path = `/api/v1/projects/${(await ann.create("Gone early")).id}/state`;
      let release = (): void => undefined;
      gate = new Promise((done) => (release = done));
      waiting = 0;
      const hangUp = new AbortController();
      const headers = { cookie: ann.headers.cookie! };
      const gone = Promise.allSettled(
        [1, 2].map(() => fetch(`http://127.0.0.1:${PORT}${path}`, { headers, signal: hangUp.signal })),
      );
      await until("both", () => waiting === 2);
      hangUp.abort();
      await gone;
      await sleep(100);
      release();
      await untilLetIn(ann, path);
    },
    {
      // as when the keys of the sign-in have to be asked for first
      signIn: (people) => {
        const open = new OpenSignIn(people);
        return {
          start: () => open.start(),
          stop: () => open.stop(),
          check: async (request) => {
            const pass = await open.check(request);
            waiting++;
            await gate;
            return pass;
          },
        };
      },
    },
  );
});

/** The beginning of a message of 8 MB, and so many bytes of it. */
function beginMessage(window: Window, bytes: number): void {
  const head = Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0x80, 0, 0, 0, 0, 0, 0]);
  const { _socket: socket } = window.ws as unknown as { _socket: Socket };
  socket.write(Buffer.concat([head, Buffer.alloc(bytes, "x")]));
}

test("messages that arrive may not fill the memory together: the largest goes", () =>
  bench({ arrivingBytesTotal: MB }, async ({ ann, ben }) => {
    const project = await ann.create("Arriving");
    const a = ann.open(project.id);
    const b = ben.open(project.id);
    await a.join();
    await b.join();
    beginMessage(b, 0.4 * MB);
    await sleep(1_500);
    assert.equal(b.closed, null);
    // a request that would be too much on top of it is not even read
    const body = { name: "More", state: [["k", "x".repeat(0.7 * MB)]] };
    assert.equal((await ann.ask("POST", "/api/v1/projects", body)).status, 429);
    await ann.create("Little");
    beginMessage(a, 0.7 * MB);
    await until("the largest to be cut", () => a.closed !== null, 4_000);
    await sleep(1_200);
    assert.equal(b.closed, null);
  }));

test("what waits for slow readers may not fill the memory together", () =>
  bench({ waitingBytesTotal: 2 * MB }, async ({ server, ann, ben }) => {
    const project = await ann.create("Waiting");
    const a = ann.open(project.id);
    const slow = ben.open(project.id);
    const quiet = ben.open((await ann.create("Quiet")).id);
    await Promise.all([a.join(), slow.join(), quiet.join()]);
    for (const { ws } of [slow, quiet]) (ws as unknown as { _socket: Socket })._socket.pause();
    const there = (): number => server.store.projects.get(project.id)!.members.size;
    // far less than what may wait for one of them, and more than the system takes
    for (let i = 0; i < 40 && there() === 2; i++)
      await a.answer(a.edit([{ key: "k", value: i + "x".repeat(MB / 2) }]));
    await until("the slow one to be cut", () => there() === 1, 4_000);
    assert.equal(server.store.projects.get(quiet.project)!.members.size, 1);
    assert.equal((await a.answer(a.edit([{ key: "k", value: "on" }]))).type, "edit");
  }));

test("one person can send only so many bytes, however many windows they use", () =>
  bench({ bytesAtOnce: MB, bytesPerSecond: 0.4 * MB }, async ({ ann, ben }) => {
    const some = [["k", "x".repeat(0.6 * MB)]];
    const send = async (visitor: Visitor, name: string): Promise<number> =>
      (await visitor.ask("POST", "/api/v1/projects", { name, state: some })).status;
    assert.equal(await send(ann, "One"), 201);
    assert.equal(await send(ann, "Two"), 429);
    assert.equal(await send(ben, "Three"), 201);

    // over a line nothing is refused, it only has to wait
    const cid = await new Visitor(PORT).introduce("Cid");
    const dan = await new Visitor(PORT).introduce("Dan");
    const windows: Window[] = [];
    for (const [i, visitor] of [cid, cid, dan].entries()) {
      const window = visitor.open((await visitor.create(`Line ${i}`)).id);
      await window.join();
      windows.push(window);
    }
    const start = performance.now();
    const took = await Promise.all(
      windows.map(async (window) => {
        const id = window.edit([{ key: "k", value: "x".repeat(0.8 * MB) }]);
        assert.equal((await window.answer(id)).type, "edit");
        return performance.now() - start;
      }),
    );
    // 0.6 MB too much, at 0.4 MB a second
    assert.ok(Math.max(took[0]!, took[1]!) > 1_000, `Cid waited ${took.join(" and ")} ms`);
    assert.ok(took[2]! < 1_000, `Dan waited ${took[2]} ms`);
  }));

test("projects nobody has open keep no more than 32 MB together, and one in use stays", () =>
  bench({}, async ({ disk, server, ann }) => {
    const names = ["Used", "B", "C", "D"];
    const projects: Project[] = [];
    for (const name of names) projects.push(await large(server, name, 12 * MB));
    const [used, ...others] = projects as [Project, Project, Project, Project];
    const spare = (): number => projects.reduce((sum, { spareBytes }) => sum + spareBytes, 0);
    const a = ann.open(used.meta.id);
    await a.join();
    for (const project of others.toReversed()) await project.stateAt();
    await until("one to leave the memory", () => spare() <= 32 * MB);
    assert.deepEqual(
      others.map(({ spareBytes }) => spareBytes > 0),
      [true, false, true],
      "more left than had to, or the one that was just read",
    );
    disk.log.length = 0;
    assert.equal((await a.answer(a.edit([{ key: "k", value: 1 }]))).type, "edit");
    const opened = disk.log.filter(
      ({ operation, path }) => operation === "open" && /log\.ndjson$/.test(path),
    );
    assert.deepEqual(opened, [], "it had to be read again");

    // all of them in use, and then everybody leaves
    const windows = others.map((project) => ann.open(project.meta.id));
    for (const window of windows) await window.join();
    assert.equal(spare(), 0);
    for (const window of [a, ...windows]) await window.hangUp();
    await until("everybody to be gone", () => projects.every(({ members }) => members.size === 0));
    await until("enough to leave the memory", () => spare() <= 32 * MB, 3_000);
    assert.ok(spare() > 0);
  }));

test("a new project is refused while the disk is almost full, and edits still go in", () =>
  bench({}, async ({ disk, ann }) => {
    const project = await ann.create("There already");
    const a = ann.open(project.id);
    await a.join();
    let free = 512 * MB - 4096;
    disk.statfs = (() => Promise.resolve({ bavail: free / 4096, bsize: 4096 } as StatsFs)) as never;
    const make = (): ReturnType<Visitor["ask"]> =>
      ann.ask("POST", "/api/v1/projects", { name: "New", state: [] });
    const storage = { error: { code: "storage" } };
    const refused = await make();
    assert.deepEqual([refused.status, refused.body], [503, storage]);
    const copy = await ann.ask("POST", `/api/v1/projects/${project.id}/copy`, { name: "Copy" });
    assert.deepEqual([copy.status, copy.body], [503, storage]);
    assert.equal((await a.answer(a.edit([{ key: "k", value: 1 }]))).type, "edit");
    free = 512 * MB;
    assert.equal((await make()).status, 201);
  }));

test("deleted projects do not count towards how many there may be", () =>
  bench({ projects: 2 }, async ({ ann }) => {
    const first = await ann.create("One");
    await ann.create("Two");
    const more = (): ReturnType<typeof ann.ask> =>
      ann.ask<ProjectSummary>("POST", "/api/v1/projects", { name: "Three", state: [] });
    assert.equal((await more()).status, 429);
    await ann.ask("DELETE", `/api/v1/projects/${first.id}`);
    assert.equal((await more()).status, 201);
    assert.equal((await ann.ask("POST", "/api/v1/projects", { name: "Four", state: [] })).status, 429);
  }));
