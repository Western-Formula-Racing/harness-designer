import assert from "node:assert/strict";
import { appendFile, readFile, readdir, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Me, ProjectList, ProjectSummary } from "../../src/collab/types.ts";
import { frame } from "../disk.ts";
import type { RunningServer } from "../server.ts";
import { TestDisk, noSpace, type Operation } from "./disks.ts";
import {
  ServerProcess,
  Visitor,
  dropFolder,
  makeFolder,
  sleep,
  sorted,
  startOpen,
  test,
  testPort,
  until,
  wholeList,
  type Window,
} from "./tools.ts";

const PORT = testPort(15);
/** a disk that failed is tried again at once, or the tests would only wait */
const limits = { retryDiskMs: 0 };

interface Bench {
  folder: string;
  disk: TestDisk;
  server: RunningServer;
  ann: Visitor;
  ben: Visitor;
  /** where the files of a project are */
  files(project: ProjectSummary): string;
  restart(): Promise<void>;
}

async function bench(run: (bench: Bench) => Promise<void>): Promise<void> {
  const folder = await makeFolder();
  const disk = new TestDisk();
  const one: Bench = {
    folder,
    disk,
    server: await startOpen(folder, PORT, { disk, limits }),
    ann: await new Visitor(PORT).introduce("Ann"),
    ben: await new Visitor(PORT).introduce("Ben"),
    files: ({ id }) => join(folder, "projects", id),
    restart: async () => {
      await one.server.stop();
      one.server = await startOpen(folder, PORT, { disk, limits });
    },
  };
  try {
    await run(one);
  } finally {
    disk.meddle = () => undefined;
    await one.server.stop();
    await dropFolder(folder);
  }
}

async function list(visitor: Visitor): Promise<ProjectSummary[]> {
  return (await visitor.ask<ProjectList>("GET", "/api/v1/projects")).body.projects;
}

/** Refuses an operation on files whose path has this in it. */
function refuse(operation: Operation, part: string): TestDisk["meddle"] {
  return (what, path) => {
    if (what === operation && path.includes(part)) throw noSpace();
  };
}

async function closing(window: Window): Promise<string | undefined> {
  await until("the server to hang up", () => window.closed !== null);
  return window.of("closing").at(-1)?.why;
}

test("nobody hears of an edit before it is flushed, and the next one waits for it", () =>
  bench(async ({ disk, ann, ben }) => {
    const project = await ann.create("Flush first");
    const a = ann.open(project.id);
    const b = ben.open(project.id);
    await a.join();
    await b.join();
    let release = (): void => undefined;
    const held = new Promise<void>((done) => (release = done));
    let holding = false;
    disk.meddle = (operation, path) => {
      if (operation !== "sync" || !path.endsWith("log.ndjson")) return undefined;
      holding = true;
      return held;
    };
    const one = a.edit([{ key: "k", value: 1 }]);
    await until("the flush", () => holding);
    const two = b.edit([{ key: "k", value: 2 }]);
    const late = ben.open(project.id);
    const joining = late.join();
    await sleep(80);
    assert.equal(a.of("edit").length + b.of("edit").length + b.of("behind").length + late.heard.length, 0);
    release();
    assert.equal((await a.answer(one)).type, "edit");
    assert.equal((await b.answer(two)).type, "behind");
    assert.equal((await joining).seq, 1);
  }));

