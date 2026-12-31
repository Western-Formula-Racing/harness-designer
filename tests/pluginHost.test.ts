import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext, PluginSource } from "@/app/context";
import type { HarnessPlugin, PluginAPI, PluginEvents } from "@/plugins/api";

const LIST = "harness.plugins.v1";

/** `localStorage` kept in a map, so the tests can read what was written. */
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
  };
}

let storage: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  // rules, menu entries, symbols, colours and messages live in module-wide
  // registries: a fresh module graph per test keeps them from leaking across
  vi.resetModules();
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  // inline code cannot be imported as a blob URL here, which is also the case
  // under file://: the host then evaluates it directly
  vi.stubGlobal("location", { protocol: "file:" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("@/plugins/bundled");
});

/** A host wired to a real store and real registries, with the interface faked. */
async function setup(builtins: PluginSource[] = []) {
  const { createPluginHost } = await import("@/plugins/host");
  const { Store } = await import("@/core/store");
  const validate = await import("@/core/validate");
  const menu = await import("@/ui/menu");
  const symbols = await import("@/render/connectors");
  const colors = await import("@/core/colors");
  const i18n = await import("@/i18n");

  const { createCommandRegistry } = await import("@/ui/commands");
  const commands = createCommandRegistry();
  const toasts: string[] = [];
  const errors: string[] = [];
  const app = {
    version: "9.9.9",
    t: i18n.t,
    store: new Store(),
    commands,
    exporters: [],
    sidebarSections: [],
    renderer: { contentBBox: () => ({ x: 0, y: 0, w: 200, h: 100 }) },
    toast: {
      show: (message: string) => void toasts.push(message),
      error: (message: string) => void errors.push(message),
    },
    refreshUi: () => undefined,
    refreshProps: () => undefined,
  } as unknown as AppContext;

  const host = createPluginHost({ getApp: () => app, builtins });
  return { host, app, commands, toasts, errors, validate, menu, symbols, colors, i18n };
}

/** Makes a plugin object installable as inline source. */
function source(plugin: unknown, key = (plugin as HarnessPlugin).id): PluginSource {
  const registry = ((globalThis as { __plugins?: Record<string, unknown> }).__plugins ??= {});
  registry[key] = plugin;
  return { kind: "inline", value: `export default globalThis.__plugins[${JSON.stringify(key)}]` };
}

/** One contribution of every revocable kind, plus listeners and cleanups. */
function fullPlugin(log: string[]): HarnessPlugin {
  return {
    id: "acme.full",
    name: "Full",
    version: "2.0.0",
    author: "Acme",
    description: "Everything",
    activate(api) {
      api.commands.register({ id: "acme.cmd", titleKey: "x", run: () => undefined });
      api.menu.contribute(() => [{ header: "acme" }]);
      api.validation.addRule({
        id: "acme.rule",
        run: () => [{ rule: "acme.rule", severity: "warning", message: "acme" }],
      });
      api.exporters.register({ id: "acme.export", labelKey: "x", run: () => undefined });
      api.symbols.registerConnector({ id: "acme.symbol", labelKey: "x", tip: 1, draw: () => undefined });
      api.ui.sidebarSection(() => undefined);
      api.events.on("doc", ({ reason }) => log.push(`doc:${reason}`));
      api.onDispose(() => log.push("first cleanup"));
      api.onDispose(() => log.push("second cleanup"));
    },
    deactivate: () => void log.push("deactivate"),
  };
}

type Env = Awaited<ReturnType<typeof setup>>;

/** What of the full plugin is currently registered, as the application sees it. */
function registered(env: Env) {
  return {
    commands: env.commands.all().map((c) => c.id),
    menu: env.menu.menuContributors().length,
    rules: env.validate.allRules().filter((r) => r.id === "acme.rule").length,
    exporters: env.app.exporters.length,
    symbol: env.symbols.connectorSymbol("acme.symbol") !== undefined,
    sidebar: env.app.sidebarSections.length,
  };
}

