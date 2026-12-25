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

const MIN_WEIGHT_KG = 20;
const MAX_WEIGHT_KG = 400;

/**
 * Parse a body weight such as "74.2", "74,2" or "74.2 kg".
 *
 * @param text Text as typed.
 * @returns The weight in kilograms with one decimal, or null if the text is not a weight from
 *   20 to 400 kg.
 */
export function parseWeight(text: string): number | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*(?:kg)?$/i.exec(text.trim());
  if (!match) return null;
  const kg = Math.round(Number(match[1]?.replace(",", ".")) * 10) / 10;
  return kg >= MIN_WEIGHT_KG && kg <= MAX_WEIGHT_KG ? kg : null;
}

/**
 * Reduce a short typed phrase to what it says, ignoring case, surrounding quotes and closing
 * punctuation.
 *
 * @param text Text as typed.
 * @returns The bare phrase.
 */
export function normalisePhrase(text: string): string {
  // Phone keyboards add a full stop unasked.
  return text
    .trim()
    .toLowerCase()
    .replace(/^["'“”‘’]+|["'“”‘’.!?]+$/g, "")
    .trim();
}

// Texts that log what /check just showed.
const LOG_REQUESTS = ["log", "log it", "log this", "log that", "add it", "ate it", "i ate it"];

/**
 * Whether a message asks to log what was just shown.
 *
 * @param text Text as typed.
 * @returns True for "log it" and the like.
 */
export function isLogRequest(text: string): boolean {
  return LOG_REQUESTS.includes(normalisePhrase(text));
}

/**
 * Parse the choice of a suggested option: "2", "log 2", "log option 2" or "option 2".
 *
 * @param text Text as typed.
 * @param bareNumber Whether a number on its own counts as a choice.
 * @returns The option's number, 1 to 9, or null if the text chooses none.
 */
export function parseOptionChoice(text: string, bareNumber = true): number | null {
  const match = /^(log option |log |option )?([1-9])$/.exec(normalisePhrase(text));
  if (!match || (!match[1] && !bareNumber)) return null;
  return Number(match[2]);
}
