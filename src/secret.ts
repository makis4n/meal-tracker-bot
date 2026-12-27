/**
 * Compare two secrets without the time taken revealing how much of them matches.
 *
 * @param given What was received.
 * @param expected The secret.
 * @returns Whether they are equal.
 */
export async function secretsMatch(given: string, expected: string): Promise<boolean> {
  // Hashing first gives timingSafeEqual the equal lengths it requires.
  const hash = (value: string) =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [a, b] = await Promise.all([hash(given), hash(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/**
 * Hash a random key, so that it can be recognised without being stored.
 *
 * @param key The key. It must be long and random: a hash this fast does not protect a password.
 * @returns SHA-256 in hex.
 */
export async function hashKey(key: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
}

/** Make a random key of 32 hex digits. */
export function createKey(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
}

const toHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