const ALL = { commands: ["acme.cmd"], menu: 1, rules: 1, exporters: 1, symbol: true, sidebar: 1 };
const NONE = { commands: [], menu: 0, rules: 0, exporters: 0, symbol: false, sidebar: 0 };

const storedList = () => JSON.parse(storage.data.get(LIST) ?? "[]") as Array<Record<string, unknown>>;

/** Installs a plugin that does nothing but hand its API back. */
async function apiOf(env: Env, id = "acme.api"): Promise<PluginAPI> {
  let api: PluginAPI | undefined;
  await env.host.install(source({ id, name: id, activate: (a: PluginAPI) => void (api = a) }));
  return api as PluginAPI;
}

describe("activating and disabling", () => {
  it("registers the contributions and describes them in the record", async () => {
    const env = await setup();
    const record = await env.host.install(source(fullPlugin([])));

    expect(registered(env)).toEqual(ALL);
    expect(record).toMatchObject({
      id: "acme.full",
      name: "Full",
      version: "2.0.0",
      author: "Acme",
      description: "Everything",
      status: "enabled",
    });
    expect(record.contributions).toEqual(
      ["commands", "menu", "rules", "exporters", "symbols", "sidebar"].map((k) => `plugins.contrib.${k}`),
    );
    expect(env.toasts).toHaveLength(1);
  });

  it("revokes everything on disable, cleanups newest first", async () => {
    const env = await setup();
    const log: string[] = [];
    await env.host.install(source(fullPlugin(log)));
    env.app.store.edit((d) => void d.nodes.push({ id: "n1", x: 0, y: 0, name: "", style: "" } as never));
    expect(log).toEqual(["doc:edit"]);
    log.length = 0;

    await env.host.setEnabled("acme.full", false);
    env.app.store.undo();

    expect(registered(env)).toEqual(NONE);
    expect(log).toEqual(["deactivate", "second cleanup", "first cleanup"]);
    expect(env.host.list()[0]?.status).toBe("disabled");
  });

  it("registers each contribution exactly once when enabled again", async () => {
    const env = await setup();
    const log: string[] = [];
    await env.host.install(source(fullPlugin(log)));
    await env.host.setEnabled("acme.full", false);
    await env.host.setEnabled("acme.full", true);
    // already active: must not stack a second set
    await env.host.setEnabled("acme.full", true);
    log.length = 0;
    env.app.store.select({ type: "node", id: "nothing" });

    expect(registered(env)).toEqual(ALL);
    expect(log).toEqual(["doc:selection"]);
    expect(env.host.list()[0]?.status).toBe("enabled");
  });

  it("lets a plugin revoke one contribution early, once", async () => {
    const env = await setup();
    const api = await apiOf(env);
    const heard: string[] = [];
    const offRule = api.validation.addRule({ id: "acme.rule", run: () => [] });
    const offEvent = api.events.on("selection", () => heard.push("selection"));

    offRule();
    offRule();
    offEvent();
    env.app.store.select({ type: "node", id: "n" });

    expect(registered(env).rules).toBe(0);
    expect(heard).toEqual([]);
  });

  it("goes on revoking when a cleanup or deactivate throws", async () => {
    const env = await setup();
    const boom = () => {
      throw new Error("boom");
    };
    await env.host.install(
      source({
        id: "acme.rude",
        name: "Rude",
        deactivate: boom,
        activate(api: PluginAPI) {
          api.validation.addRule({ id: "acme.rule", run: () => [] });
          api.onDispose(boom);
        },
      }),
    );
    await env.host.setEnabled("acme.rude", false);

    expect(registered(env).rules).toBe(0);
    expect(env.host.list()[0]?.status).toBe("disabled");
  });

  it("tells a plugin the lengths of the wires, and leaves those of a wire it re-points to it", async () => {
    const env = await setup();
    const loads: PluginEvents["load"]["lengths"][] = [];
    const seen: unknown[] = [];
    let api!: PluginAPI;
    await env.host.install(
      source({
        id: "acme.lengths",
        name: "Lengths",
        activate(given: PluginAPI) {
          api = given;
          api.events.on("load", ({ lengths }) => loads.push(lengths));
          api.validation.addRule({
            id: "acme.lengths",
            run({ routes = [] }) {
              for (const { wire, lengthMm, branchMm } of routes)
                seen.push({ to: wire.to, typed: wire.typedMm, lengthMm, branchMm });
              return [];
            },
          });
        },
      } satisfies HarnessPlugin),
    );
    const routes = () => {
      seen.length = 0;
      env.validate.validateDoc(env.app.store.doc, env.i18n.t);
      return [...seen];
    };
    const wired = (heading: string, a: string, b: string) => ({
      nodes: ["A", "B"].map((name, i) => ({ id: name, x: i * 500, y: 0, kind: "connector", name })),
      segments: [{ id: "ab", a: "A", b: "B", len: "1000 mm" }],
      tables: [
        { name: "A", rows: [["1", "B.1", a]] },
        { name: "B", rows: [["1", "A.1", b]] },
      ].map(({ name, rows }) => ({
        id: `t${name}`,
        kind: "table",
        title: name,
        node: name,
        head: ["Cavity", "To", heading],
        rows,
      })),
    });

    env.app.store.load(wired("Notes", "970", "970"));
    env.app.store.load(wired("Length (mm)", "970", "970"));
    expect(loads).toEqual([{ moved: 1, spliced: 0, differ: 0, unclear: 0 }, undefined]);
    expect(routes()).toEqual([{ to: "B.1", typed: 970, lengthMm: 970, branchMm: 1000 }]);

    api.edit((doc) => void (doc.tables[0]!.rows[0]![1] = "B.2"));
    expect(env.app.store.doc.tables[0]!.rows[0]).toEqual(["1", "B.2", "970"]);

    env.app.store.load(wired("Length (mm)", "970", "980"));
    expect(routes()).toEqual([{ to: "B.1", typed: null, lengthMm: null, branchMm: 1000 }]);
  });

  it("contains errors thrown by contributions", async () => {
    const env = await setup();
    const api = await apiOf(env);
    const boom = (): never => {
      throw new Error("boom");
    };
    api.commands.register({ id: "acme.cmd", titleKey: "x", run: boom });
    api.menu.contribute(boom);
    api.validation.addRule({ id: "acme.rule", run: boom });

    expect(() => env.commands.get("acme.cmd")?.run(env.app)).not.toThrow();
    expect(env.menu.menuContributors()[0]?.({} as never)).toEqual([]);
    expect(
      env.validate
        .allRules()
        .find((r) => r.id === "acme.rule")
        ?.run({} as never),
    ).toEqual([]);
  });

  it("removes a removable plugin from the list and revokes it", async () => {
    const env = await setup();
    await env.host.install(source(fullPlugin([])));
    env.host.remove("acme.full");

    expect(registered(env)).toEqual(NONE);
    expect(env.host.list()).toEqual([]);
    expect(storedList()).toEqual([]);
  });

  it("replaces the previous copy when the same id is installed from other code", async () => {
    const env = await setup();
    const log: string[] = [];
    await env.host.install(source(fullPlugin(log)));
    await env.host.install(source(fullPlugin([]), "acme.full.copy"));

    expect(log).toContain("deactivate");
    expect(registered(env)).toEqual(ALL);
    expect(env.host.list()).toHaveLength(1);
  });
});

