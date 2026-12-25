import type { MemoryRow, Targets } from "./db";
import type { MealEstimate } from "./estimate";
import type { MealAim } from "./recipe";
import type { Suggestions } from "./suggest";
import type { Suggestion } from "./targets";

interface Macros {
  calories: number;
  protein_g: number;
}

interface NamedMeal extends Macros {
  description: string;
}

const MAX_ITEM_LINES = 12;
// The prompt asks for no more, but the schema cannot enforce it.
const MAX_SUGGESTIONS = 4;

/**
 * The options that a /suggest reply lists, in the order it numbers them.
 *
 * @param suggestions A found menu.
 * @returns At most four options.
 */
export function shownOptions(suggestions: Suggestions): Suggestions["options"] {
  return suggestions.options.slice(0, MAX_SUGGESTIONS);
}

const kcal = (value: number) => Math.round(value).toLocaleString("en-US");
const grams = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });

// Protein is shown in whole grams for recipes; the stored portion keeps its decimal.
const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const recipePortion = (portion: Macros, aim: Macros | null) => {
  const aimText = aim ? ` (aim ${kcal(aim.calories)} kcal, ${whole(aim.protein_g)} g)` : "";
  return `${kcal(portion.calories)} kcal, ${whole(portion.protein_g)} g protein${aimText}`;
};
const MISSED_AIM = "Could not get within 10% of your aim with these ingredients.";

/**
 * Human label for a calendar date.
 *
 * @param date Date as YYYY-MM-DD.
 * @returns For example "Mon 21 Dec".
 */
