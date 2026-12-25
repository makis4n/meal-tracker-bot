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
