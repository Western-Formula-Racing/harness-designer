import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { LIMITS, PROTOCOL, type ClientMessage, type CloseReason, type Person } from "../src/collab/types.ts";
import { Bucket, type ServerLimits } from "./limits.ts";
import type { People } from "./people.ts";
import { messageText, type JoinMessage, type Member, type Project } from "./project.ts";
import type { Pass } from "./signin.ts";
import { InvalidError, isObject, isPlainText, parseJson, readChanges, valueText } from "./text.ts";

const LONGEST_ID = 100;
const LOOK_MS = 1_000;
const NORMAL = 1000;

/** What one person may use, however many windows they open. */
interface Budget {
  messages: Bucket;
  bytes: Bucket;
  joins: Bucket;
}

/** All open windows. */
export class Live {
  private readonly limits: ServerLimits;
  private readonly people: People;
  private readonly find: (id: string) => Project | undefined;
  private readonly server: WebSocketServer;
  private readonly lines = new Set<Line>();
  private readonly budgets = new Map<string, Budget>();
  private readonly timer: NodeJS.Timeout;

  constructor(options: { limits: ServerLimits; people: People; find: (id: string) => Project | undefined }) {
    this.limits = options.limits;
    this.people = options.people;
    this.find = options.find;
    this.server = new WebSocketServer({
      noServer: true,
      maxPayload: LIMITS.messageBytes,
      // unpacking costs memory for every line, and packs small messages into large ones
      perMessageDeflate: false,
      clientTracking: false,
    });
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  /** Whether one more window of this person fits. */
  hasRoom(person: Person): boolean {
    if (this.lines.size >= this.limits.sockets) return false;
    let mine = 0;
    for (const line of this.lines) if (line.person.id === person.id) mine++;
    return mine < this.limits.socketsPerPerson && this.budget(person).joins.tryTake();
  }

  accept(request: IncomingMessage, socket: Duplex, head: Buffer, pass: Pass, projectId: string): void {
    this.server.handleUpgrade(request, socket, head, (ws) => {
      const line = new Line({
        ws,
        socket,
        pass,
        limits: this.limits,
        people: this.people,
        budget: this.budget(pass.known.person),
        project: () => this.find(projectId),
        closed: () => this.lines.delete(line),
      });
      this.lines.add(line);
    });
  }

  private budget(person: Person): Budget {
    let budget = this.budgets.get(person.id);
    if (!budget) {
      const { limits } = this;
      budget = {
        messages: new Bucket(limits.messagesAtOnce, limits.messagesPerSecond),
        bytes: new Bucket(limits.bytesAtOnce, limits.bytesPerSecond),
        joins: new Bucket(limits.joinsAtOnce, limits.joinsPerSecond),
      };
      this.budgets.set(person.id, budget);
    }
    return budget;
  }

  /** Counts what somebody sends over HTTP as well. False when it is too much. */
  trySpend(person: Person, bytes: number): boolean {
    return this.budget(person).bytes.tryTake(bytes);
  }

  /** Shows somebody's new name in the projects they have open. */
  renamed(person: Person): void {
    for (const line of this.lines) if (line.person.id === person.id) line.joinedProject?.peopleChanged();
  }

  /** What is still arriving, all together. */
  get arrivingBytes(): number {
    let sum = 0;
    for (const line of this.lines) sum += line.arriving;
    return sum;
  }

  private look(): void {
    const now = performance.now();
    for (const line of this.lines) line.look(now);
    // Each line keeps to its own limit. If together they are still too much, the largest goes.
    this.dropLargest((line) => line.waiting, this.limits.waitingBytesTotal);
    this.dropLargest((line) => line.arriving, this.limits.arrivingBytesTotal);
    for (const [id, budget] of this.budgets) {
      if (budget.messages.full && budget.bytes.full && budget.joins.full) this.budgets.delete(id);
    }
  }

  private dropLargest(size: (line: Line) => number, most: number): void {
    const sizes = [...this.lines].map((line) => ({ line, bytes: size(line) }));
    let sum = sizes.reduce((all, { bytes }) => all + bytes, 0);
    if (sum <= most) return;
    sizes.sort((a, b) => b.bytes - a.bytes);
    for (const { line, bytes } of sizes) {
      if (sum <= most) return;
      line.cut();
      sum -= bytes;
    }
  }

  /** Everybody has been told by their project. This is for those who never joined one. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    for (const line of this.lines) line.goodbye("unavailable");
    const until = performance.now() + this.limits.goodbyeMs;
    while (this.lines.size > 0 && performance.now() < until) await sleep(20);
    for (const line of this.lines) line.cut();
  }
}

interface LineOptions {
  ws: WebSocket;
  socket: Duplex;
  pass: Pass;
  limits: ServerLimits;
  people: People;
  budget: Budget;
  project(): Project | undefined;
  closed(): void;
}

/** One WebSocket, which is one open window. */
class Line implements Member {
  session = "";
  color = 0;
  where = "null";
  gone = false;
  closed = false;
  joinedProject: Project | null = null;
  private readonly options: LineOptions;
  private readonly openedAt = performance.now();
  private heardAt = performance.now();
  private aliveAt = performance.now();
  private leavingAt = Infinity;
  /** bytes the socket had read when it was last looked at, and when the last message was complete */
  private readBytes = 0;
  private messageAt = 0;
  private inbox: Buffer[] = [];
  private busy = false;

  constructor(options: LineOptions) {
    this.options = options;
    const { ws } = options;
    ws.on("message", (data, isBinary) => {
      this.messageAt = this.socketBytes;
      this.heardAt = performance.now();
      if (this.gone) return;
      if (isBinary) return this.goodbye("refused");
      this.inbox.push(data);
      void this.work();
    });
    ws.on("pong", () => (this.heardAt = performance.now()));
    // `close` follows, and says all there is to say
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      this.closed = true;
      this.joinedProject?.leave(this);
      options.closed();
    });
  }

