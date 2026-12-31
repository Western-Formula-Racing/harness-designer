import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { LiveDoc, type Refusal } from "@/collab/livedoc";
import { fromState, toState } from "@/collab/state";
import type { Edit, State } from "@/collab/types";
import { normalizeDoc } from "@/core/normalize";
import { settle } from "@/core/settled";
import { Store, type SharedEdits } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { isDialogOpen } from "@/ui/dialogs";
import { openModule } from "@/ui/moduleWindow";
import { all, closeApp, openApp, pick, press } from "./liveapp";
import { LiveElement, openPage } from "./livedom";

/** The window of a module is open for minutes, on the very copy of the drawing that others change. */

const ANA = { id: "p1", name: "Ana" };
const BEN = { id: "p2", name: "Ben" };

let store: Store;
let app: AppContext;
let live: LiveDoc;
let paused: boolean;
let refusals: Refusal[];
let error: ReturnType<typeof openApp>["error"];

/** Somebody else's edit, worked out on a copy of their own and received here. */
function theirs(mutate: (doc: HarnessDoc) => void): void {
  let sent: Pick<Edit, "id" | "label" | "changes"> | undefined;
  const other = new LiveDoc({
    session: "ben",
    me: BEN,
    state: [...toState(base)],
    seq: live.seq,
    send: (edit) => (sent = edit),
    changed: () => undefined,
    refused: () => undefined,
    status: () => undefined,
  });
  mutate(other.doc);
  settle(other.doc);
  expect(other.commit("theirs")).toEqual({ ok: true, changed: true });
  live.receive({ ...structuredClone(sent!), seq: live.seq + 1, by: BEN, at: 0 });
}
let base: HarnessDoc;

/** What the window builds its tables with. */
const TABLE_PARTS = { createTHead: "thead", createTBody: "tbody", insertRow: "tr", insertCell: "td" };

beforeEach(() => {
  openPage();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal(
    "Option",
    class extends LiveElement {
      constructor(text = "", value = "") {
        super("option");
        this.textContent = text;
        this.value = value;
      }
    },
  );
  for (const [make, tag] of Object.entries(TABLE_PARTS)) {
    Object.assign(LiveElement.prototype, {
      [make](this: LiveElement) {
        const part = new LiveElement(tag);
        this.append(part);
        return part;
      },
    });
  }
  base = normalizeDoc({
    modules: [
      {
        id: "M",
        x: 0,
        y: 0,
        name: "Logger",
        sockets: [
          { id: "k1", name: "J1", type: "", pins: [{ pin: "1" }] },
          { id: "k2", name: "J2", type: "", pins: [{ pin: "1" }] },
        ],
      },
    ],
  });
  settle(base);
  ({ app, store, error } = openApp(base));
  paused = false;
  refusals = [];
  live = new LiveDoc({
    session: "ana",
    me: ANA,
    state: [...toState(base)],
    seq: 1,
    send: () => undefined,
    changed: ({ gone }) => store.changedOutside(gone),
    refused: (refusal) => void refusals.push(refusal),
    status: () => undefined,
  });
  const edits: SharedEdits = {
    commit: (reason, { since, ...how }) => {
      const outcome = live.commit(reason, { since: since ?? live.seq, ...how });
      if (!outcome.ok) refusals.push(outcome.refusal);
      return outcome.ok ? (outcome.changed ? "made" : "nothing") : "refused";
    },
    revert: () => live.revert(),
    undo: () => false,
    redo: () => false,
    canUndo: false,
    canRedo: false,
    get seq() {
      return live.seq;
    },
    get paused() {
      return paused;
    },
  };
  store.share(edits, live.doc);
});
afterEach(() => {
  closeApp();
  for (const make of Object.keys(TABLE_PARTS)) Reflect.deleteProperty(LiveElement.prototype, make);
  vi.unstubAllGlobals();
});

const socketName = (i: number) => all(".module__socketname")[i]!;
const typeIn = (i: number, text: string): void => {
  socketName(i).value = text;
  socketName(i).fire("input");
};
const done = async (): Promise<void> => {
  press(t("module.done"));
  await new Promise((next) => setTimeout(next, 0));
};
const names = (): string[] => live.doc.modules![0]!.sockets.map((s) => s.name);
/** As others have it: what is only in the window is not in there. */
const taken = (): string[] => {
  const state = (live as unknown as { live: State }).live;
  return fromState(state).modules![0]!.sockets.map((s) => s.name);
};

