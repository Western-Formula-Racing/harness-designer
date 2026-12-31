/** Numbers that look random and come out the same for the same seed. */
export class Rand {
  private state: number;

  constructor(seed: number) {
    this.state = (seed ^ 0x9e3779b9) >>> 0;
    // seeds next to each other start out alike
    for (let i = 0; i < 3; i++) this.next();
  }

  /** from 0 up to 1 */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  below(n: number): number {
    return Math.floor(this.next() * n);
  }

  chance(share: number): boolean {
    return this.next() < share;
  }

  /**
   * One of a list. Half of the time one of the first three, so that two people
   * often reach for the same thing, which is what the bench is about.
   */
  pick<T>(list: readonly T[]): T | undefined {
    if (!list.length) return undefined;
    return list[this.below(this.chance(0.5) ? Math.min(3, list.length) : list.length)];
  }

  seed(): number {
    return this.below(1_000_000_000);
  }
}
