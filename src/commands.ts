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

const COUNT_WORDS: Record<string, number> = { half: 0.5, one: 1, two: 2, double: 2, three: 3 };
const MAX_COUNT = 20;

/**
 * Parse having some number of a saved meal: "2 shakes", "2x shake", "shake x2", "1.5 oats" or
 * "half oats". Between two numbers the first is always the count: "2x1" is two of number 1.
 *
 * @param text Text as typed.
 * @returns How many (above 0, at most 20) and the names to look for, likeliest first, or null
 *   if the text has no such form. A name of only digits is the number of a saved meal, and
 *   needs the "x", since "2 1" says nothing.
 */
export function parseMultiple(text: string): { count: number; names: string[] } | null {
  const phrase = normalisePhrase(text).replace(/\s+/g, " ");
  const number = "\\d{1,2}(?:[.,]\\d{1,2})?";
  const before = new RegExp(`^(${number}|${Object.keys(COUNT_WORDS).join("|")})(?:( ?[x×*])(?= |\\d) ?| )(.+)$`);
  const after = new RegExp(`^(.+?) ?([x×*]) ?(${number})$`);
  const first = before.exec(phrase);
  const last = after.exec(phrase);
  // "2 x 1" fits both forms.
  const [word, times, rest] =
    last && !first?.[2] ? [last[3], last[2], last[1]] : [first?.[1], first?.[2], first?.[3]];
  if (!word || !rest) return null;
  const count = COUNT_WORDS[word] ?? Number(word.replace(",", "."));
  if (!(count > 0 && count <= MAX_COUNT)) return null;
  const name = rest.replace(/^(?:(?:portions?|servings?) )?(?:of )?(?:my |the |an? )?/, "");
  if (!name || (/^\d+$/.test(name) && !times)) return null;
  return { count, names: name.endsWith("s") ? [name, name.slice(0, -1)] : [name] };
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

/**
 * Parse the numbers of /goal: "2200 165", "2,200 kcal 165 g" or just "2200".
 *
 * @param text What follows the command.
 * @returns The whole numbers in it, or null if it holds anything else.
 */
export function parseGoalNumbers(text: string): number[] | null {
  // "protein" beside two numbers says which is which. Beside one it asks for something that a
  // single number does not do, so it is left in and not understood.
  const units = /\d\D+\d/.test(text) ? "kcal|cal|calories|grams|g|protein|and|och" : "kcal|cal|calories";
  const plain = text
    .toLowerCase()
    .replace(/(?<!\d)(\d{1,2})[.,](\d{3})(?!\d)/g, "$1$2")
    .replace(new RegExp(`(?<!\\p{L})(?:${units})(?!\\p{L})`, "gu"), " ")
    .replace(/[\s,/]+/g, " ")
    .trim()
    // "2 200 165", as thousands are written in Swedish.
    .replace(/^(\d{1,2}) (\d{3})(?!\d)/, "$1$2");
  const words = plain.split(" ").filter(Boolean);
  if (words.length === 0 || words.some((word) => !/^\d+$/.test(word))) return null;
  return words.map(Number);
}

const GOAL_WORDS = new Set(
  "i i'm im want to trying my goal is a some lose losing loss gain gaining maintain maintaining weight fat muscle get getting be lean leaner cut cutting bulk bulking build building and stay the same jag vill gå ner upp i vikt".split(
    " ",
  ),
);

/**
 * Whether a text says nothing but what someone wants for their weight, such as "lose weight" or
 * "I want to get lean".
 *
 * @param text Text as typed.
 * @returns True if every word of it is about that, give or take an amount.
 */
export function isOnlyGoal(text: string): boolean {
  const words = normalisePhrase(text).replaceAll("’", "'").split(/[\s,:]+/).filter(Boolean);
  // "Lose 5 kg": an amount says nothing by itself.
  const isAmount = (word: string) => /^\d+(?:kg)?$|^kg$|^kilos?$/.test(word);
  return (
    words.some((word) => GOAL_WORDS.has(word)) &&
    words.every((word) => GOAL_WORDS.has(word) || isAmount(word))
  );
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
