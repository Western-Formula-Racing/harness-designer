/**
 * The long runs, started by hand:
 *
 *   node tests/collab/bench/long.ts --driver tests/collab/real.ts#driver --runs 4000 --jobs 4
 *
 * --driver  a file and the name of the driver in it; left out, a stand-in
 * --runs    how many random scripts, 1000 when left out
 * --pairs   every operation against every other one instead, in both orders and in every way they can meet
 * --seed    1 when left out; the same seed plays the same scripts
 * --from    the number of the script to start at
 * --jobs    how many processes, 4 at most
 * --part    2/4 plays the second quarter, for splitting a run by hand
 * --play    one script as a report gives it after "Again:", in quotes, to see it once more
 * --minutes when to stop, 2 when left out: it then says where to go on
 *
 * It ends with 1 when anything was wrong. Needs a Node that runs TypeScript (22.18 or
 * newer); the rest of the bench is loaded through Vite, which knows the paths.
 */
import { fork } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runnerImport } from "vite";
import type { Driver } from "./driver";
import type { Script } from "./run";

type Bench = typeof import("./suite") &
  typeof import("./run") &
  typeof import("./scripts") & { driver: Driver | undefined };

interface Sum {
  played: number;
  made: number;
  accepted: number;
  refused: number;
  wrong: number;
  /** the first script that was not played for want of time */
  next: number | null;
}

const { values: args } = parseArgs({
  options: {
    driver: { type: "string", default: "tests/collab/bench/standins.ts#careful" },
    runs: { type: "string", default: "1000" },
    pairs: { type: "boolean", default: false },
    seed: { type: "string", default: "1" },
    from: { type: "string", default: "0" },
    jobs: { type: "string", default: "1" },
    part: { type: "string", default: "1/1" },
    play: { type: "string" },
    minutes: { type: "string", default: "2" },
  },
});

const say = (text: string): void => void process.stdout.write(`${text}\n`);
const root = fileURLToPath(new URL("../../..", import.meta.url));

/** Loads the bench and the driver together, so that both use one copy of the app. */
async function load(): Promise<Bench> {
  const [file, name = "driver"] = args.driver.split("#") as [string, string?];
  const entry = "virtual:bench";
  const from = (path: string): string => JSON.stringify(resolve(root, path));
  const code = [
    ...["suite", "run", "scripts"].map((part) => `export * from ${from(`tests/collab/bench/${part}.ts`)};`),
    `export { ${name} as driver } from ${from(file)};`,
  ].join("\n");
  const { module } = await runnerImport<Bench>(entry, {
    root,
    configFile: false,
    logLevel: "error",
    resolve: { alias: { "@": resolve(root, "src") } },
    plugins: [
      {
        name: "bench-entry",
        resolveId: (id) => (id === entry ? `\0${entry}` : undefined),
        load: (id) => (id === `\0${entry}` ? code : undefined),
      },
    ],
  });
  return module;
}

/** Plays every `of`th script. */
async function work(part: number, of: number): Promise<Sum> {
  const bench = await load();
  const { driver } = bench;
  if (!driver) throw new Error(`there is no driver at ${args.driver}`);
  if (args.play) {
    const script = JSON.parse(args.play) as Script;
    const outcome = await bench.play(driver, script);
    say(bench.told(script, outcome));
    const { made, accepted, refused, wrong } = outcome;
    return { played: 1, made, accepted, refused, wrong: wrong.length ? 1 : 0, next: null };
  }
  const [seed, from] = [Number(args.seed), Number(args.from)];
  const end = args.pairs ? bench.PAIRS : from + Number(args.runs);
  const stop = Date.now() + Number(args.minutes) * 60_000;
  const sum: Sum = { played: 0, made: 0, accepted: 0, refused: 0, wrong: 0, next: null };
  for (let i = from + ((part - (from % of) + of) % of); i < end; i += of) {
    if (Date.now() > stop) {
      sum.next = i - part;
      break;
    }
    const script = args.pairs ? bench.pair(i, seed) : bench.wander(i, seed);
    const outcome = await bench.play(driver, script);
    sum.played++;
    sum.made += outcome.made;
    sum.accepted += outcome.accepted;
    sum.refused += outcome.refused;
    if (!outcome.wrong.length) continue;
    sum.wrong++;
    // the first few are worth the time it takes to shorten them
    const least = sum.wrong <= 3 ? await bench.shrink(driver, script) : { script, outcome };
    if (sum.wrong <= 20) say(`\n== script ${i} of seed ${seed}\n${bench.told(least.script, least.outcome)}`);
  }
  return sum;
}

function report(sums: readonly Sum[]): void {
  const add = (field: "played" | "made" | "accepted" | "refused" | "wrong"): number =>
    sums.reduce((n, sum) => n + sum[field], 0);
  say(
    `\n${add("played")} scripts, ${add("made")} edits: ${add("accepted")} went in, ${add("refused")} were turned down. ${add("wrong")} scripts went wrong.`,
  );
  const next = sums.flatMap((sum) => sum.next ?? []);
  if (next.length) say(`Out of time. Go on with --from ${Math.max(0, Math.min(...next))}`);
  process.exitCode = add("wrong") ? 1 : 0;
}

const jobs = Math.min(4, Math.max(1, args.play ? 1 : Number(args.jobs)));
if (jobs > 1) {
  const self = fileURLToPath(import.meta.url);
  const given = process.argv.slice(2);
  const sums = await Promise.all(
    Array.from(
      { length: jobs },
      (_, i) =>
        new Promise<Sum>((done, fail) => {
          const child = fork(self, [...given, "--jobs", "1", "--part", `${i + 1}/${jobs}`]);
          child.on("message", (sum) => {
            done(sum as Sum);
            child.disconnect();
          });
          child.on("exit", (code) => fail(new Error(`part ${i + 1} ended early (${code})`)));
        }),
    ),
  );
  report(sums);
} else {
  const [part = 1, of = 1] = args.part.split("/").map(Number);
  const sum = await work(part - 1, of);
  // whoever asked hangs up when the answer is there
  if (process.send) process.send(sum);
  else report([sum]);
}