export function formatDateLabel(date: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

/**
 * A day's totals, against targets where set.
 *
 * @param label "Today" or a date label.
 * @param totals The day's totals.
 * @param targets Daily targets, or null.
 * @returns One line of text.
 */
export function formatTotalsLine(label: string, totals: Macros, targets: Targets | null): string {
  const calorieTarget = targets?.calories == null ? "" : ` / ${kcal(targets.calories)}`;
  const proteinTarget = targets?.protein_g == null ? "" : ` / ${grams(targets.protein_g)}`;
  return `${label}: ${kcal(totals.calories)}${calorieTarget} kcal · ${grams(totals.protein_g)}${proteinTarget} g protein`;
}

type EstimatedMeal = Macros & Pick<MealEstimate, "description" | "items" | "confidence" | "note">;

/** A meal's total, its items and the confidence in them. */
function mealLines(meal: EstimatedMeal): string[] {
  const shown =
    meal.items.length > MAX_ITEM_LINES ? meal.items.slice(0, MAX_ITEM_LINES - 1) : meal.items;
  const hidden = meal.items.length - shown.length;
  return [
    `${meal.description}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein`,
    ...shown.map((item) => {
      // A suggested menu item is logged without a weight.
      const weight = item.grams > 0 ? `, ${grams(item.grams)} g` : "";
      return `• ${item.name}${weight}: ${kcal(item.calories)} kcal, ${grams(item.protein_g)} g`;
    }),
    ...(hidden > 0 ? [`…and ${hidden} more`] : []),
    [`Confidence: ${meal.confidence}.`, meal.note].filter(Boolean).join(" "),
  ];
}

/**
 * Reply for a logged or corrected meal.
 *
 * @param input.meal The estimate with its summed totals.
 * @param input.dayLabel "Today" or the meal's date label.
 * @param input.totals Totals for the meal's date.
 * @param input.targets Daily targets, or null.
 * @param input.updated Whether an existing meal was changed instead of a new one logged.
 * @returns The message text.
 */
export function formatEstimateReply(input: {
  meal: EstimatedMeal;
  dayLabel: string;
  totals: Macros;
  targets: Targets | null;
  /** True when an existing meal was changed, so the owner can see nothing was added. */
  updated?: boolean;
}): string {
  return [
    ...(input.updated ? ["Updated the meal you logged earlier."] : []),
    ...mealLines(input.meal),
    "",
    formatTotalsLine(input.dayLabel, input.totals, input.targets),
    "Reply to this message to correct it.",
  ].join("\n");
}

/**
 * Reply for /check: a meal's numbers, and what the day would come to with it.
 *
 * @param input.meal The estimate with its summed totals.
 * @param input.totals Today's totals with this meal added.
 * @param input.targets Daily targets, or null.
 * @returns The message text.
 */
export function formatCheckReply(input: {
  meal: EstimatedMeal;
  totals: Macros;
  targets: Targets | null;
}): string {
  return [
    ...mealLines(input.meal),
    "",
    formatTotalsLine("Not logged. With it, today would be", input.totals, input.targets),
    'Send "log it" to log it.',
  ].join("\n");
}

/**
 * Reply for /suggest: up to four things to order.
 *
 * @param input.suggestions A found menu with at least one option.
 * @param input.budget What the meal was to come to, or null if there was no budget.
 * @returns The message text. A "~" marks estimated figures.
 */
export function formatSuggestions(input: {
  suggestions: Suggestions;
  budget: Macros | null;
}): string {
  const { suggestions, budget } = input;
  const shown = shownOptions(suggestions);
  const estimated = shown.filter((option) => option.estimated).length;
  const lines = shown.map((option, i) => {
    const mark = option.estimated ? "~" : "";
    const reason = option.reason.trim();
    const sentence = reason && !/[.!?]$/.test(reason) ? `${reason}.` : reason;
    const figures = `${mark}${kcal(option.calories)} kcal, ${mark}${whole(option.protein_g)} g protein.`;
    return [`${i + 1}. ${option.name}: ${figures}`, sentence].filter(Boolean).join(" ");
  });
  return [
    budget
      ? `${suggestions.restaurant}, for about ${kcal(budget.calories)} kcal and ${whole(budget.protein_g)} g protein:`
      : `${suggestions.restaurant}, most protein for the calories:`,
    ...lines,
    "",
    ...(estimated === 0
      ? []
      : [
          estimated === shown.length
            ? "These are estimates; no published figures were found."
            : "~ marks an estimate; the others are published figures.",
        ]),
    ...(suggestions.note ? [suggestions.note] : []),
    "To log an option, send its number, for example 1.",
  ].join("\n");
}

/**
 * Reply for a recipe.
 *
 * @param input.title Name of the dish.
 * @param input.portions Number of portions the batch makes.
 * @param input.portion One portion's totals.
 * @param input.ingredients Ingredients with raw weights for the whole batch.
 * @param input.steps Method, in order.
 * @param input.note Caveat, or an empty string.
 * @param input.aim What a portion was aimed at, or null if there was no aim.
 * @param input.missedAim Whether to say that the portion could not be brought close to the aim.
 * @param input.updated Whether this is a changed version of an earlier recipe.
 * @returns The message text.
 */
export function formatRecipeReply(input: {
  title: string;
  portions: number;
  portion: Macros;
  ingredients: { name: string; grams: number; measure?: string }[];
  steps: string[];
  note: string;
  aim: Macros | null;
  /** Why there is no aim. Without it, a missing aim is explained as missing targets. */
  noAimReason?: "no_targets" | "daily_covers_target" | null;
  missedAim?: boolean;
  updated?: boolean;
}): string {
  const { portion, aim } = input;
  return [
    input.updated ? `Updated: ${input.title}` : input.title,
    `Makes ${input.portions} ${input.portions === 1 ? "portion" : "portions"}. Each: ${recipePortion(portion, aim)}`,
    "",
    "Ingredients (whole batch, raw weights)",
    ...input.ingredients.map(
      (item) =>
        `• ${item.name}, ${grams(item.grams)} g${item.measure ? ` (${item.measure})` : ""}`,
    ),
    "",
    "Method",
    ...input.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
    ...(input.note ? [`Note: ${input.note}`, ""] : []),
    ...(aim
      ? []
      : [
          input.noAimReason === "daily_covers_target"
            ? "Your daily items already cover your calorie target, so portions are not sized to a goal."
            : "No targets set, so portions are not sized to a goal. /goal 1950 150 sets them.",
        ]),
    ...(input.missedAim ? [MISSED_AIM] : []),
    "Reply with a change, or /save <name> to keep one portion.",
  ].join("\n");
}

/**
 * Short reply for a small change to a recipe, in place of the whole recipe. It carries no
 * title and no numbers: asking for the full recipe shows those.
 *
 * @param input.summary What changed, or an empty string.
 * @param input.missedAim Whether to warn that a portion is now far from the aim.
 * @param input.alternatives Swaps for a removed ingredient; none leaves the line out.
 * @returns The message text.
 */
export function formatRecipeChangeReply(input: {
  summary: string;
  missedAim: boolean;
  alternatives: string[];
}): string {
  return [
    input.summary || "Changed as asked.",
    ...(input.missedAim ? ["This puts a portion more than 10% off your aim."] : []),
    ...(input.alternatives.length > 0
      ? [`You could use instead: ${input.alternatives.join(", ")}. Reply with one to add it.`]
      : []),
  ].join("\n");
}

/**
 * Today's meals and totals, used by /today and the evening summary.
 *
 * @param meals Today's meals in order.
 * @param totals Today's totals.
 * @param targets Daily targets, or null.
 * @returns The message text.
 */
export function formatDaySummary(
  meals: NamedMeal[],
  totals: Macros,
  targets: Targets | null,
): string {
  // Numbered, so that /undo can name a meal by its place in this list.
  const lines = meals.map(
    (meal, index) =>
      `${index + 1}. ${meal.description}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g`,
  );
  return [
    ...(lines.length > 0 ? lines : ["Nothing logged today."]),
    "",
    formatTotalsLine("Today", totals, targets),
  ].join("\n");
}

/**
 * Confirmation that a meal was saved for reuse.
 *
 * @param name The saved name.
 * @param meal The saved values.
 * @param replaced Whether a saved meal with that name already existed.
 * @param number The saved meal's number.
 * @returns The message text.
 */
export function formatSavedReply(
  name: string,
  meal: NamedMeal,
  replaced: boolean,
  number: number,
): string {
  return `${replaced ? "Replaced" : "Saved"} "${name}" as number ${number}: ${meal.description}, ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein. Send ${number} or "${name}" to log it again.`;
}

type NumberedMeal = Macros & { name: string; number: number; daily: number };

const savedMealLine = (meal: NumberedMeal) =>
  `${meal.number}. ${meal.name}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein${meal.daily ? " (daily)" : ""}`;

/**
 * The list of saved meals, for /meals.
 *
 * @param meals Saved meals in display order.
 * @returns The message text.
 */
export function formatSavedMeals(meals: NumberedMeal[]): string {
  if (meals.length === 0) {
    return "No saved meals yet. Reply to an estimate with /save <name> to save one.";
  }
  return [
    ...meals.map(savedMealLine),
    "",
    "Send a number or a name to log it. /forget <number or name> removes one.",
  ].join("\n");
}

/**
 * Confirmation that a saved meal was deleted. Forgetting one renumbers those after it, so
 * the remaining list is shown with its new numbers.
 *
 * @param name The deleted meal's name.
 * @param remaining Saved meals that are left, in display order.
 * @returns The message text.
 */
export function formatForgotReply(name: string, remaining: NumberedMeal[]): string {
  if (remaining.length === 0) return `Forgot "${name}". You have no saved meals left.`;
  return [`Forgot "${name}". Your saved meals are now:`, ...remaining.map(savedMealLine)].join(
    "\n",
  );
}

type DailyMeal = Macros & { name: string };

const dailyLine = (daily: DailyMeal[]) => {
  if (daily.length === 0) return "Nothing is marked as daily.";
  const meals = daily.map(
    (meal) => `${meal.name} (${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein)`,
  );
  return `Every day: ${meals.join(", ")}`;
};

const aimSentence = (aim: Macros) =>
  `Each main meal aims for ${kcal(aim.calories)} kcal and ${grams(aim.protein_g)} g protein.`;

const DAILY_COVERS_TARGET =
  "Your daily items already cover your calorie target, so there is no aim per meal.";

/**
 * How the owner's day is built, for /plan.
 *
 * @param mainMeals Number of main meals in a day.
 * @param daily The meals had every day, in display order.
 * @param result The aim for one main meal, or why there is none.
 * @returns The message text.
 */
export function formatPlan(mainMeals: number, daily: DailyMeal[], result: MealAim): string {
  let aimLine: string;
  if (result.aim) aimLine = aimSentence(result.aim);
  else if (result.reason === "daily_covers_target") aimLine = DAILY_COVERS_TARGET;
  else aimLine = "No targets set, so there is no aim per meal. /goal 1950 150 sets them.";
  return [
    `${mainMeals} main ${mainMeals === 1 ? "meal" : "meals"} a day.`,
    dailyLine(daily),
    aimLine,
    "",
    "/plan 4 changes the number of meals. /daily protein marks a saved meal you have every day.",
  ].join("\n");
}

/**
 * The meals had every day, for /daily without an argument.
 *
 * @param daily The meals had every day, in display order.
 * @returns The message text.
 */
export function formatDailyMeals(daily: DailyMeal[]): string {
  return [
    dailyLine(daily),
    "",
    "/daily protein, or its number, marks or unmarks a saved meal you have every day.",
  ].join("\n");
}

/**
 * Confirmation that a saved meal was marked or unmarked as daily, with the resulting aim.
 *
 * @param name The saved meal's name.
 * @param daily Whether it now counts as daily.
 * @param result The aim for one main meal after the change, or why there is none. Nothing is
 *   said about it when no targets are set.
 * @returns The message text.
 */
export function formatDailyReply(name: string, daily: boolean, result: MealAim): string {
  const change = `"${name}" ${daily ? "now counts" : "no longer counts"} as something you have every day.`;
  if (result.aim) return `${change} ${aimSentence(result.aim)}`;
  return result.reason === "daily_covers_target" ? `${change} ${DAILY_COVERS_TARGET}` : change;
}

/**
 * Per-day overview with the average over days that have meals.
 *
 * @param days Days oldest first; `totals` is null for a day without meals.
 * @returns The message text.
 */
export function formatWeek(days: { date: string; totals: Macros | null }[]): string {
  const lines = days.map(({ date, totals }) => {
    const value = totals ? `${kcal(totals.calories)} kcal, ${grams(totals.protein_g)} g` : "–";
    return `${formatDateLabel(date)}: ${value}`;
  });
  const logged = days.flatMap((day) => (day.totals ? [day.totals] : []));
  if (logged.length > 0) {
    const average = (pick: (totals: Macros) => number) =>
      logged.reduce((sum, totals) => sum + pick(totals), 0) / logged.length;
    lines.push(
      "",
      `Average over ${logged.length} ${logged.length === 1 ? "day" : "days"}: ${kcal(average((t) => t.calories))} kcal, ${grams(average((t) => t.protein_g))} g`,
    );
  }
  return lines.join("\n");
}

const MEMORY_LABELS = { food: "Food", place: "Place", recipes: "Recipes", body: "Body" };

/** A part of what the owner can have the bot remember. */
export type MemorySection = keyof typeof MEMORY_LABELS;

/**
 * One stored note with its label.
 *
 * @param section Which note.
 * @param text The note, or null if it is not set.
 * @returns For example "Place: Stockholm, Sweden".
 */
export function formatMemorySection(section: MemorySection, text: string | null): string {
  return `${MEMORY_LABELS[section]}: ${text || "not set"}`;
}

/**
 * Everything the bot remembers, for /memory.
 *
 * @param memory The stored row, or null if nothing was ever stored.
 * @returns The message text.
 */
export function formatMemory(memory: Pick<MemoryRow, MemorySection> | null): string {
  const sections = Object.keys(MEMORY_LABELS) as MemorySection[];
  return [
    ...sections.map((section) => formatMemorySection(section, memory?.[section] ?? null)),
    "",
    'Change one with /memory food, /memory place, /memory recipes or /memory body, followed by the text. Add "clear" to remove it.',
  ].join("\n");
}

/**
 * Confirmation of a logged weight, compared with an earlier one if there is one.
 *
 * @param kg The weight just logged.
 * @param previous The entry to compare with, or null.
 * @returns The message text.
 */
export function formatWeightLogged(
  kg: number,
  previous: { kg: number; local_date: string } | null,
): string {
  const logged = `Weight logged: ${grams(kg)} kg.`;
  if (!previous) return logged;
  const date = formatDateLabel(previous.local_date);
  // Rounded before comparing, so that floating-point dust does not count as a change.
  const change = Math.round((kg - previous.kg) * 10) / 10;
  if (change === 0) return `${logged} The same as on ${date}.`;
  const direction = change > 0 ? "up" : "down";
  return `${logged} That is ${grams(Math.abs(change))} kg ${direction} from ${grams(previous.kg)} kg on ${date}.`;
}

const GOAL_WORDS = {
  lose: "losing weight",
  maintain: "maintaining your weight",
  gain: "gaining weight",
};
const ACTIVITY_WORDS = {
  sedentary: "mostly sitting",
  light: "lightly active",
  moderate: "moderately active",
  very: "very active",
};

/**
 * Reply for /targets.
 *
 * @param suggestion Suggested targets and what they were worked out from.
 * @returns The message text.
 */
export function formatTargetSuggestion(suggestion: Suggestion): string {
  const { calories, protein_g, maintenance, kg, cm, age, activity, goal } = suggestion;
  return [
    `Suggested for ${GOAL_WORDS[goal]}: ${kcal(calories)} kcal and ${whole(protein_g)} g protein a day.`,
    `Maintenance is about ${kcal(maintenance)} kcal, from ${grams(kg)} kg, ${grams(cm)} cm, age ${whole(age)}, ${ACTIVITY_WORDS[activity]}.`,
    // Typed back as a command, so without thousands separators.
    `Send /goal ${calories} ${protein_g} to use them. This is a starting estimate from standard formulas, not medical advice.`,
  ].join("\n");
}

/**
 * Text for /start and /help, grouped by what the owner wants to do.
 *
 * @returns The message as Telegram HTML: bold headings only, so it must be sent in HTML mode
 *   and must not contain any other angle bracket or ampersand.
 */
export function helpText(): string {
  return [
    "<b>Log a meal</b>",
    "Send a photo, or describe what you ate.",
    "A caption with weights or ingredients makes it more accurate.",
    "Name a restaurant or brand and I'll look up its published figures.",
    "",
    "<b>Before you eat</b>",
    "/check mcspicy meal upsize - a meal's calories and protein, without logging it",
    "/suggest mcdonalds - what to order there to fit your targets",
    "",
    "<b>Fix a mistake</b>",
    "Send the correction as your next message, or reply to the estimate.",
    "/undo - remove the last meal, or /undo 2 for meal 2 in /today",
    "",
    "<b>See your day</b>",
    "/today - today's meals and totals",
    "/week - the last 7 days",
    "",
    "<b>Saved meals</b>",
    "/save breakfast - save the last meal, or the one you reply to",
    "/meals - list them with their numbers",
    "Send a number or a name to log one again.",
    "/forget breakfast - delete one, by name or number",
    "",
    "<b>Recipes</b>",
    "/recipe japanese curry 840g chicken breast - a recipe with portions sized to your targets",
    "Reply to a recipe with a change, for example: make it 6 portions.",
    "Reply /save japanese curry to keep one portion as a saved meal.",
    "",
    "<b>Settings</b>",
    "/goal 1950 150 - set daily calorie and protein targets",
    "/plan 3 - set how many main meals you eat a day",
    "/daily protein - count a saved meal as something you have every day",
    "/summary 2300 - set the time of the daily summary",
    "/summary - turn the summary off or on",
    "",
    "<b>What I remember</b>",
    "/memory - show what you have told me",
    "/memory food my plates are 27 cm - how you eat and cook, for estimates",
    "/memory place Stockholm, Sweden - for restaurant lookups",
    "/memory recipes no pork, air fryer - for recipes",
    "/memory body 178 cm, 74 kg, 31, male - for /targets",
    "/weight 74.2 - log your weight",
    "/targets - suggested daily targets",
  ].join("\n");
}
