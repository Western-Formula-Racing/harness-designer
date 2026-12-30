/**
 * The setup of a project, apart from any one harness: its nets, what new wires
 * start with, its cables and the modules things plug into. It is written to a
 * file of its own so that every harness of the same car starts from the same
 * lists.
 *
 * Nothing that belongs to one drawing is in it: not a connector, a wire or a
 * place on the sheet, and not what of a net or a cable is about those, such as
 * the pin its wires start from.
 *
 * Reading one adds to the drawing and never takes away. Where both say
 * something and say it differently, whoever reads it in chooses which stays.
 */
import { cableKey, findCable, normalizeCables } from "./cables";
import { wireColorKey } from "./colors";
import { normalizeDefaults } from "./defaults";
import { normalizeDoc } from "./normalize";
import { normalizeExemptColors } from "./exempt";
import { changeDefaults, setNetSize } from "./filldefaults";
import { normalizeModules } from "./modules";
import { addNet, findNet, normalizeNets, setNetColor } from "./nets";
import type { Cable, HarnessDoc, Module, Net, WireDefaults, WireUnit } from "./types";
import { WIRE_UNITS, nearestSize, parseSize, setWireUnit, wireUnitOf } from "./wiresize";

export const CONFIG_KIND = "harness-config";

export interface HarnessConfig {
  kind: typeof CONFIG_KIND;
  version: 1;
  name: string;
  company?: string;
  /** the unit every size in here is in */
  wireUnit?: WireUnit;
  defaults?: WireDefaults;
  exemptColors?: string[];
  nets?: Net[];
  cables?: Cable[];
  modules?: Module[];
}

/* ============================ writing one ============================ */

/** What a net is in every harness: how its wires are joined, and from where, is about one of them. */
const plainNet = ({ name, color, type, size }: Net): Net => ({
  name,
  color,
  join: "splice",
  ...(size ? { size } : {}),
  ...(type ? { type } : {}),
});

const plainCable = ({ name, twisted, shielded, cores }: Cable): Cable => ({ name, twisted, shielded, cores });

/** A module with nothing plugged into it and no place on a sheet. */
function plainModule(module: Module): Module {
  const copy = JSON.parse(JSON.stringify(module)) as Module;
  copy.x = 0;
  copy.y = 0;
  for (const socket of copy.sockets) delete socket.node;
  return copy;
}

export interface ConfigParts {
  nets: boolean;
  wires: boolean;
  cables: boolean;
  modules: readonly Module[];
}

export function makeConfig(doc: HarnessDoc, name: string, parts: ConfigParts): HarnessConfig {
  const config: HarnessConfig = { kind: CONFIG_KIND, version: 1, name };
  // the nets have sizes too, and a bare number says nothing without it
  if (parts.wires || parts.nets) config.wireUnit = wireUnitOf(doc);
  if (parts.wires) {
    if (doc.meta.company) config.company = doc.meta.company;
    if (doc.defaults) config.defaults = { ...doc.defaults };
    if (doc.exemptColors?.length) config.exemptColors = [...doc.exemptColors];
  }
  if (parts.nets && doc.nets?.length) config.nets = doc.nets.map(plainNet);
  if (parts.cables && doc.cables?.length) config.cables = doc.cables.map(plainCable);
  if (parts.modules.length) config.modules = parts.modules.map(plainModule);
  return config;
}

/* ============================ reading one ============================ */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isConfig = (raw: unknown): boolean => isRecord(raw) && raw["kind"] === CONFIG_KIND;

/** The setup in a file, or the one in a whole harness, whose wiring is left behind. Null when it is neither. */
export function readConfig(raw: unknown): HarnessConfig | null {
  if (!isRecord(raw)) return null;
  if (!isConfig(raw)) {
    if (!Array.isArray(raw["nodes"]) || !Array.isArray(raw["tables"])) return null;
    const doc = normalizeDoc(raw);
    return makeConfig(doc, doc.meta.title, {
      nets: true,
      wires: true,
      cables: true,
      modules: doc.modules ?? [],
    });
  }
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const company = text(raw["company"]);
  const wireUnit = WIRE_UNITS.find((unit) => unit === raw["wireUnit"]);
  const defaults = normalizeDefaults(raw["defaults"]);
  const exemptColors = normalizeExemptColors(raw["exemptColors"]);
  const nets = normalizeNets(raw["nets"])?.map(plainNet);
  const cables = normalizeCables(raw["cables"])?.map(plainCable);
  const modules = normalizeModules(raw["modules"])?.map(plainModule);
  return {
    kind: CONFIG_KIND,
    version: 1,
    name: text(raw["name"]),
    ...(company ? { company } : {}),
    ...(wireUnit ? { wireUnit } : {}),
    ...(defaults ? { defaults } : {}),
    ...(exemptColors ? { exemptColors } : {}),
    ...(nets ? { nets } : {}),
    ...(cables ? { cables } : {}),
    ...(modules ? { modules } : {}),
  };
}

/* ============================ into a drawing ============================ */

/** Something the drawing and the setup both say, and not the same. */
export interface ConfigConflict {
  /** the net, the cable or the module it is about; empty when it is the drawing itself */
  name: string;
  what: "color" | "type" | "size" | "unit" | "company" | "cable" | "module";
  mine: string;
  theirs: string;
}

export interface ConfigPlan {
  /** what the drawing does not have yet */
  nets: number;
  cables: number;
  modules: number;
  conflicts: ConfigConflict[];
}

