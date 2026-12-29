/**
 * Which file the drawing left in the browser belongs to, kept so that loading
 * the page again does not lose it: without that the next Save would ask for a
 * new file.
 *
 * It is written together with the drawing, by the same tab: with two tabs open
 * the last one to save leaves both its drawing and its file, never the drawing
 * of one with the file of the other.
 */
import type { FileHandleLike } from "./diskfile";
import { knownFile } from "./desktop";
import { saveHandle } from "./saves";

export const LINK_KEY = "harness.link";

export interface FileLink {
  /**
   * a file of the saves folder by its name, one the browser gave, kept by it
   * under a key, or one of the desktop app by its path
   */
  kind: "saves" | "handle" | "path";
  key: string;
  /** the fingerprint of what the file held when this browser last saw it */
  seen: string;
}

/** Enough to tell whether a file is still what it was. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

export function parseLink(raw: string | null): FileLink | null {
  if (!raw) return null;
  try {
    const { kind, key, seen } = JSON.parse(raw) as Partial<FileLink>;
    return (kind === "saves" || kind === "handle" || kind === "path") &&
      typeof key === "string" &&
      typeof seen === "string"
      ? { kind, key, seen }
      : null;
  } catch {
    return null;
  }
}

/* The browser's own handles can be kept only in its database, which copies objects as they are. */

const DB = "harness-files";
const STORE = "handles";
/** Handles kept: every file opened leaves one, and the old ones are of no use. */
const KEPT = 12;

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const failed = (err: unknown): void => reject(err instanceof Error ? err : new Error("database"));
    const opening = indexedDB.open(DB, 1);
    opening.onupgradeneeded = () => void opening.result.createObjectStore(STORE);
    opening.onerror = () => failed(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      try {
        const tx = db.transaction(STORE, mode);
        const request = run(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          failed(tx.error);
        };
      } catch (err) {
        // a handle that cannot be copied is refused here, and not by the request
        db.close();
        failed(err);
      }
    };
  });
}

/** Keeps a handle and gives the key to find it by, or null where that cannot be done. */
export async function keepHandle(handle: FileHandleLike): Promise<string | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const key = `${String(Date.now()).padStart(15, "0")}-${Math.random().toString(36).slice(2, 8)}`;
    await withStore("readwrite", (store) => store.put(handle, key));
    const keys = await withStore("readonly", (store) => store.getAllKeys());
    const old = keys.slice(0, -KEPT);
    if (old.length) {
      await withStore("readwrite", (store) => store.delete(IDBKeyRange.upperBound(old[old.length - 1])));
    }
    return key;
  } catch {
    return null;
  }
}

/** The file a link is about, or null when it can no longer be reached. */
export async function followLink(link: FileLink): Promise<FileHandleLike | null> {
  if (link.kind === "saves") return saveHandle(link.key);
  if (link.kind === "path") return knownFile(link.key);
  if (typeof indexedDB === "undefined") return null;
  try {
    return ((await withStore("readonly", (store) => store.get(link.key))) as FileHandleLike) ?? null;
  } catch {
    return null;
  }
}
