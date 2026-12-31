/** Sets of scripts to put a driver through, and what came of them. */
import { DRAWINGS, type DrawingName } from "./drawings";
import type { Driver } from "./driver";
import { OPS } from "./ops";
import { Rand } from "./random";
import { play, type Outcome, type Script } from "./run";
import { homeOf, meet, MEETINGS, random, shrink, told, type Meeting } from "./scripts";
import { careful } from "./standins";

/** How many scripts there are when every operation meets every other one, in both orders and in every way. */
export const PAIRS = OPS.length * OPS.length * MEETINGS.length;

/** Script number `i` of all the pairs. */
export function pair(i: number, seed: number): Script {
  const how = MEETINGS[i % MEETINGS.length]!;
  const at = Math.floor(i / MEETINGS.length);
  const [a, b] = [OPS[Math.floor(at / OPS.length) % OPS.length]!.name, OPS[at % OPS.length]!.name];
  return meet(homeOf(a, b), a, b, how, mix(seed, i));
}

/** The large drawings take much longer, so their turn comes less often. */
const SMALL = DRAWINGS.filter((name) => !["medium", "large", "sample", "sample, no marks"].includes(name));

/** Random script number `i`. */
export function wander(i: number, seed: number): Script {
  const own = mix(seed, i);
  const name: DrawingName =
    i % 100 === 99
      ? "large"
      : i % 10 === 9
        ? "medium"
        : i % 10 === 4
          ? i % 20 === 4
            ? "sample"
            : "sample, no marks"
          : SMALL[i % SMALL.length]!;
  return random(name, own, name === "large" ? 16 : 30);
}

/** One seed for each script, so that any of them can be played again by itself. */
const mix = (seed: number, i: number): number => new Rand(Math.imul(seed + 1, 1_000_003) + i).seed();

/** Pairs from all over that meet in one way. */
export function* meeting(how: Meeting, seed = 1, count = 1000): Generator<Script> {
  const r = new Rand(seed);
  for (let i = 0; i < count; i++) {
    yield pair(r.below(PAIRS / MEETINGS.length) * MEETINGS.length + MEETINGS.indexOf(how), seed);
  }
}

/** A few hundred scripts, the same ones for everybody: pairs from all over, and random ones. */
export function* quickly(seed = 1, count = 300): Generator<Script> {
  const r = new Rand(seed);
  for (let i = 0; i < count; i++) {
    if (i % 5 !== 4) yield pair(r.below(PAIRS), seed);
    else
      yield random(
        (["everything", "bus", "untidy, with nets", "old", "everything, no marks"] as const)[r.below(5)]!,
        r.seed(),
        24,
      );
  }
}

/** Plays scripts until `most` of them went wrong, and gives those as somebody would tell them, shortened. */
export async function complaints(driver: Driver, scripts: Iterable<Script>, most = 3): Promise<string[]> {
  const out: string[] = [];
  for (const script of scripts) {
    const outcome = await play(driver, script);
    if (!outcome.wrong.length) continue;
    const least = await shrink(driver, script);
    out.push(told(least.script, least.outcome));
    if (out.length >= most) break;
  }
  return out;
}

/** The first thing found wrong that reads like this, or undefined when nothing is. */
export async function firstWrong(
  driver: Driver,
  scripts: Iterable<Script>,
  like: RegExp,
): Promise<{ script: Script; outcome: Outcome } | undefined> {
  for (const script of scripts) {
    const outcome = await play(driver, script);
    if (outcome.wrong.some((line) => like.test(line))) return { script, outcome };
  }
  return undefined;
}

const CELLS = [
  "draw a wire",
  "take a wire out",
  "colour a wire",
  "type a colour",
  "type a length",
  "type a note",
  "empty a row",
  "drag a node",
];

/**
 * Two people working on parts of the drawing that have nothing to do with each other:
 * what the most careful of the stand-ins lets through. A program that turns these down
 * is safe and of no use.
 */
export async function unrelated(seed = 1, count = 40): Promise<Script[]> {
  const r = new Rand(seed);
  const out: Script[] = [];
  while (out.length < count) {
    const script = meet(
      "medium",
      CELLS[r.below(CELLS.length)]!,
      CELLS[r.below(CELLS.length)]!,
      "together",
      r.seed(),
    );
    const { accepted, wrong } = await play(careful, script);
    if (accepted === 2 && !wrong.length) out.push(script);
  }
  return out;
}

/** Of those, the ones in which somebody was turned down. */
export async function tooShy(driver: Driver, scripts: readonly Script[]): Promise<string[]> {
  const out: string[] = [];
  for (const script of scripts) {
    const outcome = await play(driver, script);
    if (outcome.refused) out.push(outcome.story.filter((line) => / does /.test(line)).join(", "));
  }
  return out;
}
