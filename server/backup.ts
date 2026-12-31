import { cp, mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  DamagedError,
  flushFolder,
  isMissing,
  readRecord,
  realDisk,
  writeAll,
  writeAndFlush,
  writeRecord,
} from "./disk.ts";
import { LOG_FILE, State, readLine, readLines, readSnapshot } from "./ledger.ts";
import { PEOPLE_FILE } from "./people.ts";
import { META_FILE, type Meta } from "./project.ts";
import { PROJECTS_FOLDER, PROJECT_ID, SERVER_FILE, StartError, type ServerFile } from "./store.ts";
import { readOwnChanges } from "./text.ts";

export interface Report {
  /** one line for each project */
  lines: string[];
  problems: number;
}

/**
 * Copies a data folder, also while its server runs. A log only ever grows, so
 * whatever is there up to the last whole line is a drawing somebody really had.
 */
export async function backup(data: string, target: string): Promise<Report> {
  const server = await readRecord<ServerFile>(realDisk, join(data, SERVER_FILE));
  if (!server) throw new StartError(`${data} is not the data folder of a server.`);
  const goal = resolve(target);
  const there = await readdir(goal).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  if (there.length > 0) throw new StartError(`${goal} has something in it already. Name a new folder.`);

  // Under another name until all of it is there: half a copy must not pass for a whole one.
  const part = join(dirname(goal), `.${basename(goal)}.unfinished`);
  await rm(part, { recursive: true, force: true });
  await mkdir(join(part, PROJECTS_FOLDER), { recursive: true, mode: 0o700 });
  const report: Report = { lines: [], problems: 0 };
  for (const id of await projectIds(data)) {
    const from = join(data, PROJECTS_FOLDER, id);
    const to = join(part, PROJECTS_FOLDER, id);
    await mkdir(to, { mode: 0o700 });
    let meta: Meta | null = null;
    const markAsCopy = (it: Meta): Promise<void> =>
      writeRecord(realDisk, join(to, META_FILE), { ...it, copy: true } satisfies Meta);
    try {
      meta = await readRecord<Meta>(realDisk, join(from, META_FILE));
      if (!meta) throw new DamagedError("meta.json is missing");
      // before the log: a running server writes them in the other order
      const snapshot = await readSnapshot(realDisk, from);
      const seq = await copyLog(join(from, LOG_FILE), join(to, LOG_FILE));
      if (snapshot && snapshot.head.seq > seq) throw new DamagedError("the end of the log is missing");
      await markAsCopy(meta);
      report.lines.push(`${id} "${meta.name}": copied up to edit ${seq}`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!(error instanceof DamagedError) && !["EIO", "EACCES"].includes(code)) throw error;
      // as it is: somebody may still want to look at it
      await cp(from, to, { recursive: true, force: true }).catch(() => undefined);
      if (meta) await markAsCopy(meta);
      report.lines.push(`${id}: DAMAGED, ${(error as Error).message}. Its files were copied as they are.`);
      report.problems++;
    }
  }
  // after the projects, so that whoever made the last edit is in it
  const people = await readFile(join(data, PEOPLE_FILE)).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (people) await writeAndFlush(realDisk, join(part, PEOPLE_FILE), people);
  await writeRecord(realDisk, join(part, SERVER_FILE), {
    ...server,
    running: null,
    copy: true,
  } satisfies ServerFile);
  await flushFolder(realDisk, join(part, PROJECTS_FOLDER));
  await rename(part, goal);
  await flushFolder(realDisk, dirname(goal));
  return report;
}

async function projectIds(data: string): Promise<string[]> {
  return (await readdir(join(data, PROJECTS_FOLDER))).filter((id) => PROJECT_ID.test(id)).sort();
}

/** Copies the whole lines and gives back the number of the last edit. */
async function copyLog(from: string, to: string): Promise<number> {
  const source = await openLog(from);
  try {
    const copy = await open(to, "wx", 0o600);
    try {
      let seq = -1;
      let waiting: Buffer[] = [];
      let written = 0;
      let bytes = 0;
      const flush = async (): Promise<void> => {
        await writeAll(copy, Buffer.concat(waiting), written);
        written += bytes;
        waiting = [];
        bytes = 0;
      };
      for await (const { line, finished } of readLines(source, 0)) {
        // the server is writing it at this moment
        if (!finished) break;
        if (!readLine(line, seq + 1)) throw new DamagedError(`edit ${seq + 1} is damaged`);
        waiting.push(line, Buffer.from("\n"));
        bytes += line.length + 1;
        seq++;
        if (bytes > 1024 * 1024) await flush();
      }
      if (seq < 0) throw new DamagedError("the log is empty");
      await flush();
      await copy.sync();
      return seq;
    } finally {
      await copy.close();
    }
  } finally {
    await source.close();
  }
}

function openLog(path: string): ReturnType<typeof open> {
  return open(path, "r").catch((error: unknown) => {
    throw isMissing(error) ? new DamagedError("the log is missing") : error;
  });
}

/** Reads everything there is in a data folder or a backup and works every project out from its first edit. Changes nothing. */
export async function check(data: string): Promise<Report> {
  const report: Report = { lines: [], problems: 0 };
  for (const file of [SERVER_FILE, PEOPLE_FILE]) {
    try {
      const found = await readRecord(realDisk, join(data, file));
      if (!found && file === SERVER_FILE) throw new DamagedError("it is missing");
    } catch (error) {
      report.lines.push(`${file}: DAMAGED, ${String(error)}`);
      report.problems++;
    }
  }
  const ids = await projectIds(data).catch((error: unknown) => {
    throw isMissing(error) ? new StartError(`${data} is not the data folder of a server.`) : error;
  });
  for (const id of ids) {
    try {
      report.lines.push(`${id} ${await checkProject(join(data, PROJECTS_FOLDER, id))}`);
    } catch (error) {
      report.lines.push(`${id}: DAMAGED, ${error instanceof Error ? error.message : String(error)}`);
      report.problems++;
    }
  }
  return report;
}

async function checkProject(folder: string): Promise<string> {
  const meta = await readRecord<Meta>(realDisk, join(folder, META_FILE));
  if (!meta) throw new DamagedError("meta.json is missing");
  // before the log: a running server writes them in the other order
  const snapshot = await readSnapshot(realDisk, folder);
  const file = await openLog(join(folder, LOG_FILE));
  const state = new State();
  let seq = -1;
  let note = "";
  try {
    for await (const { line, end, finished } of readLines(file, 0)) {
      if (!finished) {
        note = ", and one more that is not finished";
        break;
      }
      const read = readLine(line, seq + 1);
      if (!read) throw new DamagedError(`edit ${seq + 1} is damaged`);
      state.apply(readOwnChanges(read.changes()));
      seq++;
      if (snapshot?.head.seq === seq && snapshot.head.end === end && !sameState(snapshot.state, state)) {
        throw new DamagedError(`the snapshot at edit ${seq} is not what the log gives`);
      }
    }
  } finally {
    await file.close();
  }
  if (seq < 0) throw new DamagedError("the log is empty");
  if (snapshot && snapshot.head.seq > seq) throw new DamagedError("the end of the log is missing");
  return `"${meta.name}"${meta.deletedAt === undefined ? "" : " (deleted)"}: ${seq} edits${note}, ${state.pieces.size} pieces, whole`;
}

function sameState(a: State, b: State): boolean {
  if (a.pieces.size !== b.pieces.size) return false;
  for (const [key, value] of a.pieces) if (b.pieces.get(key) !== value) return false;
  return true;
}
