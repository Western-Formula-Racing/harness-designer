import assert from "node:assert/strict";
import { join } from "node:path";
import { StorageError } from "../disk.ts";
import { People } from "../people.ts";
import { TestDisk, noSpace } from "./disks.ts";
import { dropFolder, makeFolder, test, until } from "./tools.ts";

const ANN = "email:ann@example.org";
const COOKIE = "0123456789abcdef0123456789abcdef";

interface Bench {
  people: People;
  disk: TestDisk;
  /** the list as the next start of the server finds it */
  again(): Promise<People>;
  /** The next save waits, and fails when it is let go. The ones after it work. */
  failNext(): { begun: () => boolean; letGo: () => void };
}

async function bench(run: (bench: Bench) => Promise<void>): Promise<void> {
  const folder = await makeFolder();
  const disk = new TestDisk();
  try {
    await run({
      disk,
      people: await People.open(disk, folder, 10),
      again: () => People.open(disk, folder, 10),
      failNext: () => {
        const gate = Promise.withResolvers<void>();
        let begun = false;
        disk.meddle = (operation, path) => {
          if (begun || operation !== "sync" || path !== join(folder, "people.json.new")) return;
          begun = true;
          return gate.promise;
        };
        return { begun: () => begun, letGo: () => gate.reject(noSpace()) };
      },
    });
  } finally {
    await dropFolder(folder);
  }
}

test("nobody gets an id that is not on the disk, however many ask at once", () =>
  bench(async ({ people, again, failNext }) => {
    const { begun, letGo } = failNext();
    const first = people.meet(ANN);
    await until("the save", begun);
    const second = people.meet(ANN);
    letGo();
    await assert.rejects(first, StorageError);
    await assert.rejects(second, StorageError);
    const [one, other] = await Promise.all([people.meet(ANN), people.meet(ANN)]);
    assert.equal(one, other);
    assert.equal((await (await again()).meet(ANN)).person.id, one.person.id);
  }));

test("a name the disk refused does not come back over the one given after it", () =>
  bench(async ({ people, again, failNext }) => {
    const known = await people.meet(ANN);
    await people.rename(known, "Ann");
    const { begun, letGo } = failNext();
    const first = people.rename(known, "Anna");
    await until("the save", begun);
    const second = people.rename(known, "Annie");
    letGo();
    await assert.rejects(first, StorageError);
    assert.equal((await second).person.name, "Annie");
    assert.equal(people.now(known.person).name, "Annie");
    assert.equal((await (await again()).meet(ANN)).person.name, "Annie");
  }));

test("a name the disk refused is not written with what somebody else saves next", () =>
  bench(async ({ people, again, failNext }) => {
    const known = await people.meet(ANN);
    await people.rename(known, "Ann");
    const { begun, letGo } = failNext();
    const renamed = people.rename(known, "Anna");
    await until("the save", begun);
    const ben = people.meet("email:ben@example.org");
    letGo();
    await assert.rejects(renamed, StorageError);
    await ben;
    assert.equal((await (await again()).meet(ANN)).person.name, "Ann");
  }));

test("a new guest who gives a name in two windows at once is called by the last one", () =>
  bench(async ({ people, again, failNext }) => {
    const both = [people.guest(COOKIE), people.guest(COOKIE)] as const;
    const names = await Promise.all([people.rename(both[0], "Ann"), people.rename(both[1], "Anna")]);
    assert.equal(names[0], names[1]);
    for (const list of [people, await again()]) assert.equal(list.guest(COOKIE).person.name, "Anna");

    // the first name of another one fails, and the second must be kept all the same
    const other = COOKIE.replace("0", "f");
    const windows = [people.guest(other), people.guest(other)] as const;
    const { begun, letGo } = failNext();
    const first = people.rename(windows[0], "Ben");
    await until("the save", begun);
    const second = people.rename(windows[1], "Benny");
    letGo();
    await assert.rejects(first, StorageError);
    assert.equal((await second).person.id, windows[0].person.id);
    assert.equal((await again()).guest(other).person.name, "Benny");
  }));