for (const operation of ["write", "sync"] as const) {
  test(`a failed ${operation}: never shown as saved, everybody is told, and it goes on once the disk does`, () =>
    bench(async (one) => {
      const { disk, ann, ben, files } = one;
      const project = await ann.create("Full disk");
      const other = await ann.create("Another one");
      const a = ann.open(project.id);
      const b = ben.open(project.id);
      const c = ben.open(other.id);
      await Promise.all([a.join(), b.join(), c.join()]);
      await a.answer(a.edit([{ key: "k", value: "good" }]));

      disk.meddle = refuse(operation, project.id);
      const lost = a.edit([{ key: "k", value: "lost" }]);
      assert.equal(await closing(a), "unavailable");
      assert.equal(await closing(b), "unavailable");
      assert.ok(!a.heard.some((m) => (m.type === "edit" && m.edit.id === lost) || m.type === "refused"));
      assert.equal(b.of("edit").length, 1);
      // while the disk stays like this nobody is let in to be thrown out again
      await assert.rejects(b.rejoin());
      assert.equal(b.of("closing").at(-1)?.why, "unavailable");
      // nor is the disk left with less room than before
      assert.ok(!(await readdir(files(project))).some((name) => /probe|\.new$/.test(name)));
      // and the others do not notice
      assert.equal((await c.answer(c.edit([{ key: "k", value: 1 }]))).type, "edit");

      disk.meddle = () => undefined;
      const back = await a.rejoin(lost);
      assert.equal(back.pending, "not-applied");
      assert.equal(back.seq, 1);
      const again = await a.answer(a.edit([{ key: "k", value: "second" }]));
      assert.equal(again.type === "edit" && again.edit.seq, 2);
      await b.rejoin();
      assert.deepEqual(b.state, a.state);

      await one.restart();
      const all = await wholeList(ann, project.id);
      assert.deepEqual(
        all.edits.map(({ changes }) => changes[0]!.value),
        ["good", "second"],
      );
      assert.ok(!(await readFile(join(files(project), "log.ndjson"), "utf8")).includes("lost"));
    }));
}

test("a disk that also refuses to cut the log back lets nobody in, and works again later", () =>
  bench(async ({ disk, ann }) => {
    const project = await ann.create("Stubborn");
    const a = ann.open(project.id);
    await a.join();
    let syncs = 0;
    disk.meddle = (operation, path) => {
      // the edit, and then twice the flush after cutting it off again
      if (operation === "sync" && path.endsWith("log.ndjson") && ++syncs <= 3) throw noSpace();
    };
    const lost = a.edit([{ key: "k", value: "lost" }]);
    assert.equal(await closing(a), "unavailable");
    await assert.rejects(a.rejoin(lost));
    await assert.rejects(a.rejoin(lost));
    assert.equal((await a.rejoin(lost)).pending, "not-applied");
    assert.equal(syncs, 4);
  }));

test("a clock that is put back does not keep a disk from being tried again", () =>
  bench(async (one) => {
    await one.server.stop();
    one.server = await startOpen(one.folder, PORT, { disk: one.disk, limits: { retryDiskMs: 300 } });
    const project = await one.ann.create("Clock");
    const a = one.ann.open(project.id);
    await a.join();
    const real = Date.now;
    try {
      Date.now = () => real() + 3600_000;
      one.disk.meddle = refuse("sync", "log.ndjson");
      const id = a.edit([{ key: "k", value: 1 }]);
      assert.equal(await closing(a), "unavailable");
      one.disk.meddle = () => undefined;
      Date.now = real;
      await assert.rejects(a.rejoin(id), /not joined/, "it is left alone for a moment");
      await sleep(350);
      assert.equal((await a.rejoin(id)).pending, "not-applied");
    } finally {
      Date.now = real;
    }
  }));

test("health says what the disk really does", () =>
  bench(async ({ disk, ann }) => {
    assert.equal((await ann.ask("GET", "/healthz")).status, 200);
    disk.log.length = 0;
    await ann.ask("GET", "/healthz");
    assert.ok(disk.log.some(({ operation, path }) => operation === "sync" && path.includes("health")));
    disk.meddle = refuse("sync", "health");
    assert.equal((await ann.ask("GET", "/healthz")).status, 503);
    disk.meddle = () => undefined;
    assert.equal((await ann.ask("GET", "/healthz")).status, 200);
  }));

