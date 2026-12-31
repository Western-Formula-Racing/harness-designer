import { otherSizePins } from "./filldefaults";
import { cableMismatches, cableStates, type CableState } from "./cables";
import { contactGenders, housingCavities } from "./catalog";
import { pinsAgainst } from "./connectorpins";
import { connectorType } from "./connectortypes";
import { findNode, isCanSplice, nodeForTable, tableForNode, titleMatchesName } from "./doc";
import {
  cavityTables,
  cell,
  destLabel,
  isBlankCell,
  isOrphanTable,
  resolveDest,
  rowDest,
  rowTowards,
  type CavityTable,
} from "./cavity";
import { LayeredRegistry } from "./registry";
import { checkMates } from "./mates";
import { checkModules, hasText, typeOf } from "./modules";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import type { NetPin } from "./netgraph";
import { findNet, groupPins, isOverride, netState, netsOf, netsWithoutType, rowsWithoutCavity } from "./nets";
import { CUT_FROM_BRANCHES } from "./cutsource";
import { formatLengthMm, parseCutLengthMm, sameMm } from "./length";
import { endpointConnector, routeWires, type RoutedWire } from "./routing";
import { scaleState } from "./scale";
import { outdatedWireLists, wireListOnSheet } from "./sheetlist";
import { checkWireEnds } from "./wireends";
import { wireColorKey } from "./colors";
import { wireKey } from "./wirekey";
import { columnUnit, sameSize, sizeForCell, wireUnitOf } from "./wiresize";
import type { HarnessDoc, Issue } from "./types";
import type { Translate } from "@/i18n";

export interface ValidationContext {
  doc: HarnessDoc;
  t: Translate;
  /** cavity tables already recognized, so every rule does not redo the work */
  tables: CavityTable[];
  /** cavity tables indexed by connector name */
  byOwner: Map<string, CavityTable>;
  /** the same, by the id of the table */
  byTable: Map<string, CavityTable>;
  /**
   * Pairs of cavities the drawing joins through a mated pair, as `A.1|B.2` with
   * the two ends in the order they sort. What those two rows describe is two
   * wires and not one, so nothing may compare them as if they were one piece.
   */
  jointed: Set<string>;
  /** Computed once by validateDoc. Standalone rules can omit this. */
  routes?: readonly RoutedWire[];
  /** The same, for what the cables are made of. */
  cables?: readonly CableState[];
}

export interface ValidationRule {
  id: string;
  run(ctx: ValidationContext): Issue[];
}

/* ---------------- built-in rules ---------------- */

/** `[n]` references with no matching row in the Notes table. */
const noteReferences: ValidationRule = {
  id: "note-references",
  run({ doc, t }) {
    const issues: Issue[] = [];
    const notesTable = doc.tables.find(
      (tb) => tb.kind === "table" && /^(note|notes)\b/i.test(tb.title ?? ""),
    );
    if (!notesTable) return issues;
    const known = new Set(notesTable.rows.map((r) => String(r[0] ?? "").trim()));

    const check = (refs: string, what: string, target: Issue["target"]): void => {
      for (const num of refs.match(/\d+/g) ?? []) {
        if (!known.has(num)) {
          issues.push({
            rule: "note-references",
            severity: "error",
            message: t("validate.noteMissing", { what, num }),
            ...(target ? { target } : {}),
          });
        }
      }
    };

    for (const n of doc.nodes) {
      if (!n.refs) continue;
      check(n.refs, t("validate.nodeLabel", { name: n.name || t("validate.nodeUnnamed") }), {
        type: "node",
        id: n.id,
      });
    }
    for (const s of doc.segments) {
      if (!s.refs) continue;
      check(s.refs, t("validate.segmentLabel", { len: s.len }), { type: "segment", id: s.id });
    }
    return issues;
  },
};

/** Two cavity tables claiming the same connector. */
const duplicateTables: ValidationRule = {
  id: "duplicate-tables",
  run({ tables, t }) {
    const issues: Issue[] = [];
    const seen = new Set<string>();
    for (const { table, owner } of tables) {
      if (seen.has(owner)) {
        issues.push({
          rule: "duplicate-tables",
          severity: "error",
          message: t("validate.duplicateTable", { owner }),
          target: { type: "table", id: table.id },
        });
      }
      seen.add(owner);
    }
    return issues;
  },
};

