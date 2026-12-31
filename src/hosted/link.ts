/**
 * The connection of one open project: joins, comes back after a break, and
 * notices when the other end has gone quiet without closing.
 */
import {
  LIMITS,
  PROTOCOL,
  type Change,
  type ClientMessage,
  type CloseReason,
  type ServerMessage,
} from "@/collab/types";

type Joined = Extract<ServerMessage, { type: "joined" }>;
type Message<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

export interface LinkEvents {
  /** what this browser holds, for coming back to where it was */
  held(): { since?: { epoch: string; seq: number }; pending?: string };
  joined(message: Joined): void;
  edit(message: Message<"edit">): void;
  behind(message: Message<"behind">): void;
  refused(message: Message<"refused">): void;
  people(message: Message<"people">): void;
  renamed(message: Message<"renamed">): void;
  /** Nothing can be sent. It is trying again by itself. `why` is there when the server has said so. */
  down(why?: CloseReason): void;
  /** it is not trying again */
  ended(why: CloseReason): void;
  /** what was received could not be dealt with. It is not trying again: what is on the screen may be wrong. */
  broke(error: unknown): void;
}

export interface LinkOptions {
  url: string;
  session: string;
  events: LinkEvents;
  /** asked when joining keeps failing: a sign-in that ran out also looks like a server that is away */
  signedOut(): Promise<boolean>;
  open?: (url: string) => WebSocket;
}

/** The server says something every 15 s, so this long without a word means nobody is there. */
const QUIET_MS = 25_000;
/** Joining brings the whole drawing, and nothing is heard while it is on its way. */
const JOIN_MS = 60_000;
/** An edit is answered in well under a second, a very large one takes as long as sending it does. */
const ANSWER_MS = 10_000;
const SLOWEST_BYTES_PER_MS = 50;
const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 10_000;
/** After this many tries in a row it asks whether the sign-in is still good. */
const TRIES_BEFORE_ASKING = 2;

const encoder = new TextEncoder();
const tooLarge = (text: string): boolean =>
  text.length > LIMITS.messageBytes / 3 && encoder.encode(text).length > LIMITS.messageBytes;

/** Reasons that will be the same a moment later. */
const FINAL: ReadonlySet<CloseReason> = new Set(["signed-out", "protocol", "deleted", "no-project"]);

export class Link {
  private socket: WebSocket | null = null;
  private joined = false;
  private stopped = false;
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private answer: ReturnType<typeof setTimeout> | undefined;
  /** the edit an answer is awaited for */
  private asked: string | null = null;
  private place: Extract<ClientMessage, { type: "where" }>["where"] = null;

  constructor(private readonly options: LinkOptions) {}

  start(): void {
    this.connect();
  }

  /** Tries at once instead of waiting: the network came back, or the page is looked at again. */
  hurry(): void {
    if (this.stopped || this.joined) return;
    if (this.retry === undefined) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.drop();
  }

  send(edit: { id: string; base: number; label: string; changes: Change[] }): void {
    const text = JSON.stringify({ type: "edit", ...edit } satisfies ClientMessage);
    if (tooLarge(text)) {
      // the server would end the connection over it, again and again
      queueMicrotask(() => this.options.events.refused({ type: "refused", id: edit.id, why: "too-large" }));
      return;
    }
    this.socket?.send(text);
    clearTimeout(this.answer);
    this.asked = edit.id;
    this.answer = setTimeout(() => this.lost(), ANSWER_MS + text.length / SLOWEST_BYTES_PER_MS);
  }

  private answered(id: string): void {
    if (id !== this.asked) return;
    this.asked = null;
    clearTimeout(this.answer);
  }

  where(where: Extract<ClientMessage, { type: "where" }>["where"]): void {
    this.place = where;
    if (this.joined) this.say({ type: "where", where });
  }

  private say(message: ClientMessage): void {
    this.socket?.send(JSON.stringify(message));
  }

  private connect(): void {
    const socket = (this.options.open ?? ((url) => new WebSocket(url)))(this.options.url);
    this.socket = socket;
    this.listenFor(JOIN_MS);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.say({
        type: "join",
        protocol: PROTOCOL,
        session: this.options.session,
        ...this.options.events.held(),
      });
    };
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      try {
        this.hear(JSON.parse(String(ev.data)) as ServerMessage);
      } catch (error) {
        this.stop();
        this.options.events.broke(error);
      }
    };
    // an error is always followed by a close
    socket.onclose = () => {
      if (this.socket === socket) this.lost();
    };
  }

  private hear(message: ServerMessage): void {
    const { events } = this.options;
    if (this.joined || message.type === "joined") this.listenFor(QUIET_MS);
    switch (message.type) {
      case "joined":
        this.joined = true;
        this.tries = 0;
        events.joined(message);
        // to the server this is a new line, on which nobody has said yet where they are
        if (this.place !== null) this.where(this.place);
        return;
      case "edit":
        this.answered(message.edit.id);
        return events.edit(message);
      case "behind":
        this.answered(message.id);
        return events.behind(message);
      case "refused":
        this.answered(message.id);
        return events.refused(message);
      case "people":
        return events.people(message);
      case "renamed":
        return events.renamed(message);
      case "alive":
        // the server closes a line that says nothing, and in a tab nobody looks at a timer is too slow for it
        return this.where(this.place);
      case "closing":
        if (FINAL.has(message.why)) this.end(message.why);
        else this.lost(message.why);
    }
  }

  private listenFor(ms: number): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.lost(), ms);
  }

  private drop(): void {
    clearTimeout(this.quiet);
    clearTimeout(this.answer);
    this.asked = null;
    const { socket } = this;
    this.socket = null;
    this.joined = false;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
  }

  private end(why: CloseReason): void {
    this.stop();
    this.options.events.ended(why);
  }

  private lost(why?: CloseReason): void {
    if (this.stopped) return;
    this.drop();
    this.options.events.down(why);
    this.tries++;
    if (this.tries > TRIES_BEFORE_ASKING) {
      void this.options.signedOut().then((out) => {
        if (out && !this.stopped && !this.joined) this.end("signed-out");
      });
    }
    const wait = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (this.tries - 1));
    // spread out, so that a server that restarts is not met by everybody in the same instant
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        this.connect();
      },
      wait * (0.7 + Math.random() * 0.6),
    );
  }
}
