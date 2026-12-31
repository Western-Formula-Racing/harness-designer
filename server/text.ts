import { LIMITS } from "../src/collab/types.ts";

/** What came in cannot be used. `large` when only its size is wrong. */
export class InvalidError extends Error {
  readonly large: boolean;
  constructor(message: string, large = false) {
    super(message);
    this.large = large;
  }
}

/** A change as the server keeps it: the value stays the text it is, nothing here looks inside. */
export interface Piece {
  /** the key as JSON text, quotes included */
  key: string;
  /** null takes the key away */
  value: string | null;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_LIST = 0x5b;
const CLOSE_LIST = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

/**
 * Far more than a value may have, which `checkValue` looks at. An edit that is
 * only a little too deep can still be read, and gets an answer.
 */
const DEEPEST_TEXT = 64;

/**
 * Reads JSON that came from outside. Depth and number of pieces are counted on
 * the text first: 16 MB of brackets becomes gigabytes once it is read.
 */
export function parseJson(bytes: Buffer, maxParts: number): unknown {
  let depth = 0;
  let parts = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === QUOTE) {
      for (i++; i < bytes.length && bytes[i] !== QUOTE; i++) if (bytes[i] === BACKSLASH) i++;
    } else if (c === OPEN_LIST || c === OPEN_OBJECT) {
      parts++;
      if (++depth > DEEPEST_TEXT) throw new InvalidError("nested too deeply");
    } else if (c === CLOSE_LIST || c === CLOSE_OBJECT) {
      depth--;
    } else if (c === COMMA) {
      parts++;
    }
  }
  if (parts > maxParts) throw new InvalidError("too many pieces", true);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new InvalidError("not JSON");
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Refuses what would not be the same for everybody: a number JSON cannot say
 * comes back as null, half a character as another one. `__proto__` is refused
 * for the browsers' sake, the server has no use for names.
 */
function checkValue(value: unknown, left: number): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new InvalidError("not a number");
  } else if (typeof value === "string") {
    if (!value.isWellFormed()) throw new InvalidError("not text");
  } else if (typeof value === "object" && value !== null) {
    if (left === 0) throw new InvalidError("nested too deeply");
    if (Array.isArray(value)) {
      for (const item of value) checkValue(item, left - 1);
    } else {
      for (const [name, item] of Object.entries(value)) {
        if (name === "__proto__" || !name.isWellFormed()) throw new InvalidError("not a name");
        checkValue(item, left - 1);
      }
    }
  }
}

const PROTO_SEGMENT = /(?:^|\/)__proto__(?:\/|$)/;

function checkKey(key: unknown): string {
  if (typeof key !== "string" || key === "" || key.length > LIMITS.keyLength)
    throw new InvalidError("not a key");
  if (!key.isWellFormed() || PROTO_SEGMENT.test(key)) throw new InvalidError("not a key");
  return JSON.stringify(key);
}

export function valueText(value: unknown): string {
  checkValue(value, LIMITS.depth);
  return JSON.stringify(value);
}

/** Reads `count` pieces, each key once: twice the same key means something else to whoever reads it backwards. */
function readPieces(list: unknown, read: (item: unknown) => Piece): Piece[] {
  if (!Array.isArray(list)) throw new InvalidError("not a list");
  if (list.length > LIMITS.changes) throw new InvalidError("too many", true);
  const seen = new Set<string>();
  return list.map((item) => {
    const piece = read(item);
    if (seen.has(piece.key)) throw new InvalidError("the same key twice");
    seen.add(piece.key);
    return piece;
  });
}

export function readChanges(list: unknown): Piece[] {
  return readPieces(list, (item) => {
    if (!isObject(item)) throw new InvalidError("not a change");
    const key = checkKey(item.key);
    return { key, value: item.value === undefined ? null : valueText(item.value) };
  });
}

export function readState(list: unknown): Piece[] {
  return readPieces(list, (item) => {
    if (!Array.isArray(item) || item.length !== 2) throw new InvalidError("not a pair");
    return { key: checkKey(item[0]), value: valueText(item[1]) };
  });
}

export function changesText(pieces: readonly Piece[]): string {
  const parts = pieces.map(({ key, value }) =>
    value === null ? `{"key":${key}}` : `{"key":${key},"value":${value}}`,
  );
  return `[${parts.join(",")}]`;
}

/** Reads back what `changesText` wrote. */
export function readOwnChanges(text: string): Piece[] {
  const list = JSON.parse(text) as { key: string; value?: unknown }[];
  return list.map(({ key, value }) => ({
    key: JSON.stringify(key),
    value: value === undefined ? null : JSON.stringify(value),
  }));
}

/** A short text such as an id or a label: complete characters, nothing that moves a cursor. */
export function isPlainText(value: unknown, longest: number): value is string {
  return (
    typeof value === "string" && value.length <= longest && value.isWellFormed() && !/\p{Cc}/u.test(value)
  );
}

/**
 * A name somebody typed. Characters nobody can see, and those that turn the
 * text around them backwards, are left out: with them one name can pass for another.
 */
export function cleanName(value: unknown): string {
  if (typeof value !== "string" || value.length > LIMITS.nameLength * 4 || !value.isWellFormed()) {
    throw new InvalidError("not a name");
  }
  const name = value
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069]/gu, "")
    .replace(/ +/g, " ")
    .trim();
  if (name.length > LIMITS.nameLength || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) {
    throw new InvalidError("not a name");
  }
  return name;
}

/** Two names that look the same to a person are the same name. */
export function sameNameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase();
}
