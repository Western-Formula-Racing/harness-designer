/**
 * What the server allows itself and others, next to `LIMITS` in the contract.
 * Everything is far above what a team of five needs. The numbers are there so
 * that no single browser, broken or hostile, can use up the machine.
 */
export const SERVER_LIMITS = {
  /** open windows of one person, and of everybody together */
  socketsPerPerson: 12,
  sockets: 120,
  /** how long a new socket may wait before it says which copy it holds */
  joinMs: 10_000,
  aliveMs: 15_000,
  silentMs: 45_000,
  /** time to say goodbye before the line is cut */
  goodbyeMs: 3_000,

  /** the start of a request, and all of it: 16 MB takes a while on a slow line */
  headersMs: 15_000,
  requestMs: 180_000,

  /** messages of one person: how many at once, and how many a second after that */
  messagesAtOnce: 400,
  messagesPerSecond: 200,
  /** the same for their size */
  bytesAtOnce: 40 * 1024 * 1024,
  bytesPerSecond: 1024 * 1024,
  /** the same for opening projects, each of which can cost a whole drawing */
  joinsAtOnce: 60,
  joinsPerSecond: 2,
  /** the same for everything asked over HTTP */
  requestsAtOnce: 120,
  requestsPerSecond: 20,

  /** what may be waiting for one slow reader, and for all of them together */
  waitingBytes: 48 * 1024 * 1024,
  waitingBytesTotal: 256 * 1024 * 1024,
  /** messages and requests that are still arriving, all together */
  arrivingBytesTotal: 128 * 1024 * 1024,

  /** one whole drawing, as text */
  stateBytes: 24 * 1024 * 1024,
  /** the pieces one message can fall into once it is read; each takes far more memory than text */
  jsonParts: 2_000_000,
  projects: 2_000,
  people: 5_000,

  /** who is where, at most this often */
  peopleMs: 100,
  /** a new copy of the whole drawing after this many edits or bytes, so that opening stays quick */
  snapshotEdits: 500,
  snapshotBytes: 4 * 1024 * 1024,
  /** a project nobody has open leaves the memory after this */
  idleMs: 10 * 60_000,
  /** how long a disk that refused a write is left alone before it is tried again */
  retryDiskMs: 3_000,
};

export type ServerLimits = typeof SERVER_LIMITS;

/** Lets a number of things through at once, and then so many a second. */
export class Bucket {
  private readonly size: number;
  private readonly perSecond: number;
  private left: number;
  private at = performance.now();

  constructor(size: number, perSecond: number) {
    this.size = size;
    this.perSecond = perSecond;
    this.left = size;
  }

  /** How many ms to wait before this may go on. It counts as taken either way. */
  take(amount = 1): number {
    this.refill();
    this.left -= amount;
    return this.left >= 0 ? 0 : Math.ceil((-this.left / this.perSecond) * 1000);
  }

  /** Takes it only when it is there. */
  tryTake(amount = 1): boolean {
    this.refill();
    if (this.left < amount) return false;
    this.left -= amount;
    return true;
  }

  get full(): boolean {
    this.refill();
    return this.left >= this.size;
  }

  private refill(): void {
    const now = performance.now();
    this.left = Math.min(this.size, this.left + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
  }
}