describe("the window of a module", () => {
  it("does not lose what was written in it without a word when others change the same module", async () => {
    openModule(app, "M");
    typeIn(0, "Mine");
    theirs((doc) => void (doc.modules![0]!.sockets[1]!.name = "Theirs"));
    await done();
    expect(refusals.map(({ what, by }) => [what, by?.name])).toEqual([["changed", "Ben"]]);
    expect(taken()).toEqual(["J1", "Theirs"]);
    // it stays, with what was done in it, and is about the drawing as it is now
    expect(error).toHaveBeenCalledWith(t("toast.windowKept"));
    expect(socketName(0).value).toBe("Mine");
    await done();
    expect([isDialogOpen(), refusals.length]).toEqual([false, 1]);
    expect(taken()).toEqual(["Mine", "J2"]);
  });

  it("gives back what the drawing had when the window that stayed is cancelled", async () => {
    openModule(app, "M");
    typeIn(0, "Mine");
    theirs((doc) => void (doc.modules![0]!.sockets[1]!.name = "Theirs"));
    await done();
    press(t("dialog.cancel"));
    await new Promise((next) => setTimeout(next, 0));
    expect([isDialogOpen(), names()]).toEqual([false, ["J1", "Theirs"]]);
  });

  it("goes on writing in the module as it is after others have changed it", async () => {
    openModule(app, "M");
    theirs((doc) => void (doc.modules![0]!.sockets[1]!.name = "Theirs"));
    expect(socketName(1).value).toBe("Theirs");
    typeIn(0, "Mine");
    await done();
    expect(refusals).toHaveLength(1);
    await done();
    expect(taken()).toEqual(["Mine", "Theirs"]);
  });

  it("is taken when others changed something else, with what they changed", async () => {
    openModule(app, "M");
    typeIn(0, "Mine");
    theirs((doc) => void (doc.meta.company = "Theirs"));
    typeIn(1, "Mine too");
    await done();
    expect(refusals).toEqual([]);
    expect([live.doc.meta.company, ...names()]).toEqual(["Theirs", "Mine", "Mine too"]);
  });

  it("says nothing about a change of others when nothing was done in it", async () => {
    openModule(app, "M");
    theirs((doc) => void (doc.modules![0]!.sockets[1]!.name = "Theirs"));
    await done();
    expect([refusals, error.mock.calls]).toEqual([[], []]);
    expect(names()).toEqual(["J1", "Theirs"]);
  });

  it("does not write in a connector that is another one by the time its list is answered", async () => {
    openModule(app, "M");
    all("button")
      .find((el) => el.dataset["key"] === "net:k1:1")!
      .fire("click");
    theirs((doc) => void (doc.modules![0]!.sockets[1]!.name = "Theirs"));
    pick(`○ ${t("module.anyOf", { type: "GROUND" })}`);
    expect(error).toHaveBeenCalledWith(t("toast.drawingChanged"));
    await done();
    expect(live.doc.modules![0]!.sockets[0]!.pins[0]!.type).toBeUndefined();
  });

  it("says so when the module was deleted meanwhile", async () => {
    openModule(app, "M");
    typeIn(0, "Mine");
    theirs((doc) => void delete doc.modules);
    await done();
    expect(refusals.length + error.mock.calls.length).toBe(1);
  });

  it("keeps what was done while the connection is lost, and goes on after it", async () => {
    openModule(app, "M");
    typeIn(0, "Mine");
    paused = true;
    typeIn(0, "Mine too");
    // what cannot be taken is not shown as if it were
    expect(socketName(0).value).toBe("Mine");
    await done();
    expect([isDialogOpen(), taken()]).toEqual([true, ["J1", "J2"]]);
    expect(error.mock.calls).toEqual([[t("toast.windowPaused")], [t("toast.windowPaused")]]);
    paused = false;
    typeIn(1, "Mine three");
    await done();
    expect([isDialogOpen(), taken()]).toEqual([false, ["Mine", "Mine three"]]);
  });

  it("can be used when it was opened during a pause that is over", async () => {
    paused = true;
    openModule(app, "M");
    paused = false;
    typeIn(0, "Mine");
    await done();
    expect(taken()).toEqual(["Mine", "J2"]);
  });
});
