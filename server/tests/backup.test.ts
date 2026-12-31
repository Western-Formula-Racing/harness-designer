import assert from "node:assert/strict";
import { chmod, cp, mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { backup, check } from "../backup.ts";
import { frame, readRecord, realDisk } from "../disk.ts";
import { LOG_FILE, Ledger, readLines } from "../ledger.ts";
import { TestDisk, noSpace, seeded } from "./disks.ts";
import { Racer } from "./racer.ts";
import type { Meta } from "../project.ts";
import {
  ServerProcess,
  Visitor,
  dropFolder,
  makeFolder,
  sorted,
  startOpen,
  test,
  testPort,
  until,
  wholeList,
  type Window,
} from "./tools.ts";

const PORT = testPort(40);

async function command(
  env: Record<string, string>,
  ...args: string[]
): Promise<{ code: number; output: string }> {
  const child = new ServerProcess(env, args);
  await until("the command", () => child.exit !== null, 30_000);
  return { code: child.exit!.code ?? -1, output: child.output };
}

test("a backup made while people edit is whole, and a server goes on from it", async () => {
  const folder = await makeFolder();
  const data = join(folder, "data");
  const server = await ServerProcess.open(data, PORT);
  let second: ServerProcess | undefined;
  try {
    const people = await Promise.all(["Ann", "Ben"].map((name) => new Visitor(PORT).introduce(name)));
    const project = await people[0]!.create("Copied");
    await people[0]!.create("Quiet");
    const racers = people.map((person, i) => new Racer(person.open(project.id), seeded(i)));
    const running = Promise.all(racers.map((racer) => racer.run(Infinity)));
    await until("some edits", () => racers[0]!.window.seq > 30);
    for (let i = 0; i < 3; i++) {
      const seq = racers[0]!.window.seq;
      const { code, output } = await command({ HARNESS_DATA: data }, "--backup", join(folder, `copy-${i}`));
      assert.equal(code, 0, output);
      assert.match(output, /Everything is whole/);
      assert.ok(
        Number(/copied up to edit (\d+)/.exec(output.split("\n").find((l) => l.includes("Copied"))!)![1]) >=
          seq,
      );
    }
    for (const racer of racers) racer.stopped = true;
    await running;
    const taken = await command({ HARNESS_DATA: data }, "--backup", join(folder, "copy-0"));
    assert.equal(taken.code, 1);
    assert.match(taken.output, /has something in it already/);

    second = await ServerProcess.open(join(folder, "copy-1"), PORT + 1);
    const visitor = new Visitor(PORT + 1, people[0]!.headers);
    const restored = await wholeList(visitor, project.id);
    const real = await wholeList(people[0]!, project.id);
    assert.ok(restored.edits.length < real.edits.length);
    assert.deepEqual(restored.edits, real.edits.slice(0, restored.edits.length));
    // whoever held the real list must not take the numbers of this one for the same
    const { window } = racers[0]!;
    const back = visitor.open(project.id);
    const joined = await back.join({ since: { epoch: window.epoch, seq: 5 } });
    assert.notEqual(joined.epoch, window.epoch);
    assert.ok(joined.state);
    assert.deepEqual(sorted(back.state), sorted(restored.state));
  } finally {
    await second?.kill();
    await server.kill();
    await dropFolder(folder);
  }
});

test("a check finds what is wrong and says where", async () => {
  const folder = await makeFolder();
  const data = join(folder, "data");
  const server = await ServerProcess.open(data, PORT + 2);
  try {
    const ann = await new Visitor(PORT + 2).introduce("Ann");
    const project = await ann.create("Checked");
    const other = await ann.create("Other");
    const a = ann.open(project.id);
    await a.join();
    for (let i = 0; i < 5; i++) await a.answer(a.edit([{ key: `k${i}`, value: "value" }]));
    await server.kill("SIGTERM");
    assert.equal((await check(data)).problems, 0);

    const files = join("projects", project.id);
    const broken = async (file: string, change: (text: string) => string): Promise<string> => {
      const copy = await mkdtemp(join(folder, "broken-"));
      await cp(data, copy, { recursive: true });
      await writeFile(join(copy, file), change(await readFile(join(copy, file), "utf8")));
      const { lines, problems } = await check(copy);
      assert.equal(problems, 1, lines.join("\n"));
      assert.ok(lines.some((line) => line.includes(other.id) && line.endsWith("whole")));
      const result = await command({}, "--check", copy);
      assert.equal(result.code, 1);
      return lines.find((line) => line.includes("DAMAGED"))!;
    };
    assert.match(
      await broken(join(files, LOG_FILE), (text) =>
        text.replace('"key":"k2","value":"value"', '"key":"k2","value":"valuf"'),
      ),
      new RegExp(`${project.id}: DAMAGED, edit 3`),
    );
    assert.match(await broken(join(files, "meta.json"), () => "{}"), /meta\.json/);
    assert.match(await broken("people.json", () => "x"), /people\.json/);
    // whole by its checksum, and still not what the edits add up to
    assert.match(
      await broken(join(files, "snapshot.json"), (text) => {
        const [head, body] = text.split("\n") as [string, string];
        return `${head}\n${frame(body.slice(9).replace("value", "other")).toString()}`;
      }),
      /snapshot/,
    );
    // damaged projects are copied as they are, and the rest is saved all the same
    const bytes = await readFile(join(data, files, LOG_FILE), "utf8");
    await writeFile(join(data, files, LOG_FILE), bytes.replace('"k1"', '"kx"'));
    const { code, output } = await command({ HARNESS_DATA: data }, "--backup", join(folder, "copy"));
    assert.equal(code, 1);
    assert.match(output, /copied as they are/);
    assert.deepEqual((await readdir(join(folder, "copy", files))).sort(), [
      LOG_FILE,
      "meta.json",
      "snapshot.json",
    ]);
    assert.match(output, new RegExp(`${other.id} "Other": 0 edits`));
  } finally {
    await server.kill();
    await dropFolder(folder);
  }
});

/** A server in this process with one project of so many edits, and somebody who has it open. */
async function withEdits(
  count: number,
  run: (all: {
    folder: string;
    data: string;
    files: string;
    window: Window;
    ann: Visitor;
    disk: TestDisk;
    stop(): Promise<void>;
    /** puts this one project back from a copy, into the folder of the server that goes on */
    putBack(copy: string): Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const folder = await makeFolder();
  const data = join(folder, "data");
  const disk = new TestDisk();
  const start = (): ReturnType<typeof startOpen> =>
    startOpen(data, PORT + 3, { disk, limits: { retryDiskMs: 0 } });
  let server = await start();
  try {
    const ann = await new Visitor(PORT + 3).introduce("Ann");
    const window = ann.open((await ann.create("Copied")).id);
    await window.join();
    for (let i = 1; i <= count; i++) await window.answer(window.edit([{ key: `k${i}`, value: i }]));
    const files = join(data, "projects", window.project);
    const putBack = async (copy: string): Promise<void> => {
      await server.stop();
      await rm(files, { recursive: true });
      await cp(join(copy, "projects", window.project), files, { recursive: true });
      server = await start();
    };
    await run({ folder, data, files, window, ann, disk, stop: () => server.stop(), putBack });
  } finally {
    disk.meddle = () => undefined;
    await server.stop();
    await dropFolder(folder);
  }
}

test("a line that is just being written is not copied, and is no damage", () =>
  withEdits(3, async ({ folder, data, files, window }) => {
    const log = join(files, LOG_FILE);
    const whole = await readFile(log);
    const head = { seq: 4, id: "x", by: { id: "p", name: "n" }, at: 1, label: "" };
    const line = frame(`${JSON.stringify(head)}\t[]`);
    // half of it, and all but the line break
    for (const length of [20, line.length - 1]) {
      await writeFile(log, Buffer.concat([whole, line.subarray(0, length)]));
      const running = await check(data);
      assert.equal(running.problems, 0);
      assert.match(running.lines.join("\n"), /3 edits, and one more that is not finished/);
      const copy = join(folder, `copy-${length}`);
      const { lines, problems } = await backup(data, copy);
      assert.equal(problems, 0, lines.join("\n"));
      assert.match(lines[0]!, /copied up to edit 3$/);
      assert.deepEqual(await readFile(join(copy, "projects", window.project, LOG_FILE)), whole);
      assert.match((await check(copy)).lines.join("\n"), /: 3 edits, /);
    }
    await writeFile(log, whole);
  }));

test("a project taken from a copy is loaded anew by a browser that slept through it", async () => {
  await withEdits(3, async ({ folder, data, window, ann, putBack }) => {
    const copy = join(folder, "copy");
    await backup(data, copy);
    await window.answer(window.edit([{ key: "k4", value: "lost" }]));
    await window.hangUp();
    await putBack(copy);
    const other = ann.open(window.project);
    await other.join();
    for (const key of ["k4", "k5"]) await other.answer(other.edit([{ key, value: "new" }]));
    const joined = await window.rejoin();
    assert.equal(joined.edits, undefined);
    assert.ok(joined.state);
    assert.deepEqual(sorted(window.state), sorted(other.state));
  });
});

test("the same copy put back twice, and a copy of it, are different lists each time", () =>
  withEdits(1, async ({ folder, data, files, window, ann, putBack }) => {
    const [copy, second] = [join(folder, "copy"), join(folder, "copy of the copy")];
    await backup(data, copy);
    await backup(copy, second);
    const epochs = new Set([window.epoch]);
    for (const [i, from] of [copy, copy, second].entries()) {
      await window.hangUp();
      await putBack(from);
      const other = ann.open(window.project);
      await other.join();
      await other.answer(other.edit([{ key: "k2", value: `after ${i}` }]));
      const joined = await window.rejoin();
      assert.ok(joined.state, `it went on from its old numbers after ${from}`);
      assert.deepEqual(sorted(window.state), sorted(other.state));
      epochs.add(window.epoch);
      await other.hangUp();
      const meta = await readRecord<Meta>(realDisk, join(files, "meta.json"));
      assert.equal(meta?.copy, undefined);
      assert.ok(window.epoch.startsWith(meta!.epoch), "the epoch is on the disk");
    }
    assert.equal(epochs.size, 4);
  }));

test("a project from a copy stays closed while its new epoch cannot be written", () =>
  withEdits(1, async ({ folder, data, files, window, disk, putBack }) => {
    const copy = join(folder, "copy");
    await backup(data, copy);
    await window.hangUp();
    disk.meddle = (operation, path) => {
      if (operation === "write" && path.includes("meta.json")) throw noSpace();
    };
    await putBack(copy);
    for (let i = 0; i < 2; i++) await assert.rejects(window.rejoin(), /not joined.*unavailable/);
    assert.equal((await readRecord<Meta>(realDisk, join(files, "meta.json")))?.copy, true);
    disk.meddle = () => undefined;
    const old = window.epoch;
    assert.ok((await window.rejoin()).state);
    assert.notEqual(window.epoch, old);
  }));

test("an edit that was refused by the disk and is in a copy all the same is seen by everybody", () =>
  withEdits(1, async ({ folder, data, window, ann, disk, putBack }) => {
    disk.meddle = (operation, path) => {
      if (operation === "sync" && path.endsWith(LOG_FILE)) throw noSpace();
    };
    const id = window.edit([{ key: "k2", value: "not flushed" }]);
    await until("the server to hang up", () => window.closed !== null);
    const copy = join(folder, "copy");
    const { lines } = await backup(data, copy);
    assert.match(lines.join(), /copied up to edit 2/);
    disk.meddle = () => undefined;
    assert.equal((await window.rejoin(id)).pending, "not-applied");
    await window.hangUp();
    await putBack(copy);
    const joined = await window.rejoin(id);
    assert.deepEqual([joined.pending, joined.edits, joined.seq], ["applied", undefined, 2]);
    assert.equal(window.state.get("k2"), "not flushed");
    const other = ann.open(window.project);
    await other.join();
    assert.deepEqual(sorted(window.state), sorted(other.state));
  }));

test("a log that lost saved edits is reported by a backup, and marked as a copy too", () =>
  withEdits(3, async ({ folder, data, files, window, stop }) => {
    await stop();
    const log = join(files, LOG_FILE);
    await truncate(log, (await stat(log)).size - 8);
    const copy = join(folder, "copy");
    const { code, output } = await command({ HARNESS_DATA: data }, "--backup", copy);
    assert.equal(code, 1, output);
    assert.match(output, /DAMAGED, the end of the log is missing\. Its files were copied as they are/);
    const copied = join(copy, "projects", window.project);
    assert.deepEqual(await readFile(join(copied, LOG_FILE)), await readFile(log));
    const [now, before] = await Promise.all(
      [copied, files].map((from) => readRecord<Meta>(realDisk, join(from, "meta.json"))),
    );
    assert.deepEqual(now, { ...before, copy: true });
  }));

test("what could not be copied is damage, also when the rest of the project looks whole", () =>
  withEdits(1, async ({ folder, data, files, stop }) => {
    await stop();
    await chmod(join(files, "snapshot.json"), 0);
    const { code, output } = await command({ HARNESS_DATA: data }, "--backup", join(folder, "copy"));
    assert.equal(code, 1, output);
    assert.match(output, /DAMAGED, EACCES[^]*1 damaged/);
  }));

test("a project whose files cannot be read is reported, and the others are copied", () =>
  withEdits(1, async ({ folder, data, files, window, ann }) => {
    const other = await ann.create("Other");
    for (const [i, path] of [join(files, LOG_FILE), join(files, "meta.json"), files].entries()) {
      await chmod(path, 0);
      try {
        const copy = join(folder, `copy-${i}`);
        const { lines, problems } = await backup(data, copy);
        assert.equal(problems, 1, lines.join("\n"));
        assert.match(
          lines.find((line) => line.startsWith(window.project))!,
          /DAMAGED, EACCES/,
        );
        const read = await check(copy);
        assert.equal(read.problems, 1);
        assert.ok(read.lines.some((line) => line.startsWith(other.id) && line.endsWith("whole")));
      } finally {
        await chmod(path, path === files ? 0o700 : 0o600);
      }
    }
  }));

const MINUTE = 60_000;

test("versions end at pauses of half an hour and at midnight", async () => {
  const folder = await makeFolder();
  try {
    const ann = { id: "p1", name: "Ann" };
    const ben = { id: "p2", name: "Ben" };
    const noon = new Date(2026, 5, 10, 12).getTime();
    const evening = new Date(2026, 5, 10, 23, 50).getTime();
    const edits = [
      { by: ann, at: noon },
      { by: ben, at: noon + 29 * MINUTE },
      { by: ann, at: noon + 58 * MINUTE },
      { by: ann, at: noon + 88 * MINUTE },
      { by: ben, at: evening },
      { by: ben, at: evening + 9 * MINUTE },
      { by: ann, at: evening + 11 * MINUTE },
      // the clock was set back: no pause
      { by: ann, at: evening + 10.5 * MINUTE },
    ];
    const lines = [
      { seq: 0, id: "", by: ann, at: noon - MINUTE, label: "" },
      ...edits.map(({ by, at }, i) => ({ seq: i + 1, id: `e${i}`, by, at, label: "" })),
    ];
    const text = lines.map((head) => frame(`${JSON.stringify(head)}\t[]`));
    await writeFile(join(folder, LOG_FILE), Buffer.concat(text));
    const ledger = await Ledger.open(realDisk, folder);
    const versions = ledger.versions(30 * MINUTE, (person) => person);
    await ledger.close();
    assert.deepEqual(
      versions.map(({ seq, edits: count, by }) => [seq, count, by.map(({ name }) => name).join()]),
      [
        [8, 2, "Ann"],
        [6, 2, "Ben"],
        [4, 1, "Ann"],
        [3, 3, "Ann,Ben"],
        [0, 0, "Ann"],
      ],
    );
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("lines longer than what is read at once come out whole", async () => {
  const folder = await makeFolder();
  try {
    const path = join(folder, "lines");
    const lines = [3, 1_048_576, 0, 2_500_000, 1_048_575, 7].map((length, i) => String(i).repeat(length));
    await writeFile(path, `${lines.join("\n")}`);
    const file = await realDisk.open(path, "r");
    const found: string[] = [];
    let place = 0;
    for await (const { start, end, line, finished } of readLines(file, 0)) {
      assert.equal(start, place);
      place = end;
      assert.equal(finished, found.length < lines.length - 1);
      found.push(line.toString());
    }
    await file.close();
    assert.ok(found.every((line, i) => line === lines[i]));
    assert.equal(found.length, lines.length);
  } finally {
    await rm(folder, { recursive: true });
  }
});