it("does not run a stored plugin whose id a built-in has taken", async () => {
  const stored = await setup();
  const ran: string[] = [];
  const named = (name: string) => ({ id: "acme.same", name, activate: () => void ran.push(name) });
  await stored.host.install(source(named("user"), "user.copy"));
  ran.length = 0;

  vi.resetModules();
  const next = await setup([source(named("builtin"), "builtin.copy")]);
  await next.host.loadAll();
  expect(ran).toEqual(["builtin"]);
  expect(next.host.list().map((p) => p.name)).toEqual(["builtin"]);
});

describe("failures", () => {
  it("revokes what a throwing activate had registered and leaves others running", async () => {
    const env = await setup();
    await env.host.install(source(fullPlugin([])));
    const cleaned: string[] = [];
    const record = await env.host.install(
      source({
        id: "acme.broken",
        name: "Broken",
        // rejects after registering, as an async plugin would
        activate(api: PluginAPI) {
          api.validation.addRule({ id: "broken.rule", run: () => [] });
          api.onDispose(() => cleaned.push("cleanup"));
          return Promise.reject(new Error("boom"));
        },
      }),
    );

    expect(record).toMatchObject({ status: "failed", error: "boom" });
    expect(cleaned).toEqual(["cleanup"]);
    expect(env.validate.allRules().map((r) => r.id)).not.toContain("broken.rule");
    expect(registered(env)).toEqual(ALL);
    expect(env.errors).toHaveLength(1);
    expect(storedList().map((p) => [p["id"], p["enabled"]])).toEqual([
      ["acme.full", true],
      ["acme.broken", true],
    ]);
  });

  it("retries a failed plugin when it is enabled again", async () => {
    const env = await setup();
    let attempts = 0;
    await env.host.install(
      source({
        id: "acme.flaky",
        name: "Flaky",
        activate() {
          attempts += 1;
          if (attempts === 1) throw new Error("not yet");
        },
      }),
    );
    await env.host.setEnabled("acme.flaky", true);

    expect(env.host.list()[0]).toMatchObject({ status: "enabled" });
    expect(env.host.list()[0]?.error).toBeUndefined();
  });

  it.each([
    ["a module without a usable default export", "export default { name: 'no id' }"],
    ["code that does not parse", "export default {"],
  ])("marks %s as failed", async (_label, code) => {
    const env = await setup();
    const record = await env.host.install({ kind: "inline", value: code });

    expect(record.status).toBe("failed");
    expect(record.error).toBeTruthy();
    expect(env.errors).toHaveLength(1);
  });

  it("does not evaluate inline code outside file:// when the import fails", async () => {
    vi.stubGlobal("location", { protocol: "https:" });
    const env = await setup();
    const record = await env.host.install(source(fullPlugin([])));

    expect(record.status).toBe("failed");
    expect(registered(env)).toEqual(NONE);
  });
});

