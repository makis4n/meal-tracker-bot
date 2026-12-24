/**
 * Parse a bot command such as `/goal@MyBot 2200 150`.
 *
 * @param text Message text.
 * @returns The lowercased command name (without slash or bot suffix) and its
 *   arguments, or null if the text is not a command.
 */
export function parseCommand(text: string): { name: string; args: string[] } | null {
  const [head = "", ...args] = text.trim().split(/\s+/);
  if (!head.startsWith("/")) return null;
  const name = head.slice(1).split("@")[0]?.toLowerCase();
  return name ? { name, args } : null;
}

const MAX_MEAL_NAME_LENGTH = 40;

/**
 * Normalise the name of a saved meal, so that case and spacing do not matter.
 *
 * @param text Name as typed.
 * @returns The name trimmed, lower-cased and single-spaced, or null if it is empty,
 *   longer than 40 characters, starts with a slash or is only digits (a bare number
 *   means the saved meal with that number).
 */
export function normaliseMealName(text: string): string | null {
  const name = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!name || name.length > MAX_MEAL_NAME_LENGTH || name.startsWith("/")) return null;
  return /^\d+$/.test(name) ? null : name;
}

/**
 * Parse the number of a saved meal.
 *
 * @param text Text as typed.
 * @returns The number if the trimmed text is 1 to 4 digits and above 0, otherwise null.
 */
export function parseMealNumber(text: string): number | null {
  const digits = text.trim();
  if (!/^\d{1,4}$/.test(digits)) return null;
  return Number(digits) || null;
}