test("making, renaming and deleting a project, and a name, fail as a whole when the disk does", () =>
  bench(async (one) => {
    const { disk, ann, folder } = one;
    const project = await ann.create("Before");
    const path = `/api/v1/projects/${project.id}`;
    const storage = { error: { code: "storage" } };
    for (const [operation, part] of [
      ["write", "log.ndjson"],
      ["sync", "meta.json"],
      ["rename", "projects"],
      ["flush-folder", "projects"],
    ] as const) {
      disk.meddle = refuse(operation, part);
      const failed = await ann.ask("POST", "/api/v1/projects", { name: "New one", state: [["k", 1]] });
      assert.deepEqual([failed.status, failed.body], [503, storage], operation);
      disk.meddle = () => undefined;
      assert.deepEqual(await readdir(join(folder, "projects")), [project.id]);
    }
    disk.meddle = refuse("write", "meta.json");
    assert.equal((await ann.ask("PATCH", path, { name: "After" })).status, 503);
    assert.equal((await ann.ask("DELETE", path)).status, 503);
    disk.meddle = refuse("write", "people.json");
    assert.deepEqual((await ann.ask("PUT", "/api/v1/me", { name: "Anna" })).body, storage);
    disk.meddle = () => undefined;
    assert.deepEqual(
      (await list(ann)).map(({ name }) => name),
      ["Before"],
    );
    assert.equal((await ann.ask<Me>("GET", "/api/v1/me")).body.person.name, "Ann");
    await one.restart();
    assert.deepEqual(
      (await list(ann)).map(({ name }) => name),
      ["Before"],
    );
    // the name was let go of
    await ann.create("New one");
  }));

test("a snapshot that cannot be written costs nothing", () =>
  bench(async (one) => {
    const { disk, ann, files } = one;
    const project = await ann.create("No snapshot");
    const a = ann.open(project.id);
    await a.join();
    disk.meddle = refuse("write", "snapshot.json");
    for (let i = 0; i < 10; i++) await a.answer(a.edit([{ key: `k${i}`, value: i }]));
    await a.hangUp();
    await one.restart();
    // not even the beginning of one, which on a full disk takes room
    assert.deepEqual((await readdir(files(project))).sort(), ["log.ndjson", "meta.json"]);
    assert.deepEqual(sorted((await ann.open(project.id).join()).state!), sorted(a.state));
  }));

/** A project with ten edits, a server that has stopped, and somebody who changes the files. */
async function tampered(
  change: (files: string) => Promise<void>,
  look: (bench: Bench, project: ProjectSummary, before: Window) => Promise<void>,
): Promise<void> {
  await bench(async (one) => {
    const { ann, files, folder, disk } = one;
    const project = await ann.create("Tampered");
    const other = await ann.create("Untouched");
    const a = ann.open(project.id);
    await a.join();
    for (let i = 1; i <= 10; i++) await a.answer(a.edit([{ key: `k${i}`, value: "x".repeat(50) }]));
    await one.server.stop();
    await change(files(project));
    one.server = await startOpen(folder, PORT, { disk, limits });
    const c = ann.open(other.id);
    await c.join();
    assert.equal((await c.answer(c.edit([{ key: "k", value: 1 }]))).type, "edit");
    await look(one, project, a);
  });
}

async function assertDamaged({ ann }: Bench, project: ProjectSummary): Promise<void> {
  const a = ann.open(project.id);
  await assert.rejects(a.join());
  assert.equal(a.of("closing")[0]?.why, "unavailable");
  const state = await ann.ask("GET", `/api/v1/projects/${project.id}/state`);
  assert.deepEqual([state.status, state.body], [409, { error: { code: "damaged" } }]);
  const summaries = await list(ann);
  assert.equal(summaries.find(({ id }) => id === project.id)?.damaged, true);
  assert.equal(summaries.filter(({ damaged }) => damaged).length, 1);
}

test("half a line at the end is cut off, and everything before it stays", () =>
  tampered(
    async (files) => {
      await rm(join(files, "snapshot.json"));
      const label = "far longer than the next edit ".repeat(100);
      const line = frame(`{"seq":11,"id":"x","by":{"id":"p","name":"n"},"at":1,"label":"${label}"}\t[]`);
      await appendFile(join(files, "log.ndjson"), line.subarray(0, 2_000));
    },
    async ({ ann, files }, project, before) => {
      const a = ann.open(project.id);
      const joined = await a.join();
      assert.equal(joined.seq, 10);
      assert.deepEqual(sorted(a.state), sorted(before.state));
      await a.answer(a.edit([{ key: "after", value: 1 }]));
      const lines = (await readFile(join(files(project), "log.ndjson"), "utf8")).split("\n");
      assert.equal(lines.length, 13);
      assert.ok(lines.at(-1) === "", "something is left of the half line");
    },
  ));