/**
 * A cavity repeated within the same table.
 *
 * Repeating a cavity is not always a mistake: one pin can carry two wires
 * (double crimp, or a jumper to two destinations). So a repeat is an **error**
 * only when the rows are indistinguishable, meaning the same destination or
 * none at all, and a **warning** when each one goes somewhere different.
 */
const duplicateCavities: ValidationRule = {
  id: "duplicate-cavities",
  run({ doc, tables, t }) {
    const issues: Issue[] = [];
    for (const { table, cols, owner } of tables) {
      const byCavity = new Map<string, string[]>();
      for (const row of table.rows) {
        const cavity = cell(row, cols.cavity);
        if (!cavity) continue;
        const list = byCavity.get(cavity) ?? [];
        list.push(destLabel(row, cols));
        byCavity.set(cavity, list);
      }

      const canSplice = isCanSplice(nodeForTable(doc, table));
      for (const [cavity, all] of byCavity) {
        // H and L of a CAN splice have a row for each wire, and one may be waiting for its wire
        const dests = canSplice ? all.filter(Boolean) : all;
        if (dests.length < 2) continue;
        const distinct = new Set(dests.filter(Boolean));
        const allDistinct = distinct.size === dests.length;
        // a chain, or separate wires from one pin, puts two wires in a contact on purpose
        const net = findNet(
          doc,
          rowNet(
            table.rows.find((r) => cell(r, cols.cavity) === cavity),
            cols.net,
          ),
        );
        if (allDistinct && (canSplice || (net && net.join !== "splice"))) continue;
        issues.push({
          rule: "duplicate-cavities",
          severity: allDistinct ? "warning" : "error",
          message: t(allDistinct ? "validate.multiWireCavity" : "validate.duplicateCavity", {
            owner,
            cavity,
            n: dests.length,
          }),
          target: { type: "table", id: table.id },
        });
      }
    }
    return issues;
  },
};

/**
 * Cross-references between tables: destination that does not exist, missing
 * cavity, mismatched cross-reference, one-way reference, and wire properties
 * that disagree between the two ends.
 */
const crossReferences: ValidationRule = {
  id: "cross-references",
  run({ doc, t, tables, byOwner, jointed }) {
    const issues: Issue[] = [];
    const unit = wireUnitOf(doc);
    for (const source of tables) {
      const { table, cols, owner } = source;
      for (const row of table.rows) {
        const cavity = cell(row, cols.cavity);
        if (!cavity) continue;
        const resolved = resolveDest(row, cols);
        if (!resolved) continue;
        const targetName = resolved.connector;
        const targetCavity = resolved.cavity;
        const dest = `${targetName}.${targetCavity}`;
        const from = `${owner}.${cavity}`;

        const target = byOwner.get(targetName);
        if (!target) {
          // the connector may exist in the drawing without a cavity table
          if (!doc.nodes.some((n) => n.name === targetName)) {
            issues.push({
              rule: "cross-references",
              severity: "error",
              message: t("validate.unknownTarget", { from, dest, name: targetName }),
              target: { type: "table", id: table.id },
            });
          }
          continue;
        }

        const targetRow = rowTowards(target, targetCavity, { connector: owner, cavity });
        if (!targetRow) {
          issues.push({
            rule: "cross-references",
            severity: "error",
            message: t("validate.missingCavity", {
              from,
              dest,
              cavity: targetCavity,
              owner: target.owner,
            }),
            target: { type: "table", id: target.table.id },
          });
          continue;
        }

        const back = rowDest(targetRow, target.cols);
        const bm = back.kind === "cavity" ? back : null;
        if (back.kind === "none") {
          issues.push({
            rule: "cross-references",
            severity: "warning",
            message: t("validate.oneWay", { from, dest }),
            target: { type: "table", id: target.table.id },
          });
        } else if (bm && (bm.connector !== owner || bm.cavity !== cavity)) {
          issues.push({
            rule: "cross-references",
            severity: "error",
            message: t("validate.crossMismatch", { from, dest, back: `${bm.connector}.${bm.cavity}` }),
            target: { type: "table", id: target.table.id },
          });
          continue;
        }

        // same wire seen from both ends: colour and section have to agree;
        // a dash stands for nothing written, as everywhere else in the tables
        const written = (r: string[], col: number | undefined): string => {
          const value = cell(r, col);
          return isBlankCell(value) ? "" : value;
        };
        const here = { color: written(row, cols.color), section: written(row, cols.section) };
        const there = {
          color: written(targetRow, target.cols.color),
          section: written(targetRow, target.cols.section),
        };
        const hereType = written(row, cols.type);
        const thereType = written(targetRow, target.cols.type);
        // the two ends may have been written in different languages or codes
        // ("bianco/giallo" and "WS/GE" are the same wire), so the comparison
        // runs on resolved colours and falls back to text only for non-colours
        const same = (a: string, b: string): boolean => {
          const ka = wireColorKey(a);
          const kb = wireColorKey(b);
          if (ka && kb) return ka === kb;
          return a.toLowerCase().replace(/\s+/g, "") === b.toLowerCase().replace(/\s+/g, "");
        };
        // "1.5" under "Section (mm²)" and "1.5 mm²" under "Section" are the same size
        const headingOf = (ct: CavityTable): string | undefined =>
          ct.cols.section === undefined ? undefined : ct.table.head?.[ct.cols.section];
        const hereUnit = columnUnit(headingOf(source), unit);
        const thereUnit = columnUnit(headingOf(target), unit);
        const sameSection = (a: string, b: string): boolean => sameSize(a, hereUnit, b, thereUnit);
        // Compared once per wire, from the alphabetically lower end, or from
        // this one when the other does not point back and so never gets here;
        // and not at all when a joint lies between the two. There the tables
        // describe two wires, one each side of it, and two wires meeting at a
        // joint are very often two different colours: that is what a joint is for.
        if ((from < dest || !bm) && !jointed.has(wireKey(from, dest))) {
          if (here.color && there.color && !same(here.color, there.color)) {
            issues.push({
              rule: "cross-references",
              severity: "warning",
              message: t("validate.colorMismatch", { from, dest, a: here.color, b: there.color }),
              target: { type: "table", id: table.id },
            });
          }
          if (here.section && there.section && !sameSection(here.section, there.section)) {
            issues.push({
              rule: "cross-references",
              severity: "warning",
              // each with its unit, so two columns headed differently read alike
              message: t("validate.sectionMismatch", {
                from,
                dest,
                a: sizeForCell(here.section, hereUnit, undefined),
                b: sizeForCell(there.section, thereUnit, undefined),
              }),
              target: { type: "table", id: table.id },
            });
          }
          if (hereType && thereType && !same(hereType, thereType)) {
            issues.push({
              rule: "cross-references",
              severity: "warning",
              message: t("validate.typeMismatch", { from, dest, a: hereType, b: thereType }),
              target: { type: "table", id: table.id },
            });
          }
        }
      }
    }
    return issues;
  },
};

