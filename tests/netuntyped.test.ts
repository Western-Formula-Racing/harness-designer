import { describe, expect, it } from "vitest";
import { addSocket, newModule, plugIn } from "@/core/modules";
import { addNet, adoptNets, findNet, renameNet, setNetType } from "@/core/nets";
import { normalizeDoc } from "@/core/normalize";
import type { AppContext } from "@/app/context";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import type { HarnessDoc, Issue } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { makeUntypedSignal } from "@/ui/nets";
import { star } from "./nethelpers";

const t = (key: string, params?: unknown): string => `${key} ${JSON.stringify(params ?? {})}`;
const untyped = (doc: HarnessDoc): Issue[] =>
  validateDoc(doc, t).filter((i) => i.message.startsWith("validate.netUntyped"));
const names = (doc: HarnessDoc): (string | undefined)[] => untyped(doc).map((i) => i.net);

function storeWith(doc: HarnessDoc): Store {
  const store = new Store();
  store.load(doc);
  return store;
}

/** Connector A, wired on BSPD_OK, plugged into a module whose pins take a type. */
function plugged(): HarnessDoc {
  const doc = star({
    A: [{ cav: "1", net: "BSPD_OK", to: "B", pin: "1" }],
    B: [{ cav: "1" }],
  });
  const module = newModule("ECU");
  const socket = addSocket(module, "", 1);
  socket.pins[0]!.type = "PWR_SW";
  doc.modules = [module];
  plugIn(doc, "nA", module.id, socket.id);
  return doc;
}

describe("a net with no type", () => {
  it("is warned about one by one, used or not, without any module", () => {
    const doc = normalizeDoc({ nets: [{ name: "BSPD_OK" }, { name: "GND" }, { name: "X" }] });
    const found = untyped(doc);
    expect(found.map((i) => [i.severity, i.net])).toEqual([
      ["warning", "BSPD_OK"],
      ["warning", "X"],
    ]);
    expect(found[0]!.message).toContain('validate.netUntyped {"net":"BSPD_OK"}');
  });

  it("gets one warning, with the module in it, where a module cannot check it", () => {
    const found = validateDoc(plugged(), t).filter((i) => i.message.includes("BSPD_OK"));
    expect(found.map((i) => i.message)).toEqual([
      'validate.netUntypedModule {"net":"BSPD_OK","list":"A (ECU)"}',
    ]);
    expect(found[0]!.target).toEqual({ type: "node", id: "nA" });
    expect(found[0]!.net).toBe("BSPD_OK");
  });

  it("is still told of by the module when the list does not have it", () => {
    const doc = plugged();
    delete doc.nets;
    expect(untyped(doc).map((i) => [i.message.split(" ")[0], i.net])).toEqual([
      ["validate.netUntypedModule", undefined],
    ]);
  });

  it("follows renaming, choosing a type, undo and redo", () => {
    const store = storeWith(normalizeDoc({ nets: [{ name: "GND" }] }));
    expect(names(store.doc)).toEqual([]);
    store.edit((doc) => void renameNet(doc, "GND", "SPARE"), "net-rename");
    expect(names(store.doc)).toEqual(["SPARE"]);
    store.edit((doc) => setNetType(doc, "SPARE", "GROUND"), "net-type");
    expect(names(store.doc)).toEqual([]);
    store.undo();
    expect(names(store.doc)).toEqual(["SPARE"]);
    store.redo();
    expect(names(store.doc)).toEqual([]);
    store.edit((doc) => setNetType(doc, "SPARE", undefined), "net-type");
    expect(names(store.doc)).toEqual(["SPARE"]);
    expect("type" in findNet(store.doc, "SPARE")!).toBe(false);
  });

  it("can be made and saved as it is", () => {
    const doc = normalizeDoc({});
    addNet(doc, "X");
    const saved = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(saved.nets).toEqual([{ name: "X", color: "", join: "splice" }]);
    expect(names(saved)).toEqual(["X"]);
  });

  it("is told of once names in the tables are taken as nets", () => {
    const doc = star({
      A: [
        { cav: "1", net: "BSPD_OK" },
        { cav: "2", net: "GND" },
      ],
    });
    delete doc.nets;
    expect(names(doc)).toEqual([]);
    adoptNets(doc);
    expect(names(doc)).toEqual(["BSPD_OK"]);
  });

  it("is not in the sample drawing", () => {
    expect(untyped(sampleDoc((key) => key))).toEqual([]);
  });
});

describe("making every untyped net a SIGNAL", () => {
  const ask = async (answer: boolean, count: number) => {
    const list = Array.from({ length: count }, (_, i) => ({ name: `X${i}` }));
    const store = storeWith(normalizeDoc({ nets: [{ name: "GND" }, ...list] }));
    let body = "";
    const app = {
      store,
      get doc() {
        return store.doc;
      },
      t,
      dialogs: {
        confirm: (options: { body: string }) => {
          body = options.body;
          return Promise.resolve(answer);
        },
      },
    } as unknown as AppContext;
    await makeUntypedSignal(app);
    return { store, body };
  };

  it("names them first, and changes nothing without a yes", async () => {
    const { store, body } = await ask(false, 2);
    expect(body).toContain('{"list":"X0, X1"}');
    expect(names(store.doc)).toEqual(["X0", "X1"]);
    expect(store.canUndo).toBe(false);
  });

  it("cuts a long list short, and is one step to undo", async () => {
    const { store, body } = await ask(true, 23);
    expect(body).toContain("dialog.untypedSignal.more");
    expect(body).toContain("X19");
    expect(body).not.toContain("X20");
    expect(body).toContain('\\"n\\":3');
    expect(names(store.doc)).toEqual([]);
    expect("type" in findNet(store.doc, "GND")!).toBe(false);
    store.undo();
    expect(names(store.doc)).toHaveLength(23);
  });
});
