import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectSummary } from "../../src/collab/types.ts";
import { check } from "../backup.ts";
import { SERVER_LIMITS } from "../limits.ts";
import type { RunningServer } from "../server.ts";
import { Store } from "../store.ts";
import { TestDisk, seeded } from "./disks.ts";
import { Visitor, dropFolder, makeFolder, sleep, startOpen, test, testPort } from "./tools.ts";

test("the power goes right after an answer: a new project, a name and a deletion are still there", async () => {
  const seed = Date.now();
  const random = seeded(seed);
  const folder = await makeFolder();
  const images = await makeFolder();
  const disk = new TestDisk();
  let server: RunningServer | undefined;
  const told = new Map<string, ProjectSummary>();
  let count = 0;
  /** Starts on what the disk still has, and looks for all that somebody was told. */
  const look = async (what: string): Promise<void> => {
    const all = [...told.values()];
    // everything is lost that can be, and then any part of it
    for (const luck of [() => 0, random, random]) {
      const image = join(images, String(count++));
      disk.imageAfterPowerCut(folder, image, luck);
      assert.equal((await check(image)).problems, 0, what);
      const store = await Store.open(image, SERVER_LIMITS);
      try {
        for (const { id, name, deletedAt, updatedBy } of all) {
          const project = store.projects.get(id);
          assert.ok(project, `${what}: ${name} is gone`);
          const now = project.summary();
          assert.deepEqual([now.name, now.deletedAt, now.damaged], [name, deletedAt, undefined], what);
          assert.equal(now.updatedBy?.name, updatedBy?.name, what);
          assert.equal((await project.stateAt())?.text, `[["meta/title","${id === all[0]!.id}"]]`, what);
        }
      } finally {
        await store.stop();
      }
      await rm(image, { recursive: true });
    }
  };
  try {
    server = await startOpen(folder, testPort(14), { disk });
    const ann = await new Visitor(testPort(14)).introduce("Ann");
    const note = (project: ProjectSummary): unknown => told.set(project.id, project);
    const first = await ann.create("First", [["meta/title", "true"]]);
    note(first);
    await look("a new project");
    const second = await ann.create("Second", [["meta/title", "false"]]);
    note(second);
    await look("another one");
    const path = `/api/v1/projects/${first.id}`;
    note((await ann.ask<ProjectSummary>("PATCH", path, { name: "Renamed" })).body);
    await look("a new name");
    note((await ann.ask<ProjectSummary>("DELETE", path)).body);
    await look("a deletion");
    // what a person is called shows in every project
    await ann.ask("PUT", "/api/v1/me", { name: "Anna" });
    for (const [id, project] of told)
      told.set(id, { ...project, updatedBy: { ...project.updatedBy!, name: "Anna" } });
    await look("the name of a person");
    // and while one is being made it is there as a whole or not at all
    for (let i = 0; i < 5; i++) {
      const making = ann.create(`Many ${i}`, [["meta/title", "false"]]);
      await sleep(random() * 4);
      await look("while making one");
      note(await making);
    }
  } catch (error) {
    throw new Error(`seed ${seed}`, { cause: error });
  } finally {
    await server?.stop();
    await dropFolder(folder);
    await dropFolder(images);
  }
});