/** A drawing nothing has been put in has not chosen a unit either: the one it reads as is only a starting point. */
const unitChosen = (doc: HarnessDoc): boolean =>
  !!doc.wireUnit || doc.tables.length > 0 || !!doc.defaults?.size || !!doc.nets?.some((net) => net.size);

/** A size of the setup in the unit the drawing is in. */
function sizeIn(size: string, from: WireUnit, to: WireUnit): string {
  const parsed = size ? parseSize(size, from) : null;
  if (!parsed) return size;
  return (parsed.unit ?? from) === to ? parsed.figure : nearestSize(parsed.area, to).label;
}

const cableText = ({ twisted, shielded, cores }: Cable): string =>
  [twisted ? "twisted" : "", shielded ? "shielded" : "", cores ? `×${cores}` : ""].filter(Boolean).join(" ");

export const moduleKey = (module: Module): string => module.name.trim().toLowerCase();

/** Whether two modules say the same, whatever ids they were given. */
export function sameModule(a: Module, b: Module): boolean {
  const bare = (module: Module): string => {
    const plain = plainModule(module);
    return JSON.stringify({ ...plain, id: "", sockets: plain.sockets.map((s) => ({ ...s, id: "" })) });
  };
  return bare(a) === bare(b);
}

const sameColor = (a: string, b: string): boolean => wireColorKey(a) === wireColorKey(b);

/** What reading the setup in would do, before anything is changed. `kept` are the modules this browser has. */
export function planConfig(doc: HarnessDoc, config: HarnessConfig, kept: readonly Module[]): ConfigPlan {
  const plan: ConfigPlan = { nets: 0, cables: 0, modules: 0, conflicts: [] };
  const differ = (name: string, what: ConfigConflict["what"], mine = "", theirs = "", same = false): void => {
    if (mine && theirs && !same && mine !== theirs) plan.conflicts.push({ name, what, mine, theirs });
  };
  const unit = wireUnitOf(doc);
  const from = config.wireUnit ?? unit;
  if (unitChosen(doc)) differ("", "unit", unit, from);
  differ("", "company", doc.meta.company, config.company);
  const { defaults } = config;
  differ("", "size", doc.defaults?.size, sizeIn(defaults?.size ?? "", from, unit));
  if (doc.defaults && defaults)
    differ("", "color", doc.defaults.color, defaults.color, sameColor(doc.defaults.color, defaults.color));
  for (const net of config.nets ?? []) {
    const mine = findNet(doc, net.name);
    if (!mine) {
      plan.nets++;
      continue;
    }
    differ(mine.name, "color", mine.color, net.color, sameColor(mine.color, net.color));
    differ(mine.name, "type", mine.type, net.type);
    differ(mine.name, "size", mine.size, sizeIn(net.size ?? "", from, unit));
  }
  for (const cable of config.cables ?? []) {
    const mine = findCable(doc, cable.name);
    if (!mine) plan.cables++;
    else differ(mine.name, "cable", cableText(mine) || "–", cableText(cable) || "–");
  }
  for (const module of config.modules ?? []) {
    const mine = kept.find((m) => moduleKey(m) === moduleKey(module));
    if (!mine) plan.modules++;
    else if (!sameModule(mine, module))
      plan.conflicts.push({ name: module.name, what: "module", mine: "", theirs: "" });
  }
  return plan;
}

/**
 * Reads the setup into the drawing, all but its modules, which are kept by the
 * browser. With `replace` the setup wins where the two differ; without it the
 * drawing does, and only what it does not say is filled in.
 */
export function applyConfig(doc: HarnessDoc, config: HarnessConfig, replace: boolean): void {
  const pick = (mine: string | undefined, theirs: string | undefined): string | undefined =>
    theirs && (replace || !mine) ? theirs : mine;

  const from = config.wireUnit ?? wireUnitOf(doc);
  if (replace || !unitChosen(doc)) {
    if (wireUnitOf(doc) !== from) setWireUnit(doc, from);
    else if (config.wireUnit) doc.wireUnit = from;
  }
  const unit = wireUnitOf(doc);

  doc.meta.company = pick(doc.meta.company, config.company) ?? "";
  if (config.defaults) {
    changeDefaults(doc, {
      size: pick(doc.defaults?.size, sizeIn(config.defaults.size, from, unit)) ?? "",
      color: pick(doc.defaults?.color, config.defaults.color) ?? "",
    });
  }
  const exempt = normalizeExemptColors([...(doc.exemptColors ?? []), ...(config.exemptColors ?? [])]);
  if (exempt) doc.exemptColors = exempt;

  for (const theirs of config.nets ?? []) {
    const net = findNet(doc, theirs.name) ?? addNet(doc, theirs.name);
    const color = pick(net.color, theirs.color) ?? "";
    if (!sameColor(color, net.color)) setNetColor(doc, net.name, color);
    const size = pick(net.size, sizeIn(theirs.size ?? "", from, unit)) ?? "";
    if (size !== (net.size ?? "")) setNetSize(doc, net.name, size);
    if (theirs.type && (replace || !net.type)) net.type = theirs.type;
  }
  for (const theirs of config.cables ?? []) {
    const cable = doc.cables?.find((c) => cableKey(c.name) === cableKey(theirs.name));
    if (!cable) doc.cables = [...(doc.cables ?? []), { ...theirs }];
    else if (replace) Object.assign(cable, { ...theirs, name: cable.name });
  }
}