describe("storage", () => {
  it("keeps each plugin's values under its own prefix", async () => {
    const env = await setup();
    const one = await apiOf(env, "acme.one");
    const two = await apiOf(env, "acme.two");

    one.storage.set("key", { n: 1 });
    two.storage.set("key", 2);

    expect(storage.data.get("harness.plugin.acme.one.key")).toBe('{"n":1}');
    expect(storage.data.get("harness.plugin.acme.two.key")).toBe("2");
    expect(one.storage.get("key", null)).toEqual({ n: 1 });
    one.storage.remove("key");
    expect(one.storage.get("key", "gone")).toBe("gone");
    expect(two.storage.get("key", 0)).toBe(2);
  });

  it("returns the fallback for a value that is not JSON", async () => {
    const env = await setup();
    const api = await apiOf(env);
    storage.data.set("harness.plugin.acme.api.key", "{oops");

    expect(api.storage.get("key", "fallback")).toBe("fallback");
  });

  it("persists the installed list", async () => {
    const env = await setup();
    const src = source(fullPlugin([]));
    await env.host.install(src);
    await env.host.setEnabled("acme.full", false);

    expect(storedList()).toEqual([
      {
        id: "acme.full",
        name: "Full",
        version: "2.0.0",
        author: "Acme",
        description: "Everything",
        source: src,
        enabled: false,
        contributions: expect.arrayContaining(["plugins.contrib.rules"]) as string[],
      },
    ]);
  });

  it("restores the list in a later session, leaving disabled plugins off", async () => {
    const first = await setup();
    await first.host.install(source(fullPlugin([])));
    await first.host.setEnabled("acme.full", false);

    vi.resetModules();
    const env = await setup();
    await env.host.loadAll();

    expect(registered(env)).toEqual(NONE);
    expect(env.host.list()[0]).toMatchObject({ id: "acme.full", name: "Full", status: "disabled" });

    await env.host.setEnabled("acme.full", true);
    expect(registered(env)).toEqual(ALL);
  });

  it.each(["not json", '{"id":"x"}', '[null, {"id":""}, {"id":"x","source":{"kind":"ftp","value":"v"}}]'])(
    "ignores an unreadable list: %s",
    async (raw) => {
      storage.data.set(LIST, raw);
      const env = await setup();
      await env.host.loadAll();

      expect(env.host.list()).toEqual([]);
      expect(storedList()).toEqual([]);
    },
  );
});

