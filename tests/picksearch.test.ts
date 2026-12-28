import { beforeAll, describe, expect, it } from "vitest";
import { connectorTypes } from "@/core/connectortypes";
import { searchList } from "@/core/picksearch";
import { setLocale, t } from "@/i18n";
import type { AppContext } from "@/app/context";
import { pickable } from "@/ui/connectortype";

const first = (query: string): string | undefined =>
  searchList(
    connectorTypes().map((type) => pickable({ t } as unknown as AppContext, type)),
    query,
  )[0]?.key;

/** What somebody would type, and the connector Enter has to give. */
const TYPED: Record<string, string> = {
  "dtm 2": "dtm-2s",
  "DTM 3": "dtm-3s",
  "DTM 4": "dtm-4s",
  "dtm 6": "dtm-6s",
  "dtm 8": "dtm-8s-a",
  "dtm 12": "dtm-12s-a",
  dtm4: "dtm-4s",
  "dtm 4 plug": "dtm-4s",
  "dtm 4 receptacle": "dtm-4p",
  "dtm 4 male": "dtm-4p",
  "dtm 4 female": "dtm-4s",
  "dtm 8 key b": "dtm-8s-b",
  "DTM04-4P": "dtm-4p",
  "DTM06-08SC": "dtm-8s-c",
  "hdp 24-47": "hdp-24-47s",
  "hdp 24-47 pins": "hdp-24-47p",
  "HDP24-24-47P": "hdp-24-47p",
  "6437288-3": "superseal-26",
  "superseal 34": "superseal-34",
  "4-1437290-0": "superseal-34",
  "172298-1116": "ultrafit-16",
  ultrafit: "ultrafit-4",
  "ultrafit 16": "ultrafit-16",
  "ultra-fit 12 male": "ultrafit-12m",
  "172258-3108": "ultrafit-8",
  "microfit 12": "microfit-12",
  "micro-fit 6 male": "microfit-6m",
  "microfit 1x4": "microfit-1x4",
  "microfit single row": "microfit-1x2",
  "43025-0800": "microfit-8",
  "43045-0612": "microfit-6",
  cm200: "cmc-48-black",
  cm200dz: "cmc-48-black",
  "64320-3311": "cmc-48-black",
  "500762-0483": "cmc-48",
  db9: "db9-f",
  "db-9 male": "db9-m",
  dsub: "db9-f",
  "m12 5-pin": "m12-a5-f",
  "m12 male": "m12-a5-m",
  anderson: "powerpole-2",
};

describe.each(["en", "it"] as const)("searching the connectors in %s", (locale) => {
  beforeAll(() => setLocale(locale));
  it.each(Object.entries(TYPED))("%s gives %s", (query, id) => {
    expect(first(query)).toBe(id);
  });
});

describe("searching", () => {
  const items = [
    { name: "Relay 12-way", detail: "" },
    { name: "Vaso", detail: "PN 1.25" },
  ];
  it("gives everything for nothing, and nothing for what is not there", () => {
    expect(searchList(items, "  ")).toEqual(items);
    expect(searchList(items, "fuse")).toEqual([]);
  });
  it("still finds a part of a number when no whole one is it", () => {
    expect(searchList(items, ".2")).toEqual([items[1]]);
  });
});

describe("searching the nets of a pin", () => {
  const nets = [
    "APPS_1_5V",
    "APPS_2_5V",
    "BPS_5V",
    "BrakeTempSensor_RL_5V",
    "BrakeTempSensor_RR_5V",
    "ECU_Rear_24V",
  ];
  const find = (query: string): string[] =>
    searchList(
      nets.map((name) => ({ name, detail: "" })),
      query,
    ).map(({ name }) => name);

  it("takes parts of a name in any order, and the best match first", () => {
    expect(find("brake rl 5v")[0]).toBe("BrakeTempSensor_RL_5V");
    expect(find("apps 2")).toEqual(["APPS_2_5V"]);
    expect(find("24v")).toEqual(["ECU_Rear_24V"]);
    expect(find("BPS_5V")).toEqual(["BPS_5V"]);
    expect(find("horn")).toEqual([]);
    expect(find(" ")).toEqual(nets);
  });
});