test("one wrong byte in an old edit damages that project alone", () =>
  tampered(async (files) => {
    const log = join(files, "log.ndjson");
    const bytes = await readFile(log);
    const at = bytes.indexOf('"key":"k4"') + 25;
    bytes[at] = bytes[at]! ^ 1;
    await writeFile(log, bytes);
  }, assertDamaged));

test("one wrong byte in the last edit is not taken for an interrupted write", () =>
  tampered(async (files) => {
    const log = join(files, "log.ndjson");
    const bytes = await readFile(log);
    bytes[bytes.length - 20]! ^= 1;
    await writeFile(log, bytes);
    await rm(join(files, "snapshot.json"));
  }, assertDamaged));

/** As the power going would leave it: the server was running, and nothing says it stopped. */
async function uncleanStop(files: string): Promise<void> {
  const path = join(files, "..", "..", "server.json");
  const file = JSON.parse((await readFile(path, "utf8")).slice(9)) as Record<string, unknown>;
  await writeFile(path, frame(JSON.stringify({ ...file, running: "another start of the machine" })));
}

/** Spoils the inside of edit `seq`, which keeps its line break. Gives back the line as it is then. */
async function tear(files: string, seq: number): Promise<string> {
  const log = join(files, "log.ndjson");
  const lines = (await readFile(log, "latin1")).split("\n");
  lines[seq] = lines[seq]!.slice(0, -40) + "\0".repeat(40);
  await writeFile(log, lines.join("\n"), "latin1");
  return lines[seq];
}

test("after an unclean stop a last line with a hole in it is cut off and kept aside", async () => {
  let torn = "";
  await tampered(
    async (files) => {
      await rm(join(files, "snapshot.json"));
      torn = await tear(files, 10);
      await uncleanStop(files);
    },
    async ({ ann, files }, project) => {
      const a = ann.open(project.id);
      assert.equal((await a.join()).seq, 9);
      assert.ok(!a.state.has("k10"));
      assert.equal(await readFile(join(files(project), "cut-off-after-9"), "latin1"), torn);
      const again = await a.answer(a.edit([{ key: "after", value: 1 }]));
      assert.equal(again.type === "edit" && again.edit.seq, 10);
      const log = await readFile(join(files(project), "log.ndjson"), "latin1");
      assert.equal(log.split("\n").length, 12);
      assert.ok(!log.includes("\0"));
    },
  );
});

test("the same hole after a proper stop, further up, or in what a snapshot has, is damage", async () => {
  const untouched =
    (bytes: () => string): Parameters<typeof tampered>[1] =>
    async (one, project) => {
      await assertDamaged(one, project);
      const files = await readdir(one.files(project));
      assert.ok(!files.some((name) => name.startsWith("cut-off")));
      assert.ok((await readFile(join(one.files(project), "log.ndjson"), "latin1")).includes(bytes()));
    };
  let torn = "";
  const line = (): string => torn;
  await tampered(async (files) => {
    await rm(join(files, "snapshot.json"));
    torn = await tear(files, 10);
  }, untouched(line));
  await tampered(async (files) => {
    await rm(join(files, "snapshot.json"));
    torn = await tear(files, 9);
    await uncleanStop(files);
  }, untouched(line));
  await tampered(async (files) => {
    torn = await tear(files, 10);
    await uncleanStop(files);
  }, untouched(line));
});

test("a missing edit in the middle, and a log that lost saved edits, are noticed", async () => {
  await tampered(async (files) => {
    const log = join(files, "log.ndjson");
    const lines = (await readFile(log, "utf8")).split("\n");
    lines.splice(5, 1);
    await writeFile(log, lines.join("\n"));
  }, assertDamaged);
  // the snapshot remembers how far it was, and what is left is not cut any further
  let left = 0;
  await tampered(
    async (files) => {
      const log = join(files, "log.ndjson");
      left = (await stat(log)).size - 30;
      await truncate(log, left);
    },
    async (one, project) => {
      await assertDamaged(one, project);
      assert.equal((await stat(join(one.files(project), "log.ndjson"))).size, left);
    },
  );
});