/** Drawing hygiene: unnamed connectors, tables with no connector, tables that cannot be told apart. */
const drawingHygiene: ValidationRule = {
  id: "drawing-hygiene",
  run({ doc, t, tables }) {
    const issues: Issue[] = [];
    for (const n of doc.nodes) {
      if (n.kind === "connector" && n.style !== "none" && !n.name.trim()) {
        issues.push({
          rule: "drawing-hygiene",
          severity: "warning",
          message: t("validate.unnamedConnector"),
          target: { type: "node", id: n.id },
        });
      }
    }
    for (const table of doc.tables) {
      if (table.kind !== "table") continue;
      if (table.node && !findNode(doc, table.node)) continue;
      if (isOrphanTable(doc, table)) {
        issues.push({
          rule: "drawing-hygiene",
          // a pin-out whose connector became a splice describes wires that go nowhere
          severity: "error",
          message: t("validate.tableSpliced", { title: table.title ?? "", name: table.spliced ?? "" }),
          target: { type: "table", id: table.id },
        });
        continue;
      }
      const looksLikeCavityTable = /cavit|cavity|pin/i.test((table.head ?? []).join(" "));
      if (looksLikeCavityTable && !nodeForTable(doc, table)) {
        issues.push({
          rule: "drawing-hygiene",
          severity: "warning",
          message: t("validate.tableWithoutNode", { title: table.title ?? "" }),
          target: { type: "table", id: table.id },
        });
      }
    }
    // a connector's table is known by the connector's name, and no two have one name
    // (two cavity tables for a connector are reported as such, by the connector)
    const cavityIds = new Set(tables.map((c) => c.table.id));
    const titles = new Set<string>();
    for (const table of doc.tables) {
      if (table.kind !== "table") continue;
      const title = (table.title ?? "").trim();
      const owner = table.node ? findNode(doc, table.node) : undefined;
      if (owner?.name.trim() && !titleMatchesName(title, owner.name.trim())) {
        issues.push({
          rule: "drawing-hygiene",
          severity: "warning",
          message: t("validate.titleWithoutName", { title, name: owner.name.trim() }),
          target: { type: "table", id: table.id },
        });
      }
      if (!title || cavityIds.has(table.id)) continue;
      if (titles.has(title.toLowerCase())) {
        issues.push({
          rule: "drawing-hygiene",
          severity: "warning",
          message: t("validate.duplicateTitle", { title }),
          target: { type: "table", id: table.id },
        });
      }
      titles.add(title.toLowerCase());
    }
    return issues;
  },
};

