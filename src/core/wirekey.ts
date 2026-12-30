/** The same wire may be described from either endpoint. */
export function wireKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}