test("missing files are damage too, and are never made anew", async () => {
  await tampered((files) => rm(join(files, "log.ndjson")), assertDamaged);
  await tampered((files) => writeFile(join(files, "log.ndjson"), ""), assertDamaged);
  await tampered((files) => writeFile(join(files, "meta.json"), "{}"), assertDamaged);
  await tampered((files) => rm(join(files, "meta.json")), assertDamaged);
});

test("deleting a project whose name cannot be read keeps what is left of it, also when it comes back", () =>
  tampered(
    (files) => writeFile(join(files, "meta.json"), 'half of {"name":"Tampered"'),
    async ({ ann, files }, project) => {
      const kept = (): Promise<string> => readFile(join(files(project), "meta.json.damaged"), "utf8");
      const path = `/api/v1/projects/${project.id}`;
      assert.equal((await ann.ask("DELETE", path)).status, 200);
      assert.equal(await kept(), 'half of {"name":"Tampered"');
      assert.equal((await ann.ask("POST", `${path}/restore`)).status, 200);
      assert.equal((await ann.ask("PATCH", path, { name: "By hand" })).status, 200);
      assert.equal(await kept(), 'half of {"name":"Tampered"');
    },
  ));

test("a snapshot that is damaged, or of another list, is not used", async () => {
  const whole = async (one: Bench, project: ProjectSummary, before: Window): Promise<void> => {
    const a = one.ann.open(project.id);
    await a.join();
    assert.deepEqual(sorted(a.state), sorted(before.state));
  };
  await tampered(async (files) => {
    const path = join(files, "snapshot.json");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("xxxxx", "xxxxy"));
  }, whole);
  // whole in itself, and wrong: it says something else than the log
  await tampered(async (files) => {
    const path = join(files, "snapshot.json");
    const [head, body] = (await readFile(path, "utf8")).split("\n") as [string, string];
    const wrong = JSON.parse(head.slice(9)) as Record<string, unknown>;
    await writeFile(
      path,
      Buffer.concat([
        frame(JSON.stringify({ ...wrong, sum: "00000000" })),
        frame(body.slice(9).replace("xxxxx", "y")),
      ]),
    );
  }, whole);
});

test("without the list of people everybody is asked again, and no drawing is touched", () =>
  bench(async (one) => {
    const { ann, folder, disk } = one;
    await ann.create("Still here");
    await one.server.stop();
    await writeFile(join(folder, "people.json"), "garbage\n");
    one.server = await startOpen(folder, PORT, { disk, limits });
    assert.equal((await ann.ask<Me>("GET", "/api/v1/me")).body.needsName, true);
    assert.equal((await list(ann))[0]?.name, "Still here");
    assert.ok((await readdir(folder)).some((name) => name.startsWith("people.json.damaged-")));
  }));

test("an old number means nothing any more when the list went back in time", async () => {
  await bench(async (one) => {
    const { ann, folder, disk } = one;
    const project = await ann.create("Epochs");
    const a = ann.open(project.id);
    const first = await a.join();
    await a.answer(a.edit([{ key: "k", value: 1 }]));
    await a.hangUp();
    await one.restart();
    assert.equal((await a.rejoin()).epoch, first.epoch, "a proper stop changes nothing");
    await a.hangUp();

    // as after a power cut, and after putting back a backup
    const server = join(folder, "server.json");
    for (const change of [{ running: "another start of the machine" }, { copy: true }]) {
      await one.server.stop();
      const file = JSON.parse((await readFile(server, "utf8")).slice(9)) as Record<string, unknown>;
      await writeFile(server, frame(JSON.stringify({ ...file, ...change })));
      one.server = await startOpen(folder, PORT, { disk, limits });
      const old = a.epoch;
      const joined = await a.rejoin();
      assert.notEqual(joined.epoch, old);
      assert.ok(joined.state);
      await a.hangUp();
    }

    // somebody holds an edit the disk lost although it said it had it
    const old = a.epoch;
    a.seq = 5;
    const joined = await a.rejoin();
    assert.notEqual(joined.epoch, old);
    assert.equal(joined.seq, 1);
    // the next one with the old epoch must not get edits either, whatever its number
    const b = one.ben.open(project.id);
    assert.ok((await b.join({ since: { epoch: old, seq: 1 } })).state);
  });
});