/**
 * Two-ends rule: the same colour in three or more connectors is a physical
 * wiring mistake, unless all of them meet at one splice. Plain black is exempt,
 * because it is ground, and so is any colour the drawing leaves out.
 */
const wireEnds: ValidationRule = {
  id: "wire-ends",
  run({ doc, t }) {
    return checkWireEnds(doc).conflicts.map((conflict) => ({
      rule: "wire-ends",
      severity: "error" as const,
      message:
        conflict.splice && conflict.stray
          ? t("validate.wireOffSplice", {
              color: conflict.label,
              splice: conflict.splice,
              list: conflict.stray.join(", "),
            })
          : t("validate.wireTooManyEnds", {
              color: conflict.label,
              n: conflict.owners.length,
              list: conflict.owners.join(", "),
            }),
      color: conflict.label,
      ...(conflict.rows[0] ? { target: { type: "table" as const, id: conflict.rows[0].tableId } } : {}),
    }));
  },
};

/** Pins named one after another, cut short when there are many. */
const listPins = (pins: readonly NetPin[]): string =>
  pins
    .slice(0, 6)
    .map((p) => p.id)
    .join(", ") + (pins.length > 6 ? ", …" : "");

/**
 * What the nets say against what the wires do: pins of two nets wired together,
 * pins of one net that are not, and wires in a colour that is not their net's.
 */
const nets: ValidationRule = {
  id: "nets",
  run({ doc, t }) {
    const issues: Issue[] = [];
    if (!doc.nets?.length) return issues;
    const graph = buildNetGraph(doc);
    const at = (pin: NetPin | undefined): Pick<Issue, "target"> =>
      pin ? { target: { type: "table", id: pin.ct.table.id } } : {};

    // nets that only meet where two connectors are mated are told by the check of
    // the mate, which says which pin; told here as well, one fault would be two
    const mated = new Set(
      checkMates(doc).flatMap((c) =>
        c.wrong.flatMap(({ pin, sides }) => sides.map(({ node }) => `${node.name.trim()}.${pin}`)),
      ),
    );
    const apart = mated.size ? buildNetGraph(doc, false) : graph;
    const atMate = (pins: readonly NetPin[]): boolean => {
      if (!pins.some((p) => mated.has(p.id))) return false;
      const sides = new Map<string, NetPin[]>();
      for (const p of pins) {
        const root = apart.rootOf(p.id);
        sides.set(root, [...(sides.get(root) ?? []), p]);
      }
      return [...sides.values()].every((side) => netsOf(side).length < 2);
    };

    for (const pins of groupPins(graph).values()) {
      const names = netsOf(pins);
      if (names.length < 2 || atMate(pins)) continue;
      const parts = names.map((name) => {
        const on = pins.filter((p) => p.rows.some((r) => netKey(rowNet(r, p.ct.cols.net)) === netKey(name)));
        return `${name} (${listPins(on)})`;
      });
      issues.push({
        rule: "nets",
        severity: "error",
        message: t("validate.netShort", { nets: parts.join(" + ") }),
        ...at(pins.find((p) => netsOf([p]).length > 0)),
      });
    }

    for (const { tableId, owner, net } of rowsWithoutCavity(doc)) {
      issues.push({
        rule: "nets",
        severity: "warning",
        message: t("validate.netNoCavity", { net, owner }),
        target: { type: "table", id: tableId },
      });
    }

    for (const net of doc.nets) {
      const state = netState(doc, net.name, graph);
      if (!state) continue;
      if (state.islands.length > 1) {
        const parts = state.islands.map(listPins);
        issues.push({
          rule: "nets",
          severity: "warning",
          message: t("validate.netOpen", {
            net: net.name,
            n: parts.length,
            list: parts.slice(0, 6).join(" | ") + (parts.length > 6 ? " | …" : ""),
          }),
          ...at(state.islands[1]?.[0]),
        });
      }
      const sizes = otherSizePins(doc, net);
      if (sizes.length) {
        issues.push({
          rule: "nets",
          severity: "warning",
          message: t("validate.netSize", {
            net: net.name,
            size: sizeForCell(net.size ?? "", wireUnitOf(doc), undefined),
            list: sizes.join(", "),
          }),
          ...at(state.pins.find((p) => p.id === sizes[0])),
        });
      }
      if (!state.overrides) continue;
      const off = state.pins.filter((p) => p.rows.some((r) => isOverride(net, cell(r, p.ct.cols.color))));
      issues.push({
        rule: "nets",
        severity: "warning",
        message: t("validate.netColor", { net: net.name, color: net.color, list: listPins(off) }),
        ...at(off[0]),
      });
    }
    return issues;
  },
};

