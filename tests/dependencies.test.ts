import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps the offline editor free of runtime dependencies", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    expect(Object.keys(manifest[field] ?? {}), field).toEqual([]);
  }
});