test("after a crash the last edit is written and flushed once more before anybody sees it", () =>
  bench(async (one) => {
    const { ann, folder, disk } = one;
    const project = await ann.create("Doubt");
    const a = ann.open(project.id);
    await a.join();
    await a.answer(a.edit([{ key: "k", value: 1 }]));
    const flushes = async (): Promise<string[]> => {
      disk.log.length = 0;
      await a.rejoin();
      await a.hangUp();
      return disk.log.filter(({ path }) => path.endsWith("log.ndjson")).map(({ operation }) => operation);
    };
    await one.restart();
    assert.deepEqual(await flushes(), ["open"]);

    // a flush fails, and the server is stopped before it could look at what is there
    await a.rejoin();
    disk.meddle = refuse("sync", project.id);
    const lost = a.edit([{ key: "k", value: "never flushed" }]);
    assert.equal(await closing(a), "unavailable");
    await one.server.stop();
    disk.meddle = () => undefined;
    one.server = await startOpen(folder, PORT, { disk, limits });
    // the start read the project already: written and flushed, and only then opened
    const { log } = disk;
    const of = (operation: Operation): number =>
      log.findLastIndex((entry) => entry.operation === operation && entry.path.endsWith("log.ndjson"));
    assert.ok(of("write") > log.findLastIndex(({ path }) => path.endsWith("server.json")));
    assert.ok(of("sync") > of("write"));
    assert.equal((await a.rejoin(lost)).pending, "applied");
    assert.equal(a.state.get("k"), "never flushed");
  }));

test("a folder of a newer server is left alone", () =>
  bench(async ({ server, folder }) => {
    await server.stop();
    await writeFile(
      join(folder, "server.json"),
      frame(JSON.stringify({ format: 2, generation: "x", running: null })),
    );
    await assert.rejects(startOpen(folder, PORT), /newer server/);
  }));

test("two servers on one folder: the second does not start, and a killed one is not in the way", async () => {
  const folder = await makeFolder();
  const first = await ServerProcess.open(folder, testPort(16));
  try {
    await assert.rejects(ServerProcess.open(folder, testPort(17)), /Another server is using/);
    await assert.rejects(startOpen(folder, testPort(17)), /Another server is using/);
    assert.equal(first.exit, null);
    await first.kill("SIGKILL");
    const third = await ServerProcess.open(folder, testPort(17));
    await third.kill("SIGTERM");
    assert.equal(third.exit?.code, 0);
  } finally {
    await first.kill();
    await dropFolder(folder);
  }
});

test("a project nobody has open leaves the memory and comes back", () =>
  bench(async (one) => {
    await one.server.stop();
    one.server = await startOpen(one.folder, PORT, { limits: { idleMs: 0 } });
    const project = await one.ann.create("Idle");
    const a = one.ann.open(project.id);
    await a.join();
    await a.answer(a.edit([{ key: "k", value: 1 }]));
    one.server.store.unloadIdle();
    await a.answer(a.edit([{ key: "k", value: 2 }]));
    await a.hangUp();
    await sleep(5);
    const real = one.server.store.projects.get(project.id)!;
    await until("it to be idle", () => real.isIdle(performance.now()));
    one.server.store.unloadIdle();
    await until("it to be gone", () => !real.isIdle(performance.now()));
    assert.equal((await list(one.ann)).find(({ id }) => id === project.id)?.seq, 2);
    assert.deepEqual((await a.rejoin()).edits, []);
  }));

test("a project that was never finished is cleared away at the next start", () =>
  bench(async (one) => {
    const project = await one.ann.create("Whole");
    await one.server.stop();
    const root = join(one.folder, "projects");
    await rename(join(root, project.id), join(root, `new-${project.id}`));
    one.server = await startOpen(one.folder, PORT, { limits });
    assert.deepEqual(await list(one.ann), []);
    assert.deepEqual(await readdir(root), []);
  }));
