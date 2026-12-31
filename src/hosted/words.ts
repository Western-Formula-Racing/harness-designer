/** Times, lists of names and problems, in the language of the interface. */
import { getLocale, t } from "@/i18n";
import type { Person } from "@/collab/types";
import type { ProblemCode } from "./api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The language for `Intl`. A plugin may have registered one under a code `Intl` throws at. */
function intlLocale(): string {
  try {
    return Intl.getCanonicalLocales(getLocale())[0] ?? "en";
  } catch {
    return "en";
  }
}

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/** How many midnights lie between two moments. Rounded, as a day is 23 or 25 hours twice a year. */
const daysBetween = (from: number, to: number): number =>
  Math.round((startOfDay(to) - startOfDay(from)) / DAY);

export const dayOf = (at: number): string =>
  new Intl.DateTimeFormat(intlLocale(), { dateStyle: "long" }).format(at);

export const timeOf = (at: number): string =>
  new Intl.DateTimeFormat(intlLocale(), { timeStyle: "short" }).format(at);

export const dayAndTime = (at: number): string =>
  new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(at);

/**
 * "2 hours ago", and the date from a week on. The time is the server's: one a
 * little ahead of this computer's clock is now, not in the future.
 */
export function ago(at: number, now = Date.now()): string {
  const gone = now - at;
  if (gone < MINUTE) return t("live.when.now");
  const relative = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });
  if (gone < HOUR) return relative.format(-Math.floor(gone / MINUTE), "minute");
  if (gone < DAY) return relative.format(-Math.floor(gone / HOUR), "hour");
  const days = daysBetween(at, now);
  if (days < 7) return relative.format(-days, "day");
  return new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(at);
}

/** "Sara, Marco and Ada", each person once. */
export function namesOf(people: readonly Person[]): string {
  const once = new Map(people.map((person) => [person.id, nameOf(person)]));
  return new Intl.ListFormat(intlLocale(), { type: "conjunction" }).format(once.values());
}

/** What somebody is called, also when that is nothing yet. */
export const nameOf = (person: Person | null | undefined): string =>
  person?.name.trim() || t("live.when.someone");

const PROBLEM_KEYS: Record<ProblemCode, string> = {
  offline: "live.problem.offline",
  unsure: "live.problem.unsure",
  "signed-out": "live.problem.signedOut",
  "not-found": "live.problem.notFound",
  "name-taken": "live.problem.nameTaken",
  invalid: "live.problem.invalid",
  "too-large": "live.problem.tooLarge",
  "too-many": "live.problem.tooMany",
  damaged: "live.problem.damaged",
  storage: "live.problem.storage",
  forbidden: "live.problem.forbidden",
  unexpected: "live.problem.unexpected",
};

export const problemText = (code: ProblemCode): string => t(PROBLEM_KEYS[code]);
