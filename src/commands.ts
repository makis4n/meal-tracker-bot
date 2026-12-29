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

/**
 * Split what follows /edit into the saved meal it names and what to change in it.
 *
 * @param text Text as typed, such as "greek bowl no feta" or "2: no feta".
 * @param saved The chat's saved meals.
 * @returns The saved meal and the change, which is empty if there is none, or null if the text
 *   does not start with the name or number of a saved meal.
 */
export function splitSavedMeal<Meal extends { name: string; number: number }>(
  text: string,
  saved: Meal[],
): { meal: Meal; change: string } | null {
  const words = text.trim().split(/\s+/);
  // The longest name first, so that "oats with banana" is not taken for "oats".
  for (let count = words.length; count > 0; count--) {
    const start = words.slice(0, count).join(" ").toLowerCase();
    const bare = start.replace(/[:,]$/, "");
    const meal =
      saved.find(({ name }) => name === start || name === bare) ??
      (count === 1 ? saved.find(({ number }) => number === parseMealNumber(bare)) : undefined);
    if (meal) return { meal, change: words.slice(count).join(" ").replace(/^[:,]\s*/, "") };
  }
  return null;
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
  "i i'm im want to trying my goal is a some lose losing loss gain gaining maintain maintaining weight fat muscle get getting be lean leaner cut cutting bulk bulking build building recomp recomposition body shredded ripped toned while keep keeping mass and stay the same jag vill gå ner upp i vikt".split(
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

const YES = ["yes", "y", "yes please", "yeah", "yep", "sure", "ja", "ja tack"];
const NO = ["no", "n", "no thanks", "nope", "nej", "nej tack"];

/**
 * Parse the answer to a yes or no question.
 *
 * @param text Text as typed.
 * @returns True for yes, false for no, or null if the text is neither.
 */
export function parseYesNo(text: string): boolean | null {
  const phrase = normalisePhrase(text);
  if (YES.includes(phrase)) return true;
  return NO.includes(phrase) ? false : null;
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
