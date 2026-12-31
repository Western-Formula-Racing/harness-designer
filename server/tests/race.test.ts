import assert from "node:assert/strict";
import { after, before } from "node:test";
import type { RunningServer } from "../server.ts";
import { seeded } from "./disks.ts";
import { Racer } from "./racer.ts";
import {
  Visitor,
  dropFolder,
  makeFolder,
  sorted,
  startOpen,
  test,
  testPort,
  until,
  wholeList,
} from "./tools.ts";

const PORT = testPort(5);
let folder: string;
let server: RunningServer;

before(async () => {
  folder = await makeFolder();
  // few edits between two snapshots, so that they happen in the middle of it
  server = await startOpen(folder, PORT, { limits: { snapshotEdits: 40 } });
});

after(async () => {
  await server.stop();
  await dropFolder(folder);
});

for (const count of [2, 3, 5]) {
  test(`${count} people edit as fast as they can, lose their line now and then, and have the same list`, async () => {
    const random = seeded(count);
    const first = await new Visitor(PORT).introduce("Person 0");
    const project = await first.create(`Race of ${count}`);
    const racers: Racer[] = [];
    for (let i = 0; i < count; i++) {
      const visitor = i === 0 ? first : await new Visitor(PORT).introduce(`Person ${i}`);
      racers.push(new Racer(visitor.open(project.id), random));
    }
    await Promise.all(racers.map((racer) => racer.run(60, { cuts: 0.05 })));
    const total = 60 * count;
    // somebody who comes last gets the drawing, and the edits when asking from the start
    const last = (await new Visitor(PORT).introduce("Last")).open(project.id);
    const joined = await last.join();
    assert.equal(joined.seq, total);
    const all = await wholeList(first, project.id);
    assert.deepEqual(sorted(all.state), sorted(joined.state!));
    const ids = new Set(all.edits.map(({ id }) => id));
    assert.equal(ids.size, total);
    for (const { window, saved, refused } of racers) {
      await until("everybody to have everything", () => window.seq === total);
      assert.deepEqual(sorted(window.state), sorted(joined.state!));
      for (const edit of window.edits) assert.deepEqual(edit, all.edits[edit.seq - 1]);
      for (const id of saved) assert.ok(ids.has(id));
      for (const id of refused) assert.ok(!ids.has(id));
      await window.hangUp();
    }
    await last.hangUp();
  });
}
