import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import {
  PROTOCOL,
  REQUEST_HEADER,
  type Change,
  type ClientMessage,
  type Edit,
  type Json,
  type Key,
  type ProjectState,
  type ProjectSummary,
  type ServerMessage,
} from "../../src/collab/types.ts";
import { startServer, type RunningServer, type ServerOptions } from "../server.ts";
import { OpenSignIn } from "../signin.ts";

/** `node:test` gives back a promise, for tests inside tests. There are none here. */
export function test(name: string, run: () => Promise<void> | void): void {
  void nodeTest(name, { timeout: 110_000 }, run);
}

/**
 * The first of the 50 ports the tests use. Not 7100: a server that is installed here has that one. Another
 * number lets two copies of the tests run at once.
 */
const FIRST_PORT = Number(process.env.HARNESS_TEST_PORTS ?? 7150);

/** One of the 50 ports that are ours. Each test file takes its own few, so that files can run side by side. */
export function testPort(place: number): number {
  return FIRST_PORT + place;
}

export function originsAt(port: number): string[] {
  return [`http://127.0.0.1:${port}`];
}

export async function makeFolder(): Promise<string> {
  return mkdtemp(join(tmpdir(), "harness-server-"));
}

export function dropFolder(folder: string): Promise<void> {
  return rm(folder, { recursive: true, force: true });
}

export function startOpen(
  data: string,
  port: number,
  more: Partial<ServerOptions> = {},
): Promise<RunningServer> {
  return startServer({
    data,
    port,
    origins: originsAt(port),
    signIn: (people) => new OpenSignIn(people),
    ...more,
  });
}

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function until(what: string, test: () => boolean, ms = 10_000): Promise<void> {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) throw new Error(`waited too long for: ${what}`);
    await sleep(2);
  }
}

export interface Reply<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

/** One person with a browser: their cookie or token goes along with everything. */
export class Visitor {
  readonly port: number;
  headers: Record<string, string>;

  constructor(port: number, headers: Record<string, string> = {}) {
    this.port = port;
    this.headers = headers;
  }

  async ask<T = unknown>(method: string, path: string, body?: unknown, headers = {}): Promise<Reply<T>> {
    const answer = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method,
      redirect: "manual",
      headers: {
        ...(method === "GET" ? {} : { [REQUEST_HEADER]: "1", origin: `http://127.0.0.1:${this.port}` }),
        ...this.headers,
        ...headers,
      },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const cookie = answer.headers.get("set-cookie");
    if (cookie) this.headers.cookie = cookie.split(";")[0]!;
    const text = await answer.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // a file, not an answer of the API
    }
    return { status: answer.status, headers: answer.headers, body: parsed as T };
  }

  /** Comes in for the first time and says a name. */
  async introduce(name: string): Promise<this> {
    await this.ask("GET", "/api/v1/me");
    await this.ask("PUT", "/api/v1/me", { name });
    return this;
  }

  async create(name: string, state: [Key, Json][] = [["meta/title", "x"]]): Promise<ProjectSummary> {
    const { status, body } = await this.ask<ProjectSummary>("POST", "/api/v1/projects", { name, state });
    if (status !== 201) throw new Error(`${status} ${JSON.stringify(body)}`);
    return body;
  }

  open(project: string, session?: string): Window {
    return new Window(this, project, session);
  }
}

let counter = 0;
export function newId(what: string): string {
  return `${what}-${process.pid}-${++counter}-${Math.random().toString(36).slice(2)}`;
}

type Of<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

/** One open window, with the simplest browser half there can be: it applies what it hears. */
export class Window {
  readonly visitor: Visitor;
  readonly project: string;
  readonly session: string;
  ws!: WebSocket;
  heard: ServerMessage[] = [];
  state = new Map<Key, Json>();
  edits: Edit[] = [];
  seq = -1;
  epoch = "";
  closed: number | null = null;
  failed = "";

  constructor(visitor: Visitor, project: string, session = newId("s")) {
    this.visitor = visitor;
    this.project = project;
    this.session = session;
  }

