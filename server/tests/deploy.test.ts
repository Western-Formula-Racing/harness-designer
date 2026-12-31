import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { SERVER_LIMITS } from "../limits.ts";
import { Store } from "../store.ts";
import { dropFolder, makeFolder, until } from "./tools.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The scripts are for Linux. The rest of them runs wherever there is a bash. */
const has = (command: string): boolean => spawnSync("bash", ["-c", command]).status === 0;
const NO_BASH = process.platform !== "win32" && has("true") ? false : "there is no bash";
const NO_GNU =
  NO_BASH || has("flock --version && find --version | grep GNU && stat --version && readlink -f /")
    ? NO_BASH
    : "the GNU tools are missing";

interface Bench {
  /** what is in the folder with the copies */
  copies(): Promise<string[]>;
  /** where a copy is */
  copy(name: string): string;
  /** a copy from another day */
  older(name: string, damaged?: boolean): Promise<void>;
  /** changes one letter of what is saved, or changes it back */
  damage(): Promise<void>;
  repair(): Promise<void>;
  /** makes the clock stand still at this moment, as the scripts write it */
  setClock(now: string): Promise<void>;
  run(...command: string[]): Promise<{ code: number | null; output: string }>;
}

/** An installation with one project, whose server does not run. */
async function bench(run: (bench: Bench) => Promise<void>): Promise<void> {
  const home = await makeFolder();
  const [tools, backups] = [join(home, "tools"), join(home, "backups")];
  try {
    for (const folder of [tools, backups]) await mkdir(folder);
    await symlink(ROOT, join(home, "current"));
    const store = await Store.open(join(home, "data"), SERVER_LIMITS);
    const by = { id: "p1", name: "Ann" };
    const { meta } = await store.create("Copied", [{ key: '"k"', value: '"whole"' }], by);
    await store.stop();
    const log = join(home, "data", "projects", meta.id, "log.ndjson");
    const change = async (from: string, to: string): Promise<void> =>
      writeFile(log, (await readFile(log, "utf8")).replace(from, to));
    await run({
      copies: async () => (await readdir(backups)).sort(),
      copy: (name) => join(backups, name),
      older: async (name, damaged = false) => {
        await mkdir(join(backups, name));
        if (damaged) await writeFile(join(backups, name, "damaged"), "");
      },
      damage: () => change("whole", "whale"),
      repair: () => change("whale", "whole"),
      setClock: async (now) => {
        await writeFile(join(tools, "date"), `#!/bin/sh\necho ${now}\n`);
        await chmod(join(tools, "date"), 0o755);
      },
      run: async (...command) => {
        const path = [tools, dirname(process.execPath), process.env.PATH].join(delimiter);
        const child = spawn("bash", command, { env: { PATH: path, HOME: home, HARNESS_HOME: home } });
        let output = "";
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (data: Buffer) => (output += String(data)));
        let code: number | null | undefined;
        child.on("close", (it) => (code = it));
        await until("the script", () => code !== undefined, 60_000);
        return { code: code!, output };
      },
    });
  } finally {
    await dropFolder(home);
  }
}

const COPY = `. "${ROOT}deploy/common.sh"; copy_projects && echo "took $copied, damaged: $damaged"`;
const NOW = "2026-12-31T100000Z";

void nodeTest(
  "a copy with a damaged project in it is marked, and a whole one is not",
  { skip: NO_BASH },
  () =>
    bench(async ({ copies, copy, damage, setClock, run }) => {
      await setClock(NOW);
      const whole = await run("-c", COPY);
      assert.match(whole.output, new RegExp(`took .*${NOW}, damaged: $`, "m"));
      assert.deepEqual((await readdir(copy(NOW))).sort(), ["projects", "server.json"]);
      await damage();
      const later = NOW.replace("T10", "T11");
      await setClock(later);
      const damaged = await run("-c", COPY);
      assert.match(damaged.output, new RegExp(`took .*${later}, damaged: yes$`, "m"));
      assert.ok((await readdir(copy(later))).includes("damaged"));
      assert.deepEqual(await copies(), [NOW, later]);
    }),
);

void nodeTest("a copy from the same second is never taken for the new one", { skip: NO_BASH }, () =>
  bench(async ({ copies, copy, older, setClock, run }) => {
    await older(NOW);
    await writeFile(join(copy(NOW), "older"), "");
    await setClock(NOW);
    const { code, output } = await run("-c", COPY);
    assert.equal(code, 1, output);
    assert.doesNotMatch(output, /took/);
    assert.deepEqual(await copies(), [NOW]);
    assert.deepEqual(await readdir(copy(NOW)), ["older"]);
  }),
);

void nodeTest("of every day the newest copy is kept, and the newest whole one", { skip: NO_GNU }, () =>
  bench(async ({ copies, older, damage, repair, setClock, run }) => {
    const day = (n: number, time: string): string =>
      `${new Date(Date.UTC(2026, 11, 31 - n)).toISOString().slice(0, 10)}T${time}0000Z`;
    const kept = [
      // all of the last two days
      ...["09", "08"].map((time) => day(1, time)),
      day(2, "09"),
      day(3, "09"),
      day(3, "07"),
      day(4, "09"),
      ...Array.from({ length: 55 }, (_, i) => day(i + 5, "09")),
    ];
    const damaged = new Set([day(1, "08"), day(3, "09"), day(3, "08"), day(4, "09"), day(4, "08")]);
    const gone = [day(2, "08"), day(3, "08"), day(3, "06"), day(4, "08")];
    // more than 60 days ago
    const old = [day(60, "09"), day(61, "09"), day(61, "08")];
    damaged.add(day(61, "09"));
    for (const name of [...kept, ...gone, ...old]) await older(name, damaged.has(name));

    // while a project is damaged the old ones stay as well
    await damage();
    await setClock(day(0, "10"));
    const first = await run(join(ROOT, "deploy", "backup.sh"));
    assert.equal(first.code, 1, first.output);
    assert.match(first.output, /a project is damaged/);
    assert.deepEqual(await copies(), [day(0, "10"), ...kept, ...old].sort());

    await repair();
    await setClock(day(0, "11"));
    const second = await run(join(ROOT, "deploy", "backup.sh"));
    assert.equal(second.code, 0, second.output);
    assert.deepEqual(await copies(), [day(0, "10"), day(0, "11"), ...kept].sort());
  }),
);