/** Cables that cannot be made as they are written, and shields with nowhere to go. */
const cables: ValidationRule = {
  id: "cables",
  run({ doc, t, tables, routes, cables = cableStates(doc, routes) }) {
    const issues: Issue[] = [];
    const add = (severity: Issue["severity"], message: string, connector?: string): void => {
      const table = tables.find((ct) => ct.owner === connector)?.table;
      issues.push({
        rule: "cables",
        severity,
        message,
        ...(table ? { target: { type: "table" as const, id: table.id } } : {}),
      });
    };
    for (const { from, to, a, b } of cableMismatches(doc)) {
      add("error", t("validate.cableMismatch", { from, to, a, b }), endpointConnector(from));
    }
    for (const { cable, wires, ends } of cables) {
      const name = cable.name;
      const at = wires[0] ? endpointConnector(wires[0].wire.from) : undefined;
      if (!wires.length) {
        add("warning", t("validate.cableEmpty", { name }));
        continue;
      }
      if (!ends) {
        const list = wires.map((w) => `${w.wire.from} → ${w.wire.to}`).join(", ");
        add("error", t("validate.cableEnds", { name, list }), at);
      }
      if (cable.cores && wires.length !== cable.cores) {
        // more wires than cores cannot be made; fewer leaves some spare, which may be meant
        const over = wires.length > cable.cores;
        add(
          over ? "error" : "warning",
          t("validate.cableCores", { name, n: wires.length, cores: cable.cores }),
          at,
        );
      }
      if (!cable.shielded || !ends) continue;
      const grounds = cable.grounds ?? [];
      const stray = grounds.filter((g) => !ends.includes(g.end));
      for (const g of stray) add("error", t("validate.shieldEnd", { name, end: g.end }), at);
      const grounded = grounds.length - stray.length;
      if (!grounded) add("warning", t("validate.shieldOpen", { name }), at);
      else if (grounded > 1) add("warning", t("validate.shieldBoth", { name }), at);
      for (const g of grounds) if (!g.to) add("warning", t("validate.shieldTo", { name, end: g.end }), at);
    }
    return issues;
  },
};

/** Lengths typed for the wires: ones that cannot be read, and ones that something else contradicts. */
const wireLengths: ValidationRule = {
  id: "wire-lengths",
  run({ doc, t, tables, routes = routeWires(doc), cables = cableStates(doc, routes) }) {
    const issues: Issue[] = [];
    const add = (message: string, connector: string): void => {
      const table = tables.find((ct) => ct.owner === connector)?.table;
      issues.push({
        rule: "wire-lengths",
        severity: "warning",
        message,
        ...(table ? { target: { type: "table" as const, id: table.id } } : {}),
      });
    };
    // linking copies the text to the other end, and it is one wire to put right
    const unreadable = new Set<string>();
    for (const { table, cols, owner } of tables) {
      for (const row of cols.length === undefined ? [] : table.rows) {
        const text = cell(row, cols.length);
        if (isBlankCell(text) || parseCutLengthMm(text) !== null) continue;
        const pin = `${owner}.${cell(row, cols.cavity)}`;
        const dest = destLabel(row, cols);
        const wire = wireKey(pin, dest);
        if (dest && unreadable.has(wire)) continue;
        unreadable.add(wire);
        add(t("validate.lengthText", { pin, text }), owner);
      }
    }
    for (const { wire, branchMm, jointed } of routes) {
      const { from, to, typedMm } = wire;
      if (typedMm === undefined) continue;
      const at = endpointConnector(from);
      if (jointed) add(t("validate.lengthJoint", { from, to }), at);
      else if (typedMm === null) add(t("validate.lengthEnds", { from, to }), at);
      // branches that come to nothing have not been measured, and contradict nobody
      else if (CUT_FROM_BRANCHES && branchMm && !sameMm(branchMm, typedMm)) {
        const [typed, branches] = [formatLengthMm(typedMm), formatLengthMm(branchMm)];
        add(t("validate.lengthBranches", { from, to, typed, branches }), at);
      }
    }
    for (const { cable, wires, ends } of cables) {
      // one that cannot be made is reported as such, and has no length to disagree about
      if (!ends) continue;
      const typed = wires.flatMap((r) => (r.jointed ? [] : (r.wire.typedMm ?? [])));
      if (typed.length && !sameMm(...typed))
        add(t("validate.lengthCable", { name: cable.name }), endpointConnector(wires[0]!.wire.from));
    }
    return issues;
  },
};

