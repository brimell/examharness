/** Stable random identifiers, available in both Node (>=19) and browsers. */
export function randomId(): string {
  return globalThis.crypto.randomUUID();
}
