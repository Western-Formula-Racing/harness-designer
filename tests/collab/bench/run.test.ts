import { expect, it } from "vitest";
import { cloneDoc, findTable } from "@/core/doc";
import type { Client, Driver, Project } from "./driver";
import { play, type Step } from "./run";
import { lock } from "./standins";

/*
 * What the player sees by watching the windows, before the oracle is asked. Each story
 * is the honest stand-in with one thing about it changed.
 */

type Change = (project: Project) => Partial<Project>;

/** The object with some of its functions replaced; the others still see their own `this`. */
const over = <T extends object>(object: T, more: Partial<T>): T =>
  new Proxy(object, {
    get: (own, key) => {
      if (key in more) return more[key as keyof T];
      const value = own[key as keyof T];
      return typeof value === "function" ? (value.bind(own) as unknown) : value;
    },
  });

const changed = (change: Change): Driver => ({
  ...lock,
  start: async (doc) => {
    const project = await lock.start(doc);
    return over(project, change(project));
  },
});

/** Every window opened through this has some of its functions replaced. */
const windows =
  (more: (client: Client, number: number) => Partial<Client>): Change =>
  (project) => {
    const inner = new Map<Client, Client>();
    return {
      join: async () => {
        const client = await project.join();
        const outer = over(client, more(client, inner.size));
        inner.set(outer, client);
        return outer;
      },
      deliver: (client, way) => project.deliver(inner.get(client)!, way),
    };
  };

const WIRE: Step[] = [
  { do: "open", by: 0, op: "colour a wire", seed: 1 },
  { do: "commit", by: 0 },
];

const wrongWith = async (change: Change, steps: Step[] = WIRE): Promise<string> =>
  (await play(changed(change), { drawing: "everything", clients: 2, steps })).wrong.join("\n");

it("has nothing against the stand-in when nothing is changed", async () => {
  expect(await wrongWith(() => ({}))).toBe("");
  expect(await wrongWith(windows(() => ({})))).toBe("");
});

it("sees that something threw, and where", async () => {
  const wrong = await wrongWith(
    windows(() => ({
      edit: () => {
        throw new Error("no such row");
      },
    })),
  );
  expect(wrong).toMatch(/"commit".* threw .*no such row/);
});

it("sees an undo that says it did nothing and changes the drawing", async () => {
  const change = windows((client) => ({
    undo: () => {
      client.doc().meta.title = "?";
      return { did: "nothing" };
    },
  }));
  expect(await wrongWith(change, [...WIRE, { do: "undo", by: 0 }])).toMatch(/undo said it did nothing/);
});

/** Lets the first window's messages arrive with something done to its drawing as they do. */
const meddling =
  (meddle: (client: Client) => void): Change =>
  (project) => {
    let first: Client | undefined;
    let done = false;
    return {
      join: async () => {
        const client = await project.join();
        first ??= client;
        return client;
      },
      deliver: async (client, way) => {
        if (client === first && way === "down" && !done) {
          done = true;
          meddle(client);
        }
        return project.deliver(client, way);
      },
    };
  };

it("sees a row that became another array under an open editor", async () => {
  const change = meddling((client) => {
    const table = findTable(client.doc(), "tECU")!;
    table.rows[0] = [...table.rows[0]!];
  });
  expect(await wrongWith(change)).toMatch(/row .* is another object after a message/);
});

it("sees a document that was replaced", async () => {
  let given = 0;
  const change = windows((client) => ({ doc: () => (++given > 8 ? cloneDoc(client.doc()) : client.doc()) }));
  expect(await wrongWith(change)).toMatch(/the document was replaced while it was open/);
});

it("sees a drawing that never comes to rest", async () => {
  expect(await wrongWith(() => ({ deliver: () => true }))).toMatch(/still sending after/);
});

it("sees edits sent long after everybody stopped", async () => {
  let time = 0;
  const change: Change = (project) => ({
    tick: (ms) => void (time += ms),
    sent: () => project.sent() + (time > 100_000 ? 1 : 0),
  });
  expect(await wrongWith(change)).toMatch(/1 edits were sent after everybody had stopped/);
});

it("sees a window with another drawing than the server", async () => {
  const change = windows((client, number) => ({
    doc: () => {
      const doc = client.doc();
      if (number === 1) findTable(doc, "tNotes")!.rows[0]![1] = "?";
      return doc;
    },
  }));
  expect(await wrongWith(change)).toMatch(/client 1 sees another drawing than the server has/);
});

it("sees what comes out past a splice being out of date", async () => {
  const change = windows((client, number) => ({
    doc: () => {
      const doc = client.doc();
      if (number === 1) findTable(doc, "tECU")!.beyond = { "0": "nowhere" } as never;
      return doc;
    },
  }));
  expect(await wrongWith(change)).toMatch(/client 1 has other values for where wires come out/);
});