  /** Opens the line without saying anything. */
  async connect({
    headers = {},
    autoPong = true,
  }: { headers?: Record<string, string>; autoPong?: boolean } = {}): Promise<this> {
    const { port } = this.visitor;
    this.closed = null;
    this.failed = "";
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/projects/${this.project}`, {
      headers: { origin: `http://127.0.0.1:${port}`, ...this.visitor.headers, ...headers },
      autoPong,
    });
    this.ws = ws;
    ws.on("message", (data) => {
      if (ws === this.ws) this.hear(JSON.parse(String(data)) as ServerMessage);
    });
    let opened = false;
    ws.on("open", () => (opened = true));
    ws.on("error", (error) => {
      if (ws === this.ws) this.failed = error.message;
    });
    ws.on("close", (code) => {
      if (ws === this.ws) this.closed = code;
    });
    await until("an open line", () => opened || this.closed !== null);
    return this;
  }

  say(message: ClientMessage | Record<string, unknown> | string): void {
    this.ws.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  async join(more: Record<string, unknown> = {}): Promise<Of<"joined">> {
    await this.connect();
    const before = this.heard.length;
    this.say({ type: "join", protocol: PROTOCOL, session: this.session, ...more });
    await until(
      "joined",
      () => this.closed !== null || this.heard.slice(before).some((m) => m.type === "joined"),
    );
    const joined = this.heard.slice(before).find((m) => m.type === "joined");
    if (!joined) throw new Error(`not joined: ${JSON.stringify(this.heard.slice(before))} ${this.closed}`);
    return joined;
  }

  /** Comes back holding what it has. */
  rejoin(pending?: string): Promise<Of<"joined">> {
    return this.join({ since: { epoch: this.epoch, seq: this.seq }, pending });
  }

  edit(changes: Change[], more: Record<string, unknown> = {}): string {
    const id = newId("e");
    this.say({ type: "edit", id, base: this.seq, label: "test", changes, ...more });
    return id;
  }

  /** What was answered to an edit. */
  async answer(id: string): Promise<Of<"edit"> | Of<"behind"> | Of<"refused">> {
    const find = (): ServerMessage | undefined =>
      this.heard.find((m) =>
        m.type === "edit" ? m.edit.id === id : (m.type === "behind" || m.type === "refused") && m.id === id,
      );
    await until(`an answer to ${id}`, () => find() !== undefined || this.closed !== null);
    const found = find();
    if (!found)
      throw new Error(`no answer to ${id}: closed ${this.closed} ${JSON.stringify(this.of("closing"))}`);
    return found as Of<"edit">;
  }

  of<T extends ServerMessage["type"]>(type: T): Of<T>[] {
    return this.heard.filter((message): message is Of<T> => message.type === type);
  }

  async hangUp(): Promise<void> {
    this.ws.close();
    await until("a closed line", () => this.closed !== null);
  }

  cut(): void {
    this.ws.terminate();
  }

  private hear(message: ServerMessage): void {
    this.heard.push(message);
    if (message.type === "joined") {
      if (message.state) {
        this.state = new Map(message.state);
        this.edits = [];
        this.seq = message.seq;
      }
      for (const edit of message.edits ?? []) this.apply(edit);
      if (this.seq !== message.seq) throw new Error(`joined at ${message.seq} but holds ${this.seq}`);
      this.epoch = message.epoch;
    } else if (message.type === "edit") {
      this.apply(message.edit);
    }
  }

  private apply(edit: Edit): void {
    if (edit.seq !== this.seq + 1) throw new Error(`edit ${edit.seq} after ${this.seq}`);
    this.seq = edit.seq;
    this.edits.push(edit);
    for (const { key, value } of edit.changes) {
      if (value === undefined) this.state.delete(key);
      else this.state.set(key, value);
    }
  }
}

/** Every edit of a project, by applying them one by one to the drawing it began with. */
export async function wholeList(visitor: Visitor, project: string): Promise<Window> {
  const window = visitor.open(project);
  const { epoch } = await window.join();
  await window.hangUp();
  const { body } = await visitor.ask<ProjectState>("GET", `/api/v1/projects/${project}/state?seq=0`);
  window.state = new Map(body.state);
  window.edits = [];
  window.seq = 0;
  await window.join({ since: { epoch, seq: 0 } });
  await window.hangUp();
  return window;
}

/** Sorted, because only the pieces count and not the order they came in. */
export function sorted(state: Iterable<[Key, Json]>): [Key, Json][] {
  return [...state].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** The real thing: `node main.ts` in a process of its own, which can be killed. */
export class ServerProcess {
  readonly child: ChildProcess;
  output = "";
  exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;

  constructor(env: Record<string, string>, args: string[] = []) {
    this.child = spawn(process.execPath, [fileURLToPath(new URL("../main.ts", import.meta.url)), ...args], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child.stdout!.on("data", (data: Buffer) => (this.output += String(data)));
    this.child.stderr!.on("data", (data: Buffer) => (this.output += String(data)));
    this.child.on("exit", (code, signal) => (this.exit = { code, signal }));
  }

  static async open(data: string, port: number, env: Record<string, string> = {}): Promise<ServerProcess> {
    const server = new ServerProcess({
      HARNESS_AUTH: "open",
      HARNESS_DATA: data,
      HARNESS_PORT: String(port),
      HARNESS_ORIGIN: originsAt(port).join(),
      ...env,
    });
    await until("the server", () => server.output.includes("Listening on") || server.exit !== null);
    if (server.exit) throw new Error(`the server did not start: ${server.output}`);
    return server;
  }

  async kill(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    if (!this.exit) this.child.kill(signal);
    await until("the end of the server", () => this.exit !== null);
  }
}

/** Sends bytes no browser would and gives back what came. */
export function sendRaw(port: number, bytes: string | Buffer, waitMs = 400): Promise<string> {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(bytes));
    let out = "";
    socket.on("data", (data) => (out += data.toString("latin1")));
    socket.on("error", () => undefined);
    socket.on("close", () => done(out));
    setTimeout(() => socket.destroy(), waitMs);
  });
}
