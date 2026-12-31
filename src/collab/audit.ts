/**
 * The last look at an edit that was put on a newer drawing.
 *
 * It does not know why the rules let the edit through and does not trust them.
 * It works out the drawing the two edits make together and asks what each of the
 * two people would ask: is my wire where I put it, is theirs where they put it,
 * and is there anything wrong now that neither of us did?
 */
import type { Drawing } from "./drawing";
import type { Meeting, Objection } from "./rebase";
import { settle } from "@/core/settled";
import { between, diff, fromState, isLayout, placeOf, same } from "./state";
import type { Change, Key } from "./types";

type Verdict = { changes: Change[]; result: Drawing } | { objection: Objection };

const clash = (keys: Key[] = []): Verdict => ({ objection: { what: "clash", keys } });

export function audit(m: Meeting, merged: Drawing): Verdict {
  // nets, sizes and everything else that is worked out has to be what it would be if one
  // person had made both edits. Where things sit and what is only counted is brought up to
  // date here: no wire depends on it, and with two people at work it is out of date at once.
  const rest = fromState(merged.state);
  if (!settle(rest)) return clash();
  const late = diff(merged.state, rest);
  const written = new Set(m.mine.flatMap(({ key, value }) => (value === undefined ? [] : [key])));
  const wrong = late.filter(
    // what I wrote and is not to be found in the drawing was written on something that is gone
    ({ key, value }) =>
      (!isLayout(key) && !isCounted(merged, key)) || (value === undefined && written.has(key)),
  );
  if (wrong.length) return clash(wrong.map(({ key }) => key));
  const result = late.length ? merged.with(late) : merged;

  const lost = lostOfTheirs(m, result);
  if (lost.length) return clash(lost);
  const moved = movedWires(m, result);
  if (moved.length) return clash(moved);
  for (const problem of result.problems) {
    if (!m.to.problems.has(problem) && !m.made.problems.has(problem)) return clash();
  }
  const keys = [...m.mine, ...late].map(({ key }) => key);
  return { changes: between(m.to.state, result.state, keys), result };
}

function isCounted(drawing: Drawing, key: Key): boolean {
  const place = placeOf(key);
  return place.on === "cell" && drawing.role(place) === "counted";
}

/** What they changed that would not be what they made of it. Where things sit is for the last one to say. */
function lostOfTheirs(m: Meeting, result: Drawing): Key[] {
  return m.theirs
    .filter(
      ({ key }) =>
        !isLayout(key) &&
        !isCounted(result, key) &&
        !same(m.seen.state.get(key), m.to.state.get(key)) &&
        !same(result.state.get(key), m.to.state.get(key)),
    )
    .map(({ key }) => key);
}

/**
 * The rows that say something else than their author saw. A wire I touched has
 * to be the whole wire that was on my screen, one that they touched the one on
 * theirs, and all the others as they were: also where it goes, by which row that
 * is and not by what is written there. Of a remark only what was written counts.
 */
function movedWires(m: Meeting, result: Drawing): Key[] {
  const [from, made, to, now] = [m.from.facts, m.made.facts, m.to.facts, result.facts];
  const out: Key[] = [];
  for (const at of new Set([...from.keys(), ...made.keys(), ...to.keys(), ...now.keys()])) {
    const [was, mine, theirs, is] = [from.get(at), made.get(at), to.get(at), now.get(at)];
    const byMe = !alike(was?.wire, mine?.wire);
    const byThem = !alike(was?.wire, theirs?.wire);
    const wire =
      (!byMe || alike(is?.wire, mine?.wire)) &&
      (!byThem || alike(is?.wire, theirs?.wire)) &&
      (byMe || byThem || alike(is?.wire, was?.wire));
    if (wire && textStands(was?.text, mine?.text, theirs?.text, is?.text)) continue;
    const cut = at.indexOf("/");
    out.push(`table/${at.slice(0, cut)}/row/${at.slice(cut + 1)}/0`);
  }
  return out;
}

type Facts = ReadonlyMap<string, string> | undefined;

/** A row that is not there is not like an empty one. */
const alike = (a: Facts, b: Facts): boolean =>
  a === b || (!!a && !!b && a.size === b.size && [...a].every(([fact, value]) => b.get(fact) === value));

function textStands(was: Facts, mine: Facts, theirs: Facts, is: Facts): boolean {
  // a row one of the two deleted has no text left to lose, and whether it is there was asked already
  if (!is || (was && (!mine || !theirs))) return true;
  return [...new Set([was, mine, theirs, is].flatMap((facts) => [...(facts?.keys() ?? [])]))].every(
    (fact) => {
      const before = was?.get(fact);
      const [a, b, now] = [mine?.get(fact), theirs?.get(fact), is.get(fact)];
      return (
        (a === before || now === a) &&
        (b === before || now === b) &&
        (a !== before || b !== before || now === before)
      );
    },
  );
}