/** A wire list on the sheet that somebody would cut the wires wrong from. */
const sheetWireList: ValidationRule = {
  id: "sheet-wire-list",
  run({ doc, t, routes = routeWires(doc), cables = cableStates(doc, routes) }) {
    const refreshed = wireListOnSheet(t, doc);
    return outdatedWireLists(t, doc, routes, cables).map((table) => ({
      rule: "sheet-wire-list",
      severity: "warning" as const,
      // inserting it again leaves a second list, or one in the other language, as it is
      message: t(table === refreshed ? "validate.lengthSheet" : "validate.lengthSheetOther", {
        title: table.title ?? "",
      }),
      target: { type: "table" as const, id: table.id },
    }));
  },
};

/** A wire between attached connectors with no branch path between them. */
const wireRouting: ValidationRule = {
  id: "wire-routing",
  run({ doc, t, routes = routeWires(doc) }) {
    const issues: Issue[] = [];
    for (const route of routes) {
      if (!route.unreachable) continue;
      issues.push({
        rule: "wire-routing",
        severity: "error",
        message: t("validate.wireUnreachable", { from: route.wire.from, to: route.wire.to }),
      });
    }
    return issues;
  },
};

/** Branches in a loop whose lengths cannot all be true at once, seen once the drawing is to scale. */
const scaleLoops: ValidationRule = {
  id: "scale-loops",
  run({ doc, t }) {
    if (!doc.scale?.on) return [];
    return doc.segments
      .filter((seg) => scaleState(doc, seg) === "loop")
      .map((seg) => ({
        rule: "scale-loops",
        severity: "warning" as const,
        message: t("validate.scaleLoop", { len: seg.len }),
        target: { type: "segment" as const, id: seg.id },
      }));
  },
};

/**
 * A joint whose two sides do not line up.
 *
 * Cavity 3 of one half of a mated pair is cavity 3 of the other: they are one
 * point, wired from either side by two different wires that may well be two
 * different colours. That is the whole reason the pairing exists, and it is
 * also the thing nobody notices going wrong: a circuit wired up to the joint
 * and left dead on the far side looks complete from both tables, because each
 * table is complete on its own terms.
 *
 * A warning rather than an error: a joint is a normal place for a circuit to
 * stop, and a connector half filled while the drawing is being built is not a
 * fault yet.
 */
const jointCavities: ValidationRule = {
  id: "joint-cavities",
  run({ doc, t, byOwner }) {
    const issues: Issue[] = [];
    const done = new Set<string>();

    /**
     * Cavities of a connector that actually go somewhere.
     *
     * Anything written in the destination counts, not only a `NAME.cavity`
     * cross-reference: a ring terminal and a splice have nothing to number, so
     * a cavity wired to one names no cavity and is wired all the same. Read the
     * other way, half the grounds of a harness would look dead and the joint
     * would be reported as having a hole in it.
     */
    const live = (owner: string): Set<string> => {
      const ct = byOwner.get(owner);
      const out = new Set<string>();
      if (!ct) return out;
      for (const row of ct.table.rows) {
        const cavity = cell(row, ct.cols.cavity);
        const dest = cell(row, ct.cols.dest);
        if (cavity && !isBlankCell(dest)) out.add(cavity);
      }
      return out;
    };

    for (const node of doc.nodes) {
      const other = node.mate ? findNode(doc, node.mate) : undefined;
      if (!other || done.has(node.id)) continue;
      done.add(node.id);
      done.add(other.id);
      if (!node.name || !other.name) continue;
      if (!byOwner.has(node.name) || !byOwner.has(other.name)) continue;

      const here = live(node.name);
      const there = live(other.name);
      for (const [from, to, gap] of [
        [node, other, [...here].filter((c) => !there.has(c))],
        [other, node, [...there].filter((c) => !here.has(c))],
      ] as const) {
        if (!gap.length) continue;
        issues.push({
          rule: "joint-cavities",
          severity: "warning",
          message: t("validate.jointGap", {
            from: from.name,
            to: to.name,
            cavities: gap.join(", "),
          }),
          target: { type: "node", id: to.id },
        });
      }
    }
    return issues;
  },
};