describe.each(["web", "standalone"])("bundled plugins, %s build", (build) => {
  const FILES = ["metraggi.js", "connettore-tondo.js"];
  const IDS = ["metraggi", "connettore-tondo"];

  async function load() {
    if (build === "standalone") {
      vi.doMock("@/plugins/bundled", () => import("@/plugins/bundled.standalone"));
      // the sources must come from the bundle: these addresses lead nowhere
      vi.stubGlobal("document", { baseURI: "file:///nowhere/index.html" });
    } else {
      vi.stubGlobal("document", { baseURI: pathToFileURL(resolve("public/index.html")).href });
    }
    const base = (globalThis as unknown as { document: { baseURI: string } }).document.baseURI;
    const builtins = FILES.map((name): PluginSource => ({
      kind: "builtin",
      value: new URL(`plugins/${name}`, base).href,
    }));
    const env = await setup(builtins);
    await env.host.loadAll();
    return env;
  }

  it("activates both", async () => {
    const env = await load();

    expect(env.errors).toEqual([]);
    expect(env.host.list().map((p) => [p.id, p.status])).toEqual(IDS.map((id) => [id, "enabled"]));
    expect(env.commands.all().map((c) => c.id)).toEqual(["metraggi.report"]);
    expect(env.validate.allRules().map((r) => r.id)).toContain("metraggi.missing-length");
    expect(env.symbols.connectorSymbol("round")).toBeDefined();
    expect(env.colors.colorOf("sw")).not.toBeNull();
  });

  it("writes the length table and reports branches without a length", async () => {
    const env = await load();
    env.app.store.load({
      nodes: [
        { id: "n1", x: 0, y: 0 },
        { id: "n2", x: 100, y: 0 },
        { id: "n3", x: 200, y: 0 },
      ],
      segments: [
        { id: "s1", a: "n1", b: "n2", len: "1,2 m" },
        { id: "s2", a: "n2", b: "n3", len: "" },
      ],
    });
    await env.commands.get("metraggi.report")?.run(env.app);
    await env.commands.get("metraggi.report")?.run(env.app);

    const tables = env.app.store.doc.tables;
    expect(tables).toHaveLength(1);
    expect(tables[0]?.kind === "table" && tables[0].rows.map((r) => r[2])).toContain("1200");
    const issues = env.validate.validateDoc(env.app.store.doc, env.i18n.t);
    expect(issues.filter((i) => i.rule === "metraggi.missing-length")).toHaveLength(1);
  });

  it("adds up the branches of the sample, whatever its wires are cut to", async () => {
    const env = await load();
    const { sampleDoc } = await import("@/core/sample");
    const { tableColumns } = await import("@/core/cavity");
    const report = async () => {
      await env.commands.get("metraggi.report")?.run(env.app);
      return env.app.store.doc.tables.find((tb) => tb.id.startsWith("t-metraggi"))?.rows;
    };
    env.app.store.load(sampleDoc(env.i18n.t));
    const { segments } = env.app.store.doc;
    const total = segments.reduce((mm, { len }) => mm + Number(len.replace(" mm", "")), 0);
    const rows = await report();
    expect(rows?.at(-1)?.slice(1, 3)).toEqual([String(segments.length), String(total)]);

    env.app.store.edit((doc) => {
      for (const table of doc.tables) {
        const { length } = tableColumns(table);
        if (table.node && length !== undefined) for (const row of table.rows) row[length] = "";
      }
    });
    expect(await report()).toEqual(rows);
    const issues = env.validate.validateDoc(env.app.store.doc, env.i18n.t);
    expect(issues.filter((i) => i.rule === "metraggi.missing-length")).toEqual([]);
  });

  it.each(["splice", "cansplice"])("takes no length for one on the branch that shows a %s", async (style) => {
    const env = await load();
    env.app.store.load({
      nodes: [
        { id: "n1", x: 0, y: 0 },
        { id: "n2", x: 100, y: 0, kind: "connector", name: "S1", style },
      ],
      segments: [{ id: "s1", a: "n1", b: "n2", len: "0 mm" }],
    });
    const issues = env.validate.validateDoc(env.app.store.doc, env.i18n.t);
    expect(issues.filter((i) => i.rule === "metraggi.missing-length")).toEqual([]);
  });

  it("can only be disabled, not removed, and stays off next session", async () => {
    const env = await load();
    env.host.remove("metraggi");
    await env.host.setEnabled("connettore-tondo", false);

    expect(env.host.list().map((p) => p.status)).toEqual(["disabled", "disabled"]);
    expect(env.commands.all().length).toBe(0);
    expect(env.symbols.connectorSymbol("round")).toBeUndefined();
    expect(env.validate.allRules().map((r) => r.id)).not.toContain("metraggi.missing-length");

    vi.resetModules();
    const next = await load();
    expect(next.host.list().map((p) => p.status)).toEqual(["disabled", "disabled"]);
    expect(next.commands.all().length).toBe(0);
  });
});

