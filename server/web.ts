import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import {
  LIMITS,
  REQUEST_HEADER,
  type ApiError,
  type Me,
  type Person,
  type ProjectState,
  type ProjectSummary,
} from "../src/collab/types.ts";
import type { AppFile, AppFiles } from "./app.ts";
import { DamagedError, StorageError } from "./disk.ts";
import { Bucket, type ServerLimits } from "./limits.ts";
import type { Live } from "./live.ts";
import { TooManyPeopleError } from "./people.ts";
import type { Project } from "./project.ts";
import { cameThroughProxy, type NoPass, type Pass, type SignIn } from "./signin.ts";
import { NameTakenError, TooManyError, type Store } from "./store.ts";
import { InvalidError, cleanName, isObject, parseJson, readState } from "./text.ts";

type Code = ApiError["error"]["code"];

const STATUS: Record<Code, number> = {
  "signed-out": 401,
  "not-found": 404,
  "name-taken": 409,
  invalid: 400,
  "too-large": 413,
  "too-many": 429,
  damaged: 409,
  storage: 503,
  forbidden: 403,
};

const NO_PASS: Record<NoPass, Code> = {
  "signed-out": "signed-out",
  forbidden: "forbidden",
  "not-ready": "storage",
};

/** An answer that is not 2xx. */
class Answer extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}

const PROJECT_PATH = /^\/api\/v1\/projects\/([a-z0-9]{10,40})(?:\/(restore|state|versions|copy))?$/;
const SOCKET_PATH = /^\/ws\/v1\/projects\/([a-z0-9]{1,40})$/;
const PAGE_PATH = /^\/(?:p\/[a-z0-9]{1,40})?$/;
const LOOPBACK = /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const HEALTH_MS = 5_000;
/** Whole drawings on their way to somebody. Each can be large, and a slow reader takes its time. */
const DRAWINGS_AT_ONCE = 8;
const DRAWINGS_PER_PERSON = 2;
/** a reader who takes nothing for this long is gone */
const READ_MS = 60_000;

export interface WebOptions {
  store: Store;
  live: Live;
  signIn: SignIn;
  limits: ServerLimits;
  origins: readonly string[];
  app: AppFiles | null;
}

/** Everything that arrives over HTTP, WebSockets up to the moment they are open. */
export class Web {
  private readonly options: WebOptions;
  private readonly hosts: ReadonlySet<string>;
  private readonly origins: ReadonlySet<string>;
  private readonly headers: Record<string, string>;
  private readonly requests = new Map<string, Bucket>();
  private arriving = 0;
  /** who is being sent a drawing, once for each */
  private readonly readers: string[] = [];