/**
 * What a cavity table says about its housing: that it has as many rows as the
 * housing has cavities, when the housing says how many, and that its contacts
 * are not a mixture of pins and sockets.
 */
const housings: ValidationRule = {
  id: "housings",
  run({ doc, t, byTable }) {
    const issues: Issue[] = [];
    for (const table of doc.tables) {
      if (table.kind !== "table") continue;
      const name = byTable.get(table.id)?.owner || table.title || t("validate.nodeUnnamed");
      const target = { type: "table", id: table.id } as const;

      const cavities = table.housing ? housingCavities(doc, table.housing) : undefined;
      if (table.housing && cavities !== undefined && table.rows.length !== cavities) {
        const over = table.rows.length > cavities;
        issues.push({
          rule: "housings",
          severity: over ? "error" : "warning",
          message: t(over ? "validate.cavitiesOver" : "validate.cavitiesUnder", {
            name,
            rows: table.rows.length,
            housing: table.housing,
            n: cavities,
          }),
          target,
        });
      }

      const { pins, sockets } = contactGenders(doc, table);
      if (pins && sockets) {
        issues.push({
          rule: "housings",
          severity: "warning",
          message: t("validate.pinsAndSockets", { name }),
          target,
        });
      }
    }
    return issues;
  },
};

/**
 * What a cavity table says against the connector type it has: pins the
 * connector does not have, pins that are missing, and two mated halves that do
 * not go into each other, the way they are keyed included.
 */
const connectorTypes: ValidationRule = {
  id: "connector-type",
  run({ doc, t, tables }) {
    const issues: Issue[] = [];
    const add = (severity: Issue["severity"], message: string, target: Issue["target"]): void =>
      void issues.push({ rule: "connector-type", severity, message, ...(target ? { target } : {}) });

    for (const { table, owner } of tables) {
      const target = { type: "table", id: table.id } as const;
      const id = table.connector?.type;
      const type = connectorType(id);
      if (!type) {
        if (id) add("warning", t("validate.typeUnknown", { name: owner, type: id }), target);
        continue;
      }
      const { extra, missing } = pinsAgainst(table, type);
      const params = { name: owner, type: type.name };
      if (extra.length) add("error", t("validate.typeExtra", { ...params, pins: extra.join(", ") }), target);
      if (missing.length)
        add("warning", t("validate.typeMissing", { ...params, pins: missing.join(", ") }), target);
    }

    for (const node of doc.nodes) {
      const other = node.mate ? findNode(doc, node.mate) : undefined;
      // each pair once
      if (!other || node.id > other.id) continue;
      const a = connectorType(tableForNode(doc, node.id)?.connector?.type);
      const b = connectorType(tableForNode(doc, other.id)?.connector?.type);
      if (!a || !b || a.mates === b.id) continue;
      const names = { a: node.name, b: other.name };
      const target = { type: "node", id: node.id } as const;
      if (a.key && b.key && a.name === b.name && a.half !== b.half) {
        add("error", t("validate.typeKeys", { ...names, keyA: a.key, keyB: b.key }), target);
      } else add("error", t("validate.typeMates", { ...names, partA: a.part, partB: b.part }), target);
    }
    return issues;
  },
};

/** Two mated connectors, which have to be on the same net pin by pin. */
const mates: ValidationRule = {
  id: "mates",
  run({ doc, t }) {
    return checkMates(doc).flatMap(({ wrong }) =>
      wrong.map(({ pin, sides: [a, b] }): Issue => {
        const has = (side: typeof a): string => side.nets.join(" + ") || t("mate.noNet");
        const absent = [a, b].find((side) => !side.rows.length);
        const there = absent === a ? b : a;
        return {
          rule: "mates",
          severity: "error",
          message: absent
            ? t("validate.matePinMissing", { a: there.node.name, b: absent.node.name, pin, net: has(there) })
            : t("validate.matePin", { a: a.node.name, b: b.node.name, pin, netA: has(a), netB: has(b) }),
          target: { type: "node", id: there.node.id },
        };
      }),
    );
  },
};