describe("contributions sharing an id", () => {
  /** Registers a command, a rule and a symbol, all marked with the plugin's own id. */
  const claiming = (id: string, shared: string): HarnessPlugin => ({
    id,
    name: id,
    activate(api) {
      api.commands.register({ id: shared, titleKey: id, run: () => undefined });
      api.validation.addRule({
        id: shared,
        run: () => [{ rule: shared, severity: "warning", message: id }],
      });
      api.symbols.registerConnector({ id: shared, labelKey: id, tip: 1, draw: () => undefined });
    },
  });

  function owners(env: Env, id: string) {
    return [
      env.commands.get(id)?.titleKey,
      env.validate
        .allRules()
        .filter((r) => r.id === id)
        .map((r) => r.run({} as never)[0]?.message)
        .at(-1),
      env.symbols.connectorSymbol(id)?.labelKey,
    ];
  }

  it("brings back the built-in symbol and command a plugin had replaced", async () => {
    const env = await setup();
    const builtin = env.symbols.connectorSymbol("plug");
    const order = env.symbols.visibleConnectorSymbols().map((s) => s.id);
    const command = { id: "plug", titleKey: "builtin", run: () => undefined };
    env.commands.register(command);

    await env.host.install(source(claiming("acme.one", "plug")));
    expect(env.symbols.connectorSymbol("plug")?.labelKey).toBe("acme.one");
    await env.host.setEnabled("acme.one", false);

    expect(env.symbols.connectorSymbol("plug")).toBe(builtin);
    expect(env.symbols.visibleConnectorSymbols().map((s) => s.id)).toEqual(order);
    expect(env.commands.get("plug")).toBe(command);
  });

  it.each([
    ["the older", "acme.one", "acme.two"],
    ["the newer", "acme.two", "acme.one"],
  ])("keeps the other plugin's when %s is disabled", async (_label, gone, kept) => {
    const env = await setup();
    await env.host.install(source(claiming("acme.one", "shared")));
    await env.host.install(source(claiming("acme.two", "shared")));

    await env.host.setEnabled(gone, false);
    expect(owners(env, "shared")).toEqual([kept, kept, kept]);

    await env.host.setEnabled(kept, false);
    expect(owners(env, "shared")).toEqual([undefined, undefined, undefined]);
  });
});