  /** as they are called now */
  get person(): Person {
    return this.options.people.now(this.options.pass.known.person);
  }

  private get socketBytes(): number {
    return (this.options.socket as Duplex & { bytesRead?: number }).bytesRead ?? 0;
  }

  /** bytes of a message that is not complete yet, and of those waiting their turn */
  get arriving(): number {
    return this.socketBytes - this.messageAt + this.inbox.reduce((sum, { length }) => sum + length, 0);
  }

  get waiting(): number {
    return this.options.ws.bufferedAmount;
  }

  /* ---------------- what it says ---------------- */

  /** One message at a time, in order. While one is being dealt with the browser is not read any further. */
  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const { ws, budget } = this.options;
    ws.pause();
    try {
      for (let data = this.inbox.shift(); data && !this.gone; data = this.inbox.shift()) {
        // Too much is not refused but slowed down: nothing is lost that way,
        // and a browser that only had a lot to say does not notice.
        const wait = Math.max(budget.messages.take(), budget.bytes.take(data.length));
        if (wait > 0) await sleep(wait);
        if (!this.gone) await this.handle(data);
      }
    } catch (error) {
      if (!(error instanceof InvalidError)) console.error("[server] unexpected:", error);
      this.goodbye("refused");
    } finally {
      this.busy = false;
      this.heardAt = performance.now();
      ws.resume();
    }
  }

  private async handle(data: Buffer): Promise<void> {
    const { limits } = this.options;
    const message = parseJson(data, limits.jsonParts);
    if (!isObject(message)) throw new InvalidError("not a message");
    const type = message.type as ClientMessage["type"];
    if (this.joinedProject === null) {
      if (type !== "join") throw new InvalidError("join comes first");
      return this.join(message);
    }
    if (type === "edit") return this.edit(message, this.joinedProject);
    if (type === "where") return this.moved(message.where, this.joinedProject);
    throw new InvalidError("not a message");
  }

  private async join(message: Record<string, unknown>): Promise<void> {
    // before anything else: another version may mean something else by all the rest
    if (message.protocol !== PROTOCOL) return this.goodbye("protocol");
    const { session, since, pending } = message;
    if (!isPlainText(session, LONGEST_ID) || session === "") throw new InvalidError("not a session");
    if (pending !== undefined && !isPlainText(pending, LONGEST_ID)) throw new InvalidError("not an id");
    const project = this.options.project();
    if (!project) return this.goodbye("no-project");
    this.session = session;
    this.joinedProject = project;
    const join: JoinMessage = { type: "join", protocol: PROTOCOL, session, since: readSince(since), pending };
    await project.join(this, join);
  }

  private async edit(message: Record<string, unknown>, project: Project): Promise<void> {
    const { id, base, label } = message;
    // without an id there is nothing to answer to
    if (!isPlainText(id, LONGEST_ID) || id === "") throw new InvalidError("not an id");
    try {
      if (!isCount(base)) throw new InvalidError("not a number");
      if (!isPlainText(label, LIMITS.labelLength)) throw new InvalidError("not a label");
      await project.edit(this, { id, base, label, changes: readChanges(message.changes) });
    } catch (error) {
      if (!(error instanceof InvalidError)) throw error;
      this.send(messageText({ type: "refused", id, why: error.large ? "too-large" : "invalid" }));
    }
  }

  private moved(where: unknown, project: Project): void {
    let text: string;
    try {
      text = valueText(where ?? null);
    } catch {
      // Only decoration. What cannot be passed on is left out, it is no reason to stop somebody's work.
      return;
    }
    if (Buffer.byteLength(text) > LIMITS.whereBytes || text === this.where) return;
    this.where = text;
    project.peopleChanged();
  }

  /* ---------------- what it hears ---------------- */

  send(text: string | Buffer): void {
    const { ws, limits } = this.options;
    if (this.closed || ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > limits.waitingBytes) return this.cut();
    ws.send(text, { binary: false });
  }

  goodbye(why: CloseReason): void {
    if (this.gone) return;
    this.gone = true;
    this.inbox = [];
    this.send(messageText({ type: "closing", why }));
    this.options.ws.close(NORMAL, why);
    this.leavingAt = performance.now();
  }

  replaced(): void {
    this.gone = true;
    this.cut();
  }

  /** Without a word: it does not listen, or takes too much. It comes back and goes on where it was. */
  cut(): void {
    this.inbox = [];
    this.options.ws.terminate();
  }

  /** Once a second. */
  look(now: number): void {
    const { limits, pass, ws } = this.options;
    if (now - this.leavingAt > limits.goodbyeMs) return this.cut();
    if (this.gone) return;
    if (Date.now() >= pass.until || !pass.welcome()) return this.goodbye("signed-out");
    if (!this.joinedProject && !this.busy && now - this.openedAt > limits.joinMs)
      return this.goodbye("refused");
    // a large message on a slow line says nothing until it is complete, but it does arrive
    if (this.socketBytes !== this.readBytes || this.busy) this.heardAt = now;
    this.readBytes = this.socketBytes;
    if (now - this.heardAt > limits.silentMs) return this.cut();
    if (now - this.aliveAt >= limits.aliveMs) {
      this.aliveAt = now;
      this.send(messageText({ type: "alive" }));
      // every browser answers this by itself
      ws.ping();
    }
  }
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function readSince(since: unknown): JoinMessage["since"] {
  if (since === undefined || since === null) return undefined;
  if (!isObject(since) || !isPlainText(since.epoch, LONGEST_ID) || !isCount(since.seq)) {
    throw new InvalidError("not a number of an edit");
  }
  return { epoch: since.epoch, seq: since.seq };
}