/** Connectors plugged into a module, against the net it needs on each pin. */
const modules: ValidationRule = {
  id: "modules",
  run({ doc, t }) {
    return checkModules(doc).flatMap((check): Issue[] => {
      const names = { name: check.node.name, module: check.module.name };
      const target = { type: "node", id: check.node.id } as const;
      const issue = (severity: Issue["severity"], message: string): Issue => ({
        rule: "modules",
        severity,
        message,
        target,
      });
      const missing = check.pins.filter((p) => p.verdict === "missing").map((p) => p.pin);
      return [
        ...(check.wrongType ? [issue("error", t("validate.moduleType", names))] : []),
        ...check.pins
          .filter((p) => p.verdict === "different")
          .map((pin) =>
            issue(
              "error",
              t(pin.has.length ? "validate.modulePin" : "validate.moduleNoNet", {
                ...names,
                pin: pin.pin,
                need: pin.need,
                has: hasText(doc, pin),
              }),
            ),
          ),
        ...(missing.length
          ? [issue("warning", t("validate.moduleMissing", { ...names, pins: missing.join(", ") }))]
          : []),
      ];
    });
  },
};

/**
 * Nets whose type is not known, one warning for each. Where a module pin takes a
 * type and cannot check the net, the same warning says so and goes there.
 */
const netTypes: ValidationRule = {
  id: "net-types",
  run({ doc, t }) {
    interface Untyped {
      name: string;
      listed: boolean;
      where: Set<string>;
      node?: string;
    }
    const found = new Map<string, Untyped>(
      netsWithoutType(doc).map(({ name }) => [netKey(name), { name, listed: true, where: new Set() }]),
    );
    for (const { node, module, pins } of checkModules(doc)) {
      for (const name of pins.filter((p) => p.verdict === "untyped").flatMap((p) => p.has)) {
        if (typeOf(doc, name)) continue;
        // a module pin can be on a net that only the tables name
        const net = found.get(netKey(name)) ?? { name, listed: false, where: new Set<string>() };
        found.set(netKey(name), net);
        net.where.add(`${node.name} (${module.name})`);
        net.node ??= node.id;
      }
    }
    return [...found.values()].map(({ name, listed, where, node }): Issue => ({
      rule: "net-types",
      severity: "warning",
      message: where.size
        ? t("validate.netUntypedModule", { net: name, list: [...where].join(", ") })
        : t("validate.netUntyped", { net: name }),
      ...(node ? { target: { type: "node" as const, id: node } } : {}),
      ...(listed ? { net: name } : {}),
    }));
  },
};

export const builtinRules: ValidationRule[] = [
  noteReferences,
  duplicateTables,
  duplicateCavities,
  crossReferences,
  wireEnds,
  nets,
  netTypes,
  cables,
  wireRouting,
  wireLengths,
  sheetWireList,
  scaleLoops,
  jointCavities,
  housings,
  connectorTypes,
  mates,
  modules,
  drawingHygiene,
];

/* ---------------- extensible registry ---------------- */

const extraRules = new LayeredRegistry<ValidationRule>();

/** Adds a validation rule (plugin API). Returns the function that removes it. */
export function registerRule(rule: ValidationRule): () => void {
  return extraRules.register(rule.id, rule);
}

export function allRules(): ValidationRule[] {
  return [...builtinRules, ...extraRules.values()];
}

/** Runs every rule. A faulty rule must never stop the others. */
export function validateDoc(doc: HarnessDoc, t: Translate): Issue[] {
  const tables = cavityTables(doc);
  const byOwner = new Map<string, CavityTable>();
  for (const ct of tables) if (!byOwner.has(ct.owner)) byOwner.set(ct.owner, ct);
  const routes = routeWires(doc);
  const cables = cableStates(doc, routes);
  const jointed = new Set<string>();
  for (const route of routes) {
    if (route.jointed) jointed.add(wireKey(route.wire.from, route.wire.to));
  }
  const byTable = new Map(tables.map((ct) => [ct.table.id, ct]));
  const ctx: ValidationContext = { doc, t, tables, byOwner, byTable, jointed, routes, cables };

  const issues: Issue[] = [];
  for (const rule of allRules()) {
    try {
      issues.push(...rule.run(ctx));
    } catch (err) {
      console.error(`[harness] validation rule "${rule.id}" threw`, err);
    }
  }
  // errors first, then warnings, keeping the order they were found in
  return issues.sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning"));
}
