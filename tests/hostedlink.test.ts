import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS, type ServerMessage } from "@/collab/types";
import { Link, type LinkEvents } from "@/hosted/link";

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Record<string, unknown>[] = [];
  closed = false;
  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(): void {
    this.closed = true;
  }
  hear(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const ANA = { id: "p1", name: "Ana" };
const joined = (seq = 0): ServerMessage => ({
  type: "joined",
  you: ANA,
  project: { id: "x", name: "Car" },
  epoch: "e",
  seq,
  state: [],
  people: [],
});
const edit = (id: string, seq = 1): ServerMessage => ({
  type: "edit",
  edit: { seq, id, by: ANA, at: 0, label: "edit", changes: [] },
});

function setup(signedOut = false) {
  const sockets: FakeSocket[] = [];
  const said: string[] = [];
  const note =
    (name: string) =>
    (message?: unknown): void =>
      void said.push(typeof message === "string" ? `${name} ${message}` : name);
  const events: LinkEvents = {
    held: () => ({ since: { epoch: "e", seq: 7 }, pending: "mine" }),
    joined: note("joined"),
    edit: note("edit"),
    behind: note("behind"),
    refused: note("refused"),
    people: note("people"),
    renamed: note("renamed"),
    down: note("down"),
    ended: note("ended"),
    broke: note("broke"),
  };
  const link = new Link({
    url: "ws://x",
    session: "s",
    events,
    signedOut: () => Promise.resolve(signedOut),
    open: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  link.start();
  const last = (): FakeSocket => sockets.at(-1)!;
  const join = (): void => {
    last().onopen?.();
    last().hear(joined());
  };
  return { link, sockets, said, last, join, events };
}

describe("the connection of an open project", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("joins with what this browser already holds, first of all", () => {
    const { last } = setup();
    last().onopen?.();
    expect(last().sent).toEqual([
      { type: "join", protocol: 1, session: "s", since: { epoch: "e", seq: 7 }, pending: "mine" },
    ]);
  });

  it("notices a server that has gone quiet without closing, and comes back", () => {
    const { sockets, said, join } = setup();
    join();
    vi.advanceTimersByTime(24_000);
    sockets[0]!.hear({ type: "alive" });
    vi.advanceTimersByTime(24_000);
    expect(said).toEqual(["joined"]);
    vi.advanceTimersByTime(2_000);
    expect(said).toEqual(["joined", "down"]);
    expect(sockets[0]!.closed).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
  });

  it("gives a large drawing time to arrive", () => {
    const { last, said } = setup();
    last().onopen?.();
    vi.advanceTimersByTime(50_000);
    expect(said).toEqual([]);
    last().hear(joined());
    expect(said).toEqual(["joined"]);
  });

  it("does not wait for ever for the answer to an edit, and takes only that answer for one", () => {
    const { link, sockets, said, join } = setup();
    join();
    link.send({ id: "mine", base: 0, label: "edit", changes: [] });
    vi.advanceTimersByTime(6_000);
    sockets[0]!.hear(edit("somebody else's"));
    vi.advanceTimersByTime(6_000);
    expect(said).toEqual(["joined", "edit", "down"]);
  });

  it("stops waiting once the edit has come back", () => {
    const { link, sockets, said, join } = setup();
    join();
    link.send({ id: "mine", base: 0, label: "edit", changes: [] });
    sockets[0]!.hear(edit("mine"));
    vi.advanceTimersByTime(15_000);
    expect(said).toEqual(["joined", "edit"]);
  });

  it("waits longer after every failed try, but tries at once when told to", () => {
    const { link, sockets, last } = setup();
    const opened: number[] = [];
    for (let i = 0; i < 6; i++) {
      last().onclose?.();
      const before = sockets.length;
      let waited = 0;
      while (sockets.length === before) {
        vi.advanceTimersByTime(50);
        waited += 50;
      }
      opened.push(waited);
    }
    expect(opened[0]).toBeLessThan(1_000);
    expect(opened[5]).toBeGreaterThan(5_000);
    expect(Math.max(...opened)).toBeLessThanOrEqual(13_000);

    last().onclose?.();
    const before = sockets.length;
    link.hurry();
    link.hurry();
    expect(sockets).toHaveLength(before + 1);
    vi.advanceTimersByTime(20_000);
    expect(sockets).toHaveLength(before + 1);
  });

  it("does not come back when that is of no use", () => {
    const { sockets, said, join } = setup();
    join();
    sockets[0]!.hear({ type: "closing", why: "deleted" });
    vi.advanceTimersByTime(60_000);
    expect(said).toEqual(["joined", "ended deleted"]);
    expect(sockets).toHaveLength(1);
  });

  it("comes back to a server that was only restarting", () => {
    const { sockets, said, join } = setup();
    join();
    sockets[0]!.hear({ type: "closing", why: "unavailable" });
    vi.advanceTimersByTime(1_000);
    // what the server said is passed on: it is there, and cannot save
    expect(said).toEqual(["joined", "down unavailable"]);
    expect(sockets).toHaveLength(2);
  });

  it("finds out that the sign-in ran out, which only looks like a server that is away", async () => {
    const { said, last } = setup(true);
    for (let i = 0; i < 3; i++) {
      last().onclose?.();
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(said.at(-1)).toBe("ended signed-out");
  });

  it("answers the server's sign of life, so that the line is not silent in this direction", () => {
    const { link, last, join } = setup();
    last().hear({ type: "alive" });
    expect(last().sent).toEqual([]);
    join();
    link.where({ view: "board" });
    last().sent.length = 0;
    last().hear({ type: "alive" });
    expect(last().sent).toEqual([{ type: "where", where: { view: "board" } }]);
  });

  it("refuses an edit larger than the server takes, instead of losing the connection over it", async () => {
    const { link, said, last, join } = setup();
    join();
    last().sent.length = 0;
    const send = (id: string, value: string): void =>
      link.send({ id, base: 0, label: "x", changes: [{ key: "k", value }] });
    send("wide", "漢".repeat(LIMITS.messageBytes / 3));
    await Promise.resolve();
    expect(last().sent).toEqual([]);
    expect(said).toEqual(["joined", "refused"]);
    send("fits", "a".repeat(LIMITS.messageBytes / 2));
    expect(last().sent).toHaveLength(1);
  });

  it("stops when something it received could not be dealt with, instead of going on with a wrong drawing", () => {
    const { sockets, said, last, join, events } = setup();
    join();
    events.edit = () => {
      throw new Error("a gap");
    };
    last().hear(edit("other"));
    vi.advanceTimersByTime(600_000);
    expect(said).toEqual(["joined", "broke"]);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBe(true);
  });

  it("says nothing more once it is stopped", () => {
    const { link, sockets, said, join } = setup();
    join();
    link.stop();
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(60_000);
    expect(said).toEqual(["joined"]);
    expect(sockets).toHaveLength(1);
  });
});

it("says again where the pointer is on a new line, and nothing when it is nowhere", async () => {
  vi.useFakeTimers();
  try {
    const { link, last, join } = setup();
    const places = (): unknown[] =>
      last()
        .sent.filter(({ type }) => type === "where")
        .map(({ where }) => where);
    join();
    expect(places()).toEqual([]);
    link.where(1);
    last().onclose?.();
    // moved while there was no line
    link.where(2);
    await vi.advanceTimersByTimeAsync(2000);
    join();
    expect(places()).toEqual([2]);
    link.where(null);
    last().onclose?.();
    await vi.advanceTimersByTimeAsync(2000);
    join();
    expect(places()).toEqual([]);
    link.stop();
  } finally {
    vi.useRealTimers();
  }
});
