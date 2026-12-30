/**
 * Registrations by id where the newest wins. What it hides is kept, so that
 * removing one owner's entry, in any order, never takes away another's: a
 * disabled plugin gives back the built-in or the other plugin's it had replaced.
 */
export class LayeredRegistry<T> {
  /** an id keeps the position of its first registration, which menus show */
  private readonly stacks = new Map<string, T[]>();

  register(id: string, value: T): () => void {
    const stack = this.stacks.get(id) ?? [];
    stack.push(value);
    this.stacks.set(id, stack);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      stack.splice(stack.lastIndexOf(value), 1);
      if (stack.length === 0) this.stacks.delete(id);
    };
  }

  get(id: string): T | undefined {
    const stack = this.stacks.get(id);
    return stack?.[stack.length - 1];
  }

  values(): T[] {
    return [...this.stacks.values()].map((stack) => stack[stack.length - 1]!);
  }
}
