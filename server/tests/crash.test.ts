import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Edit } from "../../src/collab/types.ts";
import { check } from "../backup.ts";
import type { RunningServer } from "../server.ts";
import { TestDisk, seeded } from "./disks.ts";
import { Racer } from "./racer.ts";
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
  wholeList,
} from "./tools.ts";

/** Notes every edit anybody heard of. Two people must never hear of a different edit under one number. */
function noteEdits(heard: Map<number, Edit>, racers: readonly Racer[]): void {
  for (const { window } of racers) {
    for (const edit of window.edits) {
      const before = heard.get(edit.seq);
      if (before) assert.deepEqual(edit, before);
      else heard.set(edit.seq, edit);
    }
  }
}

function checkList(list: readonly Edit[], heard: ReadonlyMap<number, Edit>, racers: readonly Racer[]): void {
  for (const [seq, edit] of heard) assert.deepEqual(list[seq - 1], edit);
  const ids = new Set(list.map(({ id }) => id));
  assert.equal(ids.size, list.length, "an edit is in the list twice");
  for (const { saved, refused } of racers) {
    for (const id of saved) assert.ok(ids.has(id), "an edit that was shown as saved is gone");
    for (const id of refused) assert.ok(!ids.has(id), "an edit that was refused is in the list");
  }
}

test("killed 50 times while three people edit, nothing that was shown is lost", async () => {
  // two servers side by side, each with a folder of its own
  const inFlight = await Promise.all([killAndLook(testPort(10)), killAndLook(testPort(11))]);
  assert.ok(inFlight[0] + inFlight[1] >= 40, `only ${inFlight.join(" and ")} with an edit on its way`);
});

/** Kills a server 25 times and gives back how often an edit was on its way at that moment. */
async function killAndLook(port: number): Promise<number> {
  const seed = Date.now() + port;
  const random = seeded(seed);
  const folder = await makeFolder();
  let server = await ServerProcess.open(folder, port);
  try {
    const people = await Promise.all(["Ann", "Ben", "Cid"].map((name) => new Visitor(port).introduce(name)));
    const project = await people[0]!.create("Crash");
    const racers = people.map((person) => new Racer(person.open(project.id), random));
    const heard = new Map<number, Edit>();
    const running = Promise.all(racers.map((racer) => racer.run(Infinity)));
    running.catch(() => undefined);
    let inFlight = 0;
    for (let i = 0; i < 25; i++) {
      await Promise.race([running, sleep(30 + random() * 120)]);
      if (racers.some((racer) => racer.inFlight)) inFlight++;
      await server.kill();
      assert.doesNotMatch(server.output, /unexpected|damaged/i);
      noteEdits(heard, racers);
      server = await ServerProcess.open(folder, port);
    }
    await Promise.race([running, sleep(200)]);
    for (const racer of racers) racer.stopped = true;
    await running;
    noteEdits(heard, racers);
    const all = await wholeList(people[0]!, project.id);
    assert.ok(all.edits.length > 100, `only ${all.edits.length} edits`);
    checkList(all.edits, heard, racers);
    const last = await people[1]!.open(project.id).join();
    assert.deepEqual(sorted(last.state!), sorted(all.state));
    assert.equal((await check(folder)).problems, 0);
    await server.kill("SIGTERM");
    assert.equal(server.exit?.code, 0);
    return inFlight;
  } catch (error) {
    throw new Error(`seed ${seed}`, { cause: error });
  } finally {
    await server.kill();
    await dropFolder(folder);
  }
}

test("the power goes at 30 random moments: what was not flushed is gone, and nothing that was shown is lost", async () => {
  const seed = Date.now();
  const random = seeded(seed);
  const folder = await makeFolder();
  const images = await makeFolder();
  const disk = new TestDisk();
  let server: RunningServer | undefined;
  let after: RunningServer | undefined;
  try {
    server = await startOpen(folder, testPort(12), { disk, limits: { snapshotEdits: 15 } });
    const people = await Promise.all(
      ["Ann", "Ben", "Cid"].map((name) => new Visitor(testPort(12)).introduce(name)),
    );
    const project = await people[0]!.create("Power");
    const racers = people.map((person) => new Racer(person.open(project.id), random));
    const running = Promise.all(racers.map((racer) => racer.run(Infinity)));
    running.catch(() => undefined);
    let torn = 0;
    for (let i = 0; i < 30; i++) {
      await Promise.race([running, sleep(10 + random() * 40)]);
      const heard = new Map<number, Edit>();
      noteEdits(heard, racers);
      const image = join(images, String(i));
      disk.imageAfterPowerCut(folder, image, random);
      if ((await check(image)).lines.some((line) => line.includes("not finished"))) torn++;

      after = await startOpen(image, testPort(13));
      // the cookie of the first server is good at the second: it has the same people
      const visitor = new Visitor(testPort(13), people[0]!.headers);
      const all = await wholeList(visitor, project.id);
      checkList(all.edits, heard, []);
      // and it goes on from there
      const window = visitor.open(project.id);
      await window.join();
      assert.equal((await window.answer(window.edit([{ key: "after", value: i }]))).type, "edit");
      await window.hangUp();
      await after.stop();
      after = undefined;
      assert.equal((await check(image)).problems, 0);
      await rm(image, { recursive: true });
    }
    for (const racer of racers) racer.stopped = true;
    await running;
    process.stdout.write(`# ${torn} of 30 images had an unfinished line\n`);
  } catch (error) {
    throw new Error(`seed ${seed}`, { cause: error });
  } finally {
    await after?.stop();
    await server?.stop();
    await dropFolder(folder);
    await dropFolder(images);
  }
});