describe("disabling while activate is running", () => {
  /** A plugin that registers one of everything, but only once told to go on. */
  function slowPlugin(log: string[]) {
    const releases: Array<(error?: Error) => void> = [];
    const apis: PluginAPI[] = [];
    const full = fullPlugin(log);
    const plugin: HarnessPlugin = {
      ...full,
      async activate(api) {
        apis.push(api);
        await new Promise<void>((done, failed) => releases.push((e) => (e ? failed(e) : done())));
        await full.activate(api);
        api.colors.registerName("slowcolour", "#123456");
      },
    };
    return { plugin, releases, apis };
  }

  /** Lets the import finish, so that `activate` is the thing pending. */
  const started = (releases: unknown[], n = 1) => vi.waitFor(() => expect(releases).toHaveLength(n));

  it("ends disabled, with nothing registered", async () => {
    const env = await setup();
    const log: string[] = [];
    const slow = slowPlugin(log);
    const installing = env.host.install(source(slow.plugin));
    await started(slow.releases);

    await env.host.setEnabled(env.host.list()[0]!.id, false);
    slow.releases[0]!();
    const record = await installing;
    env.app.store.select({ type: "node", id: "n" });

    expect(record.status).toBe("disabled");
    expect(record.contributions).toEqual([]);
    expect(registered(env)).toEqual(NONE);
    expect(env.colors.colorOf("slowcolour")).toBeNull();
    // cleanups registered too late still run, and deactivate gets a second go
    expect(log).toEqual(["deactivate", "first cleanup", "second cleanup", "deactivate"]);
    expect(env.toasts).toEqual([]);
  });

  it("ignores a retained api object", async () => {
    const env = await setup();
    const api = await apiOf(env);
    await env.host.setEnabled("acme.api", false);
    const log: string[] = [];
    await fullPlugin(log).activate(api);
    env.app.store.select({ type: "node", id: "n" });

    expect(registered(env)).toEqual(NONE);
    expect(env.host.list()[0]?.contributions).toEqual([]);
    expect(log).toEqual(["first cleanup", "second cleanup"]);
  });

  it("registers only once when enabled again before the first run ends", async () => {
    const env = await setup();
    const slow = slowPlugin([]);
    const installing = env.host.install(source(slow.plugin));
    await started(slow.releases);
    const id = env.host.list()[0]!.id;

    await env.host.setEnabled(id, false);
    const enabling = env.host.setEnabled(id, true);
    await started(slow.releases, 2);
    slow.releases[1]!();
    await enabling;
    slow.releases[0]!();
    await installing;

    expect(registered(env)).toEqual(ALL);
    expect(env.host.list()[0]?.status).toBe("enabled");
  });

  it("stays disabled, not failed, when activate then rejects", async () => {
    const env = await setup();
    const slow = slowPlugin([]);
    const installing = env.host.install(source(slow.plugin));
    await started(slow.releases);

    await env.host.setEnabled(env.host.list()[0]!.id, false);
    slow.releases[0]!(new Error("boom"));

    expect((await installing).status).toBe("disabled");
    expect(env.errors).toEqual([]);
  });

  it("does not run activate when disabled during the import", async () => {
    const env = await setup();
    const slow = slowPlugin([]);
    const installing = env.host.install(source(slow.plugin));

    await env.host.setEnabled(env.host.list()[0]!.id, false);

    expect((await installing).status).toBe("disabled");
    expect(slow.apis).toEqual([]);
  });

  it("does not bring back a plugin removed during the import", async () => {
    const env = await setup();
    const installing = env.host.install(source(fullPlugin([])));

    env.host.remove(env.host.list()[0]!.id);
    await installing;

    expect(env.host.list()).toEqual([]);
    expect(registered(env)).toEqual(NONE);
  });
});

describe("a built-in plugin at a new address", () => {
  const at = (folder: string): PluginSource => ({
    kind: "builtin",
    value: `file:///${folder}/plugins/metraggi.js`,
  });

  async function session(folder: string) {
    vi.resetModules();
    vi.doMock("@/plugins/bundled", () => import("@/plugins/bundled.standalone"));
    const env = await setup([at(folder)]);
    await env.host.loadAll();
    return env;
  }

  it("stays disabled when the application folder moves", async () => {
    const first = await session("old");
    await first.host.setEnabled("metraggi", false);

    const moved = await session("new");

    expect(moved.host.list()).toMatchObject([
      { id: "metraggi", status: "disabled", source: at("new"), name: first.host.list()[0]!.name },
    ]);
    expect(moved.commands.all().length).toBe(0);
    expect(storedList()).toMatchObject([{ id: "metraggi", enabled: false, source: at("new") }]);
  });
});
