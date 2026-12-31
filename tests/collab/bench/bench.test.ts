import { describe, expect, it } from "vitest";
import { drawing, DRAWINGS } from "./drawings";
import { OPS } from "./ops";
import { isSettled } from "./problems";
import { play } from "./run";
import { homeOf, type Meeting } from "./scripts";
import { broken, careful, honest, lock, refuser } from "./standins";
import { complaints, firstWrong, meeting, quickly, tooShy, unrelated } from "./suite";

/** A slow machine may need a good deal longer than the second or so each of these takes. */
const PATIENCE = 30_000;

/*
 * The bench tested on stand-ins. The real thing is put through the same sets where it
 * is connected; the long ones are started with `long.ts`.
 */

it("starts from drawings an edit would leave as they are", () => {
  for (const name of DRAWINGS) expect(isSettled(drawing(name)), name).toBe(true);
});

it(
  "has something to do for every operation, and can undo and redo it",
  async () => {
    for (const { name } of OPS) {
      const outcome = await play(lock, {
        drawing: homeOf(name, name),
        clients: 1,
        steps: [
          { do: "open", by: 0, op: name, seed: 5 },
          { do: "commit", by: 0 },
          { do: "undo", by: 0 },
          { do: "redo", by: 0 },
        ],
      });
      expect(outcome.wrong, name).toEqual([]);
      expect(outcome.accepted, name).toBe(3);
    }
  },
  PATIENCE,
);

describe("an honest stand-in", () => {
  it.each(honest.map((driver) => [driver.name, driver] as const))(
    "(%s) is not accused of anything",
    async (_name, driver) => {
      expect(await complaints(driver, quickly(1, 50))).toEqual([]);
    },
    PATIENCE,
  );
});

/** What has to be seen of each one, so that it is not caught for something else by chance. */
const SHOWS: Record<string, RegExp> = {
  "the last one to write a table wins": /which its author did not do/,
  "goes by the numbers of the rows": /its author|nobody's screen/,
  "merges cells without asking what they mean": /for its author it was|nobody's screen|out of date/,
  "merges cells and works the rest out again": /for its author it was|nobody's screen|its author did not do/,
  "does the same clicks again on the newer drawing": /its author/,
  "lets an old menu be used": /its author/,
  "undoes by putting the old drawing back": /something else than one of this person's own edits/,
  "undoes without asking what came after": /undo after .*(author|nobody's screen|own edits)/,
  "does not say that an edit was refused": /its author was not told|nobody was told/,
  "tells somebody else that an edit was refused": /told about an edit that is not theirs/,
  "works the counts out twice": /sees another drawing than the server/,
  "answers every edit with one of its own": /still sending/,
  "loses one message": /sees another drawing than the server/,
  "sends an edit again after a break": /went in twice/,
  "gives a new window an old drawing": /who joined at the end\) sees another drawing/,
  "replaces the document and its rows": /the document was replaced/,
};

/** Where a fault shows only when two people meet in one way, there is no need to go through the others. */
const SEEN_WHEN: Partial<Record<string, Meeting>> = {
  "goes by the numbers of the rows": "together",
  "merges cells without asking what they mean": "together",
  "merges cells and works the rest out again": "together",
  "lets an old menu be used": "menu open",
  "undoes without asking what came after": "undone",
};

describe("a stand-in with one fault", () => {
  it.each(broken.map((driver) => [driver.name, driver] as const))(
    "(%s) is caught",
    async (name, driver) => {
      const how = SEEN_WHEN[name];
      expect(await firstWrong(driver, how ? meeting(how) : quickly(1, 1500), SHOWS[name]!)).toBeDefined();
    },
    PATIENCE,
  );

  it("is reported in the fewest steps, in words", async () => {
    const [report = ""] = await complaints(
      broken.find((d) => /last one/.test(d.name))!,
      quickly(),
      1,
    );
    expect(report.match(/ does "/g)).toHaveLength(2);
    expect(report).toMatch(/What is wrong:\n {2}- #2 client/);
    expect(report).toMatch(/Again: \{"drawing"/);
  });
});

it(
  "tells a program that turns everything down from one that is careful",
  async () => {
    const scripts = await unrelated(1, 8);
    expect(await tooShy(careful, scripts)).toEqual([]);
    expect(await tooShy(refuser, scripts)).toHaveLength(8);
  },
  PATIENCE,
);
