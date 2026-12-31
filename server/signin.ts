import { createPublicKey, randomBytes, verify, type JsonWebKeyInput, type KeyObject } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { readFile, stat } from "node:fs/promises";
import type { Known, People } from "./people.ts";

/** Somebody who may come in, and until when. */
export interface Pass {
  known: Known;
  /** ms, Infinity when it does not end */
  until: number;
  /** false as soon as they are taken off the list */
  welcome(): boolean;
  /** to be set in the browser with the answer */
  cookie?: string;
}

/** `signed-out`: sign in again. `forbidden`: signing in again changes nothing. `not-ready`: ask later. */
export type NoPass = "signed-out" | "forbidden" | "not-ready";

export interface SignIn {
  check(request: IncomingMessage): Promise<Pass | NoPass>;
  /** before the first request, and to stop what runs on its own */
  start(): Promise<void>;
  stop(): void;
}

/* ---------------- Cloudflare Access ---------------- */

export type SigningKey = JsonWebKeyInput["key"] & { kid: string };
export type KeySource = () => Promise<SigningKey[]>;

const TOKEN_HEADER = "cf-access-jwt-assertion";
const TOKEN = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/;
const LONGEST_TOKEN = 12 * 1024;
/** unknown keys cost anybody nothing to make up, so they may not make the server ask each time */
const ASK_AGAIN_MS = 60_000;
/** a key that was withdrawn must stop working even when nobody shows an unknown one */
const KEYS_OLD_MS = 24 * 3600_000;
/** the clock of a machine without a battery can be a little behind */
const CLOCK_MS = 60_000;

export function teamOrigin(team: string): string {
  return `https://${team}.cloudflareaccess.com`;
}

export function teamKeys(team: string): KeySource {
  return async () => {
    const answer = await fetch(`${teamOrigin(team)}/cdn-cgi/access/certs`, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!answer.ok) throw new Error(`the sign-in keys: ${answer.status}`);
    return ((await answer.json()) as { keys: SigningKey[] }).keys;
  };
}

/** Checks the tokens Cloudflare Access puts on every request. Nothing else in a request is believed. */
export class TokenChecker {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly source: KeySource;
  private keys = new Map<string, KeyObject>();
  private askedAt = -Infinity;
  private asking: Promise<void> | null = null;

  constructor(options: { team: string; audience: string; keys: KeySource }) {
    this.issuer = teamOrigin(options.team);
    this.audience = options.audience;
    this.source = options.keys;
  }

  get ready(): boolean {
    return this.keys.size > 0;
  }

  /** Asks for the keys. When it fails the old ones stay. */
  load(): Promise<void> {
    this.askedAt = performance.now();
    this.asking ??= this.source()
      .then((list) => {
        const keys = new Map<string, KeyObject>();
        for (const key of list) {
          if (key.kty === "RSA" && typeof key.kid === "string") {
            keys.set(key.kid, createPublicKey({ key, format: "jwk" }));
          }
        }
        if (keys.size > 0) this.keys = keys;
      })
      .finally(() => (this.asking = null));
    return this.asking;
  }

  private async key(kid: string): Promise<KeyObject | undefined> {
    const known = this.keys.get(kid);
    const age = performance.now() - this.askedAt;
    if (known && age < KEYS_OLD_MS) return known;
    if (this.asking || age >= ASK_AGAIN_MS) {
      const loaded = this.load().catch((error: unknown) => console.warn(`[server] ${String(error)}`));
      // a known key does not wait for the answer
      if (!known) await loaded;
    }
    return this.keys.get(kid);
  }

  /** The email in the token and when it ends, or null when it is not a good one. */
  async check(token: unknown, now = Date.now()): Promise<{ email: string; until: number } | null> {
    if (typeof token !== "string" || token.length > LONGEST_TOKEN) return null;
    const parts = TOKEN.exec(token);
    if (!parts) return null;
    const [, head, body, signature] = parts as unknown as [string, string, string, string];
    const header = readPart(head);
    // the one algorithm Access uses: the token must not choose how it is checked
    if (header?.alg !== "RS256" || typeof header.kid !== "string" || "crit" in header) return null;
    const key = await this.key(header.kid);
    if (!key) return null;
    if (!verify("RSA-SHA256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url")))
      return null;

    const claims = readPart(body);
    if (!claims || claims.iss !== this.issuer) return null;
    const audiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.audience)) return null;
    if (claims.type !== undefined && claims.type !== "app") return null;
    const { exp, nbf, email } = claims;
    if (typeof exp !== "number" || !(exp * 1000 > now)) return null;
    if (nbf !== undefined && !(typeof nbf === "number" && nbf * 1000 <= now + CLOCK_MS)) return null;
    // a token of a service has no email, and services are not people
    if (typeof email !== "string" || !email.includes("@")) return null;
    return { email: sameEmail(email), until: exp * 1000 };
  }
}