  constructor(options: WebOptions) {
    this.options = options;
    this.origins = new Set(options.origins);
    this.hosts = new Set(options.origins.map((origin) => new URL(origin).host));
    const sockets = options.origins.map((origin) => origin.replace(/^http/, "ws")).join(" ");
    this.headers = {
      "content-security-policy": [
        "default-src 'none'",
        // No plugin from an address, a file or pasted code: it could do
        // everything the person who loads it can. The built-in ones are files here.
        "script-src 'self'",
        // the drawing sets `style` on its shapes, and the print page brings its own sheet
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        // older Safari does not count a WebSocket as 'self'
        `connect-src 'self' ${sockets}`,
        "manifest-src 'self'",
        "base-uri 'self'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
      // over plain http browsers ignore it, and complain about it on every page
      ...(options.origins.every((origin) => origin.startsWith("https:"))
        ? { "cross-origin-opener-policy": "same-origin" }
        : {}),
      "cross-origin-resource-policy": "same-origin",
      "permissions-policy": "camera=(), geolocation=(), microphone=()",
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    };
  }

  /** Never throws and never leaves a request without an answer. */
  async request(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.on("error", () => response.destroy());
    for (const [name, value] of Object.entries(this.headers)) response.setHeader(name, value);
    try {
      await this.route(request, response);
    } catch (error) {
      const code = codeOf(error);
      if (!code) console.error("[server] unexpected:", error);
      if (response.headersSent) response.destroy();
      else this.json(request, response, code ? STATUS[code] : 500, { error: { code: code ?? "storage" } });
    }
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [path, query] = splitUrl(request);
    if (path === "/healthz") return this.health(request, response);
    this.checkSource(request);
    const pass = await this.options.signIn.check(request);
    if (typeof pass === "string") throw new Answer(NO_PASS[pass]);
    // not with the files of the app: those are kept, and a cookie is for one person
    if (pass.cookie && (path.startsWith("/api/") || PAGE_PATH.test(path))) {
      response.setHeader("set-cookie", pass.cookie);
    }

    if (!path.startsWith("/api/")) return this.file(request, response, path);
    this.countRequest(pass.known.person);
    const [status, body] = await this.api(request, response, path, query, pass);
    this.json(request, response, status, body);
  }

  /**
   * The page must be ours, and so must the address it was asked at. The second
   * keeps out another website whose name was pointed at this machine.
   */
  private checkSource(request: IncomingMessage): void {
    const { host, origin } = request.headers;
    if (!host || !this.hosts.has(host.toLowerCase())) throw new Answer("forbidden");
    const isGet = request.method === "GET" || request.method === "HEAD";
    if (origin === undefined ? !isGet : !this.origins.has(origin)) throw new Answer("forbidden");
    if (!isGet && request.headers[REQUEST_HEADER] === undefined) throw new Answer("forbidden");
  }

  private countRequest(person: Person): void {
    const { limits } = this.options;
    let bucket = this.requests.get(person.id);
    if (!bucket) {
      if (this.requests.size > 1000)
        for (const [id, one] of this.requests) if (one.full) this.requests.delete(id);
      this.requests.set(person.id, (bucket = new Bucket(limits.requestsAtOnce, limits.requestsPerSecond)));
    }
    if (!bucket.tryTake()) throw new Answer("too-many");
  }

  /* ---------------- the API ---------------- */

  private async api(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    query: URLSearchParams,
    pass: Pass,
  ): Promise<[status: number, body: unknown]> {
    const { store, live } = this.options;
    const { person } = pass.known;
    const method = request.method ?? "";

    if (path === "/api/v1/me") {
      if (method === "GET") return [200, meOf(pass)];
      if (method !== "PUT") throw new Answer("not-found");
      const name = cleanName((await this.body(request, person)).name);
      pass.known = await store.people.rename(pass.known, name);
      live.renamed(pass.known.person);
      return [200, meOf(pass)];
    }

    if (path === "/api/v1/projects") {
      if (method === "GET") return [200, store.list()];
      if (method !== "POST") throw new Answer("not-found");
      const { name, state } = await this.body(request, person);
      return [201, (await store.create(cleanName(name), readState(state), person)).summary()];
    }

    const [, id, action] = PROJECT_PATH.exec(path) ?? [];
    const project = id === undefined ? undefined : store.projects.get(id);
    if (!project) throw new Answer("not-found");
    if (method === "POST" && action === "restore") {
      await store.restore(project);
      return [200, project.summary()];
    }
    if (project.meta.deletedAt !== undefined) throw new Answer("not-found");

    if (method === "PATCH" && !action) {
      await store.rename(project, cleanName((await this.body(request, person)).name), person);
      return [200, project.summary()];
    }
    if (method === "DELETE" && !action) {
      await project.remove(person);
      return [200, project.summary()];
    }
    if (method === "GET" && action === "versions") return [200, await project.versions()];
    if (method === "GET" && action === "state") {
      const { seq, text } = await this.reading(response, person, () =>
        stateAt(project, readSeq(query.get("seq") ?? undefined)),
      );
      const head = JSON.stringify({ name: project.meta.name, seq } satisfies Omit<ProjectState, "state">);
      return [200, new Raw(`${head.slice(0, -1)},"state":${text}}`)];
    }
    if (method === "POST" && action === "copy") {
      return [201, await this.reading(response, person, () => this.copy(request, project, person))];
    }
    throw new Answer("not-found");
  }

  private async copy(request: IncomingMessage, project: Project, person: Person): Promise<ProjectSummary> {
    const { name, seq } = await this.body(request, person);
    const cleaned = cleanName(name);
    const { text } = await stateAt(project, readSeq(seq));
    const pairs = JSON.parse(text) as [string, unknown][];
    const pieces = pairs.map(([key, value]) => ({ key: JSON.stringify(key), value: JSON.stringify(value) }));
    return (await this.options.store.create(cleaned, pieces, person)).summary();
  }

  /** Makes room for one more drawing in memory, until the answer has left it. */
  private async reading<T>(response: ServerResponse, { id }: Person, job: () => Promise<T>): Promise<T> {
    // It hung up before its turn came, and nothing would ever say so again.
    if (response.destroyed) throw new Answer("invalid");
    const { readers } = this;
    const mine = readers.filter((reader) => reader === id).length;
    if (readers.length >= DRAWINGS_AT_ONCE || mine >= DRAWINGS_PER_PERSON) throw new Answer("too-many");
    readers.push(id);
    // hanging up does not stop the work, so the place is free only after both
    let left = 2;
    const done = (): void => void (--left === 0 && readers.splice(readers.indexOf(id), 1));
    response.on("close", done);
    response.setTimeout(READ_MS, () => response.destroy());
    try {
      return await job();
    } finally {
      done();
    }
  }

  private async body(request: IncomingMessage, person: Person): Promise<Record<string, unknown>> {
    const { limits, live } = this.options;
    const said = Number(request.headers["content-length"] ?? 0);
    if (said > LIMITS.messageBytes) throw new Answer("too-large");
    if (this.arriving + live.arrivingBytes + said > limits.arrivingBytesTotal) throw new Answer("too-many");
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of request as AsyncIterable<Buffer>) {
        chunks.push(chunk);
        size += chunk.length;
        this.arriving += chunk.length;
        if (size > LIMITS.messageBytes) throw new Answer("too-large");
      }
    } catch (error) {
      // it hung up in the middle, and nobody is left to read the answer
      throw error instanceof Answer ? error : new Answer("invalid");
    } finally {
      this.arriving -= size;
    }
    if (!live.trySpend(person, size)) throw new Answer("too-many");
    const body = parseJson(Buffer.concat(chunks), limits.jsonParts);
    if (!isObject(body)) throw new InvalidError("not an object");
    return body;
  }

  /* ---------------- the app, health, answers ---------------- */

  private async file(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") throw new Answer("not-found");
    const { app } = this.options;
    const file = PAGE_PATH.test(path) ? await app?.page() : app?.find(path);
    if (!file) throw new Answer("not-found");
    sendFile(request, response, file);
  }

  /** For a watchdog on the same machine. Through the tunnel it does not exist. */
  private async health(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { remoteAddress = "", localAddress } = request.socket;
    // from this machine, at whichever of its addresses the server is
    if (!(LOOPBACK.test(remoteAddress) || remoteAddress === localAddress) || cameThroughProxy(request))
      throw new Answer("not-found");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StorageError("the disk takes too long")), HEALTH_MS);
    });
    try {
      await Promise.race([this.options.store.testDisk(), late]);
      this.json(request, response, 200, { ok: true });
    } catch (error) {
      console.error(`[server] not healthy: ${String(error)}`);
      this.json(request, response, 503, { ok: false });
    } finally {
      clearTimeout(timer);
    }
  }

  private json(request: IncomingMessage, response: ServerResponse, status: number, body: unknown): void {
    const bytes = Buffer.from(body instanceof Raw ? body.text : JSON.stringify(body));
    // the rest of a body nobody reads would be taken for the next request
    if (!request.complete) response.setHeader("connection", "close");
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": bytes.length,
      "cache-control": "no-store",
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  }

  /* ---------------- WebSockets ---------------- */

  async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on("error", () => socket.destroy());
    const { live, signIn } = this.options;
    try {
      const [path] = splitUrl(request);
      const id = SOCKET_PATH.exec(path)?.[1];
      if (id === undefined || request.method !== "GET") throw new Answer("not-found");
      // a browser always says where a WebSocket comes from
      if (request.headers.origin === undefined) throw new Answer("forbidden");
      this.checkSource(request);
      const pass = await signIn.check(request);
      if (typeof pass === "string") throw new Answer(NO_PASS[pass]);
      // without its cookie nobody could be the same person again
      if (pass.cookie) throw new Answer("signed-out");
      if (!live.hasRoom(pass.known.person)) throw new Answer("too-many");
      if (socket.destroyed) return;
      live.accept(request, socket, head, pass, id);
    } catch (error) {
      const code = codeOf(error);
      if (!code) console.error("[server] unexpected:", error);
      const status = code ? STATUS[code] : 500;
      socket.end(`HTTP/1.1 ${status} ${code ?? "error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      // one that does not hang up by itself
      setTimeout(() => socket.destroy(), 1_000).unref();
    }
  }
}

/** Text that is JSON already. */
class Raw {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

function meOf(pass: Pass): Me {
  return { person: pass.known.person, needsName: !pass.known.named };
}

function codeOf(error: unknown): Code | null {
  if (error instanceof Answer) return error.code;
  if (error instanceof InvalidError) return error.large ? "too-large" : "invalid";
  if (error instanceof NameTakenError) return "name-taken";
  if (error instanceof TooManyError || error instanceof TooManyPeopleError) return "too-many";
  if (error instanceof DamagedError) return "damaged";
  if (error instanceof StorageError) return "storage";
  return null;
}

/** By hand: `new URL` throws for some of what can arrive here, and tidies up the rest. */
function splitUrl(request: IncomingMessage): [path: string, query: URLSearchParams] {
  const url = request.url ?? "";
  const cut = url.indexOf("?");
  const path = cut < 0 ? url : url.slice(0, cut);
  if (!path.startsWith("/")) throw new Answer("invalid");
  try {
    return [decodeURIComponent(path), new URLSearchParams(cut < 0 ? "" : url.slice(cut + 1))];
  } catch {
    throw new Answer("invalid");
  }
}

async function stateAt(project: Project, seq: number | undefined): Promise<{ seq: number; text: string }> {
  const found = await project.stateAt(seq);
  if (!found) throw new Answer("not-found");
  return found;
}

function readSeq(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const seq = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(seq) || (seq as number) < 0) throw new InvalidError("not a number of an edit");
  return seq as number;
}

function sendFile(request: IncomingMessage, response: ServerResponse, file: AppFile): void {
  response.setHeader("cache-control", file.cache);
  response.setHeader("etag", file.etag);
  // the tunnel may weaken the tag when it packs the file
  const known = (request.headers["if-none-match"] ?? "")
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""));
  if (known.includes(file.etag)) {
    response.writeHead(304).end();
    return;
  }
  response.writeHead(200, { "content-type": file.type, "content-length": file.bytes.length });
  response.end(request.method === "HEAD" ? undefined : file.bytes);
}
