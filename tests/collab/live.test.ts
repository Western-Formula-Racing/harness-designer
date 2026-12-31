/** A short run of the bench against what the app does. `bench/long.ts` has the long ones. */
import { describe, expect, it } from "vitest";
import { complaints, quickly, tooShy, unrelated } from "./bench/suite";
import { real, realAfresh } from "./driver";

describe.each([
  { how: "what was missed", driver: real },
  { how: "the whole drawing", driver: realAfresh },
])("live editing, with $how after a break", { timeout: 60_000 }, ({ driver }) => {
  it("leaves every edit as its author saw it, or says that it did not go in", async () => {
    expect(await complaints(driver, quickly())).toEqual([]);
  });
  it("turns nothing down that has nothing to do with the others", async () => {
    expect(await tooShy(driver, await unrelated())).toEqual([]);
  });
});
