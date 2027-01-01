/** The scripts the bench plays: every two operations at the same moment, and random ones. */
import type { DrawingName } from "./drawings";
import type { Driver } from "./driver";
import { OPS } from "./ops";
import { Rand } from "./random";
import { play, type Outcome, type Script, type Step } from "./run";

/** How two people's edits can meet. */
export const MEETINGS = [
  /** both do it at the same moment, and the server hears the first one first */
  "together",
  /** the second one has the menu open while the first edit arrives */
  "menu open",
  /** the first one is undone after the second went in */
  "undone",
  /** the first one is undone while the second is on its way */
  "undone meanwhile",
  /** the second one loses the connection right after, and does not know whether the edit arrived */
  "cut off",
] as const;
export type Meeting = (typeof MEETINGS)[number];

/** Operations that only some drawings have anything for. */
const HOMES: Readonly<Record<string, DrawingName>> = {
  "link everything": "untidy",
  "take the nets that are written": "untidy",
  "take the cables that are written": "untidy",
  "give a net its sizes back": "untidy, with nets",
  "type a wire type": "old",
  "join a node to a CAN splice": "bus",
  "join a pin to a splice in a wire": "bus",
  "add the length column": "old",
};

/** The drawing two operations can both be done on, as far as there is one. */
export const homeOf = (a: string, b: string): DrawingName => HOMES[a] ?? HOMES[b] ?? "everything";

export function meet(name: DrawingName, a: string, b: string, how: Meeting, seed: number): Script {
  const r = new Rand(seed);
  const [first, second] = [r.seed(), r.seed()];
  const open = (by: number, op: string): Step => ({ do: "open", by, op, seed: by ? second : first });
  const commit = (by: number): Step => ({ do: "commit", by });
  const up = (by: number): Step => ({ do: "up", by, count: 9 });
  const steps: Record<Meeting, Step[]> = {
    together: [open(0, a), commit(0), open(1, b), commit(1), up(0), up(1), { do: "calm" }],
    "menu open": [open(1, b), open(0, a), commit(0), { do: "calm" }, commit(1), { do: "calm" }],
    undone: [
      open(0, a),
      commit(0),
      { do: "calm" },
      open(1, b),
      commit(1),
      { do: "calm" },
      { do: "undo", by: 0 },
      { do: "calm" },
      { do: "redo", by: 0 },
      { do: "calm" },
    ],
    "undone meanwhile": [
      open(0, a),
      commit(0),
      { do: "calm" },
      open(1, b),
      commit(1),
      { do: "undo", by: 0 },
      up(1),
      up(0),
      { do: "calm" },
    ],
    "cut off": [
      open(0, a),
      commit(0),
      open(1, b),
      commit(1),
      ...(r.chance(0.5) ? [up(1)] : [up(0), up(1)]),
      { do: "cut", by: 1 },
      up(0),
      { do: "back", by: 1 },
      { do: "calm" },
    ],
  };
  return { drawing: name, clients: 2, steps: steps[how] };
}

/** Two to five people doing whatever comes to mind, over a connection that is slow and sometimes breaks. */
export function random(name: DrawingName, seed: number, length = 30): Script {
  const r = new Rand(seed);
  const clients = 2 + r.below(4);
  // a few operations over and over meet more often than all of them once
  const few = Array.from({ length: 6 }, () => OPS[r.below(OPS.length)]!);
  const steps: Step[] = [];
  let joined = 0;
  while (steps.length < length) {
    const by = r.below(clients + joined);
    const op = r.chance(0.6) ? few[r.below(few.length)]! : OPS[r.below(OPS.length)]!;
    const roll = r.next();
    if (roll < 0.35) {
      steps.push({ do: "open", by, op: op.name, seed: r.seed() });
      // most things are done in one go, and some menus stay open for a while
      if (op.instant || r.chance(0.7)) steps.push({ do: "commit", by });
    } else if (roll < 0.45) steps.push({ do: "commit", by });
    else if (roll < 0.62) steps.push({ do: "up", by, count: 1 + r.below(2) });
    else if (roll < 0.79) steps.push({ do: "down", by, count: 1 + r.below(3) });
    else if (roll < 0.88) steps.push({ do: "undo", by });
    else if (roll < 0.91) steps.push({ do: "redo", by });
    else if (roll < 0.94) steps.push({ do: "cut", by });
    else if (roll < 0.97) steps.push({ do: "back", by });
    else if (roll < 0.98 && joined < 1) {
      steps.push({ do: "join" });
      joined++;
    } else steps.push({ do: "calm" });
  }
  return { drawing: name, clients, steps };
}

/** What a complaint is about, without the names and numbers in it. */
const kindOf = (line: string): string =>
  line
    .replace(/"[^"]*"/g, "")
    .replace(/<[^>]*>|'[^']*'|#?\d+/g, "")
    .split(" ")
    .filter((w) => /^[a-z]{3,}/.test(w))
    .slice(0, 12)
    .join(" ");

/**
 * Leaves out steps for as long as it still goes wrong in the same way, and gives the
 * shortest script found.
 */
export async function shrink(driver: Driver, script: Script): Promise<{ script: Script; outcome: Outcome }> {
  let best = script;
  let outcome = await play(driver, best);
  const same = (o: Outcome): boolean => {
    const kinds = new Set(outcome.wrong.map(kindOf));
    return o.wrong.some((line) => kinds.has(kindOf(line)));
  };
  for (let size = Math.ceil(best.steps.length / 2); size >= 1;) {
    let shorter = false;
    for (let at = 0; at < best.steps.length;) {
      const steps = [...best.steps.slice(0, at), ...best.steps.slice(at + size)];
      const tried = await play(driver, { ...best, steps });
      if (same(tried)) {
        [best, outcome, shorter] = [{ ...best, steps }, tried, true];
      } else at += size;
    }
    if (size > 1) size = Math.floor(size / 2);
    else if (!shorter) break;
  }
  return { script: best, outcome };
}

/** A failure as somebody would tell it, with what is needed to see it again. */
export function told(script: Script, outcome: Outcome): string {
  return [
    `On the drawing "${script.drawing}":`,
    ...outcome.story.map((line, i) => `  ${i + 1}. ${line}`),
    outcome.wrong.length ? "What is wrong:" : "Nothing is wrong.",
    ...outcome.wrong.slice(0, 12).map((line) => `  - ${line}`),
    ...(outcome.wrong.length > 12 ? [`  - and ${outcome.wrong.length - 12} more`] : []),
    `Again: ${JSON.stringify(script)}`,
  ].join("\n");
}