function readPart(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function sameEmail(email: string): string {
  return email.normalize("NFC").trim().toLowerCase();
}

/** The second gate: a file with one email per line. It is read again when it changes. */
export class AllowList {
  private readonly path: string;
  private emails = new Set<string>();
  private readAt = "";

  constructor(path: string) {
    this.path = path;
  }

  has(email: string): boolean {
    return this.emails.has(email);
  }

  async load(): Promise<void> {
    const { mtimeMs, size, ino } = await stat(this.path);
    const version = `${mtimeMs} ${size} ${ino}`;
    if (version === this.readAt) return;
    const lines = (await readFile(this.path, "utf8"))
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*/, "").trim());
    this.emails = new Set(lines.filter((line) => line !== "").map(sameEmail));
    this.readAt = version;
    process.stdout.write(`The list of allowed emails has ${this.emails.size} on it\n`);
  }
}

const LIST_LOOK_MS = 3_000;
const FIRST_KEYS_MS = 5_000;

export class AccessSignIn implements SignIn {
  private readonly tokens: TokenChecker;
  private readonly allowed: AllowList | null;
  private readonly people: People;
  private timers: NodeJS.Timeout[] = [];

  constructor(options: { tokens: TokenChecker; allowed: AllowList | null; people: People }) {
    this.tokens = options.tokens;
    this.allowed = options.allowed;
    this.people = options.people;
  }

  async start(): Promise<void> {
    await this.allowed?.load();
    let warned = false;
    const look = (): void => {
      this.allowed?.load().catch((error: unknown) => {
        // the last good list stays: an editor may be writing the file right now
        if (!warned) console.warn(`[server] the list of allowed emails cannot be read: ${String(error)}`);
        warned = true;
      });
    };
    // The network can come up after the server does. Until there are keys
    // nobody gets in, so this does not wait for somebody to ask.
    const keys = (): void => {
      if (!this.tokens.ready)
        this.tokens.load().catch((error: unknown) => console.warn(`[server] ${String(error)}`));
    };
    keys();
    this.timers = [setInterval(look, LIST_LOOK_MS), setInterval(keys, FIRST_KEYS_MS)];
    for (const timer of this.timers) timer.unref();
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  async check(request: IncomingMessage): Promise<Pass | NoPass> {
    const token = await this.tokens.check(request.headers[TOKEN_HEADER]);
    if (!token) return this.tokens.ready ? "signed-out" : "not-ready";
    const { email, until } = token;
    const welcome = (): boolean => this.allowed?.has(email) ?? true;
    if (!welcome()) return "forbidden";
    return { known: await this.people.meet(`email:${email}`), until, welcome };
  }
}

/* ---------------- open, for trying it out ---------------- */

const COOKIE = "harness_person";
const COOKIE_VALUE = /^[0-9a-f]{32}$/;
const COOKIE_SECONDS = 400 * 24 * 3600;

/** Whether a request came through something in between, which is how the internet would reach this server. */
export function cameThroughProxy(request: IncomingMessage): boolean {
  return Object.keys(request.headers).some((name) =>
    /^(?:cf-|x-forwarded-|forwarded$|x-real-ip$|via$|cdn-loop$)/.test(name),
  );
}

const HOME =
  /^(?:::1$|f[cd]|fe80:|(?:::ffff:)?(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.))/i;

/** Everybody who can reach the server gets in, and is whoever their cookie says. */
export class OpenSignIn implements SignIn {
  private readonly people: People;

  constructor(people: People) {
    this.people = people;
  }

  start(): Promise<void> {
    return Promise.resolve();
  }

  stop(): void {}

  check(request: IncomingMessage): Promise<Pass | NoPass> {
    if (cameThroughProxy(request) || !HOME.test(request.socket.remoteAddress ?? ""))
      return Promise.resolve("forbidden");
    let value = readCookie(request.headers.cookie, COOKIE);
    let cookie: string | undefined;
    if (value === null || !COOKIE_VALUE.test(value)) {
      value = randomBytes(16).toString("hex");
      cookie = `${COOKIE}=${value}; Path=/; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Lax`;
    }
    return Promise.resolve({ known: this.people.guest(value), until: Infinity, welcome: () => true, cookie });
  }
}

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const cut = part.indexOf("=");
    if (cut > 0 && part.slice(0, cut).trim() === name) return part.slice(cut + 1).trim();
  }
  return null;
}
