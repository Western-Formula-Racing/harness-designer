/** Times, names and colours of people, as they are put into words and marks. */
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { LIMITS } from "@/collab/types";
import { registerLocale, setLocale } from "@/i18n";
import { fitName, initials } from "@/hosted/parts";
import { ago, namesOf } from "@/hosted/words";

afterEach(() => setLocale("it"));

const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();

it("says how long ago, by the calendar from a day on", () => {
  setLocale("en");
  const now = at(31, 1);
  expect(ago(now - 59_000, now)).toBe("just now");
  expect(ago(now + 90_000, now)).toBe("just now");
  expect(ago(at(30, 23), now)).toBe("2 hours ago");
  // 26 hours before one in the morning is not yesterday any more
  expect(ago(at(29, 23), now)).toBe("2 days ago");
  expect(ago(at(24, 23), now)).toBe("Dec 24, 2026");
  setLocale("it");
  expect(ago(at(30, 23), now)).toBe("2 ore fa");
});

it("still tells the time in a language whose code only a plugin knows", () => {
  registerLocale("not_a_code!", "Test", {});
  setLocale("not_a_code!");
  expect(ago(at(30, 23), at(31, 1))).toBe("2 hours ago");
});

it("lists everybody once, and somebody without a name too", () => {
  setLocale("en");
  const sara = { id: "1", name: "Sara" };
  expect(namesOf([sara, sara, { id: "2", name: " " }])).toBe("Sara and Someone");
});

it("makes initials of any name", () => {
  expect(initials("Sara Bianchi")).toBe("SB");
  expect(initials("Noor van der (CFO)")).toBe("NC");
  expect(initials("élodie")).toBe("É");
  expect(initials("👩‍🔧")).toBe("👩");
  expect(initials("  ")).toBe("?");
});

it("cuts a long name and never what is put behind it", () => {
  const copy = fitName("a".repeat(LIMITS.nameLength), (name) => `${name} (copy)`);
  expect(copy).toHaveLength(LIMITS.nameLength);
  expect(copy.endsWith("a (copy)")).toBe(true);
});

it("has eight different colours that white letters can be read on", () => {
  const css = readFileSync(new URL("../src/styles/hosted.css", import.meta.url), "utf8");
  const colors = [...css.matchAll(/--person-\d: #([0-9a-f]{6});/g)].map((m) => m[1]!);
  expect(new Set(colors).size).toBe(8);
  for (const color of colors) {
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(color.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const contrast = 1.05 / (0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05);
    expect(contrast, color).toBeGreaterThanOrEqual(4.5);
  }
});
