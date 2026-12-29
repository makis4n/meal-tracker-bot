import type { MemoryRow, Targets } from "./db";
import type { MealEstimate } from "./estimate";
import type { CarbsAndFat } from "./nutrition";
import type { MealAim } from "./recipe";
import type { Suggestions } from "./suggest";
import type { Suggestion } from "./targets";
import type { WeightTrend } from "./weight";

interface Macros {
  calories: number;
  protein_g: number;
}

/** Calories and protein with carbs and fat, which are null where unknown. */
type FullMacros = Macros & CarbsAndFat;

/** Sums over meals, of which some may have no carbs and fat. */
type SummedMacros = FullMacros & { without_carbs_fat: number };

interface NamedMeal extends FullMacros {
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

/**
 * Carbs and fat as ", 60 g carbs, 12 g fat", or "" if unknown. With `isPartial`, a "+" says that
 * there was more, in meals that have none.
 */
function carbsAndFat(
  { carbs_g, fat_g }: CarbsAndFat,
  { isPartial = false, separator = ", ", format = grams } = {},
): string {
  if (carbs_g === null || fat_g === null) return "";
  const more = isPartial ? "+" : "";
  return `${separator}${format(carbs_g)}${more} g carbs${separator}${format(fat_g)}${more} g fat`;
}

/**
 * A meal's figures in one phrase.
 *
 * @param meal The figures.
 * @returns For example "640 kcal, 42 g protein, 60 g carbs, 12 g fat". Unknown carbs and fat are
 *   left out.
 */
export function formatMacros(meal: FullMacros): string {
  return `${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein${carbsAndFat(meal)}`;
}

/** The same without carbs and fat, for the lines of a list that has them in its total. */
const listMacros = (meal: Macros) =>
  `${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein`;

// Recipes are shown in whole grams; the stored portion keeps its decimal.
const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const recipePortion = (portion: FullMacros, aim: Macros | null) => {
  const aimText = aim ? ` (aim ${kcal(aim.calories)} kcal, ${whole(aim.protein_g)} g protein)` : "";
  return `${kcal(portion.calories)} kcal, ${whole(portion.protein_g)} g protein${carbsAndFat(portion, { format: whole })}${aimText}`;
};
const MISSED_AIM = "Couldn't get within 10% of your aim with these ingredients.";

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
 * @returns One line of text. A "+" after carbs and fat says that some meals have none.
 */
export function formatTotalsLine(
  label: string,
  totals: SummedMacros,
  targets: Targets | null,
): string {
  const calorieTarget = targets?.calories == null ? "" : ` / ${kcal(targets.calories)}`;
  const proteinTarget = targets?.protein_g == null ? "" : ` / ${grams(targets.protein_g)}`;
  return `${label}: ${kcal(totals.calories)}${calorieTarget} kcal · ${grams(totals.protein_g)}${proteinTarget} g protein${carbsAndFat(totals, { isPartial: totals.without_carbs_fat > 0, separator: " · " })}`;
}

type EstimatedMeal = FullMacros &
  Pick<MealEstimate, "description" | "items" | "confidence" | "note">;

/** A meal's total, its items and the confidence in them. */
function mealLines(meal: EstimatedMeal): string[] {
  const shown =
    meal.items.length > MAX_ITEM_LINES ? meal.items.slice(0, MAX_ITEM_LINES - 1) : meal.items;
  const hidden = meal.items.length - shown.length;
  return [
    `${meal.description}: ${formatMacros(meal)}`,
    ...shown.map((item) => {
      // A suggested menu item is logged without a weight.
      const weight = item.grams > 0 ? `, ${grams(item.grams)} g` : "";
      return `• ${item.name}${weight}: ${listMacros(item)}`;
    }),
    ...(hidden > 0 ? [`…and ${hidden} more`] : []),
    [`Confidence: ${meal.confidence}.`, meal.note].filter(Boolean).join(" "),
  ];
}

const UPDATED_LINES = {
  correction: "Updated your earlier meal. /undo brings the old one back.",
  photo: "Added this photo to the same meal.",
};

/**
 * Reply for a logged or corrected meal.
 *
 * @param input.meal The estimate with its summed totals.
 * @param input.dayLabel "Today" or the meal's date label.
 * @param input.totals Totals for the meal's date.
 * @param input.targets Daily targets, or null.
 * @param input.updated What changed an existing meal, if no new one was logged.
 * @param input.otherDay The date label of the day it was logged for, if that is not today.
 * @param input.offerSaved Name of the saved meal to offer the same change for, if any.
 * @returns The message text.
 */
export function formatEstimateReply(input: {
  meal: EstimatedMeal;
  dayLabel: string;
  totals: SummedMacros;
  targets: Targets | null;
  /** Set when an existing meal was changed, so the owner can see nothing was added. */
  updated?: "correction" | "photo";
  otherDay?: string | null;
  offerSaved?: string | null;
}): string {
  return [
    ...(input.otherDay ? [`Logged for ${input.otherDay}.`] : []),
    ...(input.updated ? [UPDATED_LINES[input.updated]] : []),
    ...mealLines(input.meal),
    "",
    formatTotalsLine(input.dayLabel, input.totals, input.targets),
    "Reply to correct it.",
    ...(input.offerSaved ? [`Change your saved "${input.offerSaved}" to this too? Send "yes".`] : []),
  ].join("\n");
}

/** What another /undo would do. */
type NextUndo = { kind: "correction" | "meal" | "edit"; description: string } | null;

const NEXT_UNDO = {
  correction: (name: string) => `/undo again undoes the correction to ${name}.`,
  meal: (name: string) => `/undo again removes ${name}.`,
  edit: (name: string) => `/undo again undoes the change to your saved "${name}".`,
};

const nextUndoLines = (next: NextUndo) => (next ? [NEXT_UNDO[next.kind](next.description)] : []);

/**
 * Reply for /undo when it undid a correction.
 *
 * @param input.meal The meal as it is again.
 * @param input.dayLabel "Today" or the meal's date label.
 * @param input.totals Totals for the meal's date.
 * @param input.targets Daily targets, or null.
 * @param input.next What another /undo would do, or null if nothing.
 * @returns The message text.
 */
export function formatCorrectionUndone(input: {
  meal: NamedMeal;
  dayLabel: string;
  totals: SummedMacros;
  targets: Targets | null;
  next: NextUndo;
}): string {
  const { meal } = input;
  return [
    `Correction undone. Back to: ${meal.description} (${formatMacros(meal)}).`,
    "",
    formatTotalsLine(input.dayLabel, input.totals, input.targets),
    ...nextUndoLines(input.next),
  ].join("\n");
}

/**
 * Reply for /undo when it undid the change of a saved meal.
 *
 * @param name The saved meal's name.
 * @param meal The saved meal as it is again.
 * @param next What another /undo would do, or null if nothing.
 * @returns The message text.
 */
export function formatEditUndone(name: string, meal: NamedMeal, next: NextUndo): string {
  return [
    `Change undone. Your saved "${name}" is back to: ${meal.description} (${formatMacros(meal)}).`,
    ...nextUndoLines(next),
  ].join("\n");
}

/**
 * Reply for /check: a meal's numbers, and what the day would come to with it.
 *
 * @param input.dayLabel "Today" or the date label of the day it was eaten.
 * @param input.meal The estimate with its summed totals.
 * @param input.totals Today's totals with this meal added.
 * @param input.targets Daily targets, or null.
 * @returns The message text.
 */
export function formatCheckReply(input: {
  dayLabel?: string;
  meal: EstimatedMeal;
  totals: SummedMacros;
  targets: Targets | null;
}): string {
  return [
    ...mealLines(input.meal),
    "",
    formatTotalsLine(`Not logged. ${input.dayLabel ?? "Today"} with it`, input.totals, input.targets),
    'Send "log it" to log it.',
  ].join("\n");
}

/** Why a suggestion is for a light meal. */
export interface LightReason {
  /** Calories left of today's target, below 0 when over it. */
  left: number;
  /** Calories of the daily meals still to be had. */
  reserved: number;
}

function lightReason({ left, reserved }: LightReason): string {
  if (left < 0) return `You are ${kcal(-left)} kcal over today's target, so these are light.`;
  if (left === 0) return "You have reached today's calorie target, so these are light.";
  const daily = reserved > 0 ? `, and your daily meals still take ${kcal(reserved)}` : "";
  return `You have ${kcal(left)} kcal left today${daily}, so these are light.`;
}

/**
 * Reply for /suggest: up to four things to order.
 *
 * @param input.suggestions A found menu with at least one option.
 * @param input.budget What the meal was to come to, or null if there was no budget.
 * @param input.light Why the budget is a light meal, if it is one.
 * @returns The message text. A "~" marks estimated figures.
 */
export function formatSuggestions(input: {
  suggestions: Suggestions;
  budget: Macros | null;
  light?: LightReason | null;
}): string {
  const { suggestions, budget, light } = input;
  const shown = shownOptions(suggestions);
  const estimated = shown.filter((option) => option.estimated).length;
  const hasMark = shown.some((option) => option.estimated || option.carbs_fat_estimated);
  const lines = shown.map((option, i) => {
    const mark = option.estimated ? "~" : "";
    const reason = option.reason.trim();
    const sentence = reason && !/[.!?]$/.test(reason) ? `${reason}.` : reason;
    const side = option.estimated || option.carbs_fat_estimated ? "~" : "";
    const figures = `${mark}${kcal(option.calories)} kcal, ${mark}${whole(option.protein_g)} g protein, ${side}${whole(option.carbs_g)} g carbs, ${side}${whole(option.fat_g)} g fat.`;
    return [`${i + 1}. ${option.name}: ${figures}`, sentence].filter(Boolean).join(" ");
  });
  return [
    ...(light ? [lightReason(light)] : []),
    budget
      ? `${suggestions.restaurant}, for about ${kcal(budget.calories)} kcal and ${whole(budget.protein_g)} g protein:`
      : `${suggestions.restaurant}, most protein for the calories:`,
    ...lines,
    "",
    ...(!hasMark
      ? []
      : [
          estimated === shown.length
            ? "All figures are estimates."
            : "~ means estimated.",
        ]),
    ...(suggestions.note ? [suggestions.note] : []),
    "Send an option's number to log it.",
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
  portion: FullMacros;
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
            ? "Your daily meals already cover your calorie target, so portions aren't sized to it."
            : "No targets set, so portions aren't sized to them. /goal 1950 150 sets them.",
        ]),
    ...(input.missedAim ? [MISSED_AIM] : []),
    "Reply with a change. To log a portion, reply /save dinner, then send dinner.",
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
      ? [`Alternatives: ${input.alternatives.join(", ")}. Reply with one to add it.`]
      : []),
  ].join("\n");
}

/**
 * A day's meals and totals, used by /today, /day and the evening summary.
 *
 * @param meals The day's meals in order.
 * @param totals The day's totals.
 * @param targets Daily targets, or null.
 * @param label "Today" or the day's date label.
 * @param name The day as it can be typed, such as "1 jan", to say how to change it. Left out for
 *   today.
 * @returns The message text.
 */
export function formatDaySummary(
  meals: NamedMeal[],
  totals: SummedMacros,
  targets: Targets | null,
  label = "Today",
  name?: string,
): string {
  // Numbered, so that /undo can name a meal by its place in this list.
  const lines = meals.map(
    (meal, index) =>
      `${index + 1}. ${meal.description}: ${listMacros(meal)}`,
  );
  return [
    ...(lines.length > 0 ? lines : [label === "Today" ? "Nothing logged today." : `Nothing logged on ${label}.`]),
    "",
    formatTotalsLine(label, totals, targets),
    ...(name && lines.length > 0 ? [`/undo ${name} 1 removes number 1.`] : []),
    ...(name ? [`Forgot something? Send "${name}: pizza".`] : []),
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
  return `${replaced ? "Replaced" : "Saved"} "${name}" as number ${number}: ${meal.description}, ${formatMacros(meal)}. Send ${number} or "${name}" to log it again.`;
}

/**
 * Confirmation that a saved meal was changed.
 *
 * @param saved The saved meal's name and number, with its figures before the change.
 * @param meal The saved meal as it is now.
 * @returns The message text.
 */
export function formatEditedReply(
  saved: FullMacros & { name: string; number: number },
  meal: EstimatedMeal,
): string {
  return [
    `Changed your saved "${saved.name}" (number ${saved.number}). Nothing was logged. /undo brings the old one back.`,
    `Before: ${formatMacros(saved)}`,
    "",
    ...mealLines(meal),
    "",
    `To change more, send /edit ${saved.name} and the change.`,
  ].join("\n");
}

/**
 * What a saved meal consists of, for /edit without a change.
 *
 * @param saved The saved meal's name and number.
 * @param meal The saved meal.
 * @returns The message text.
 */
export function formatSavedMeal(
  saved: { name: string; number: number },
  meal: EstimatedMeal,
): string {
  return [
    `Your saved "${saved.name}" (number ${saved.number}):`,
    ...mealLines(meal),
    "",
    `Say what to change after the name, for example: /edit ${saved.name} no butter`,
  ].join("\n");
}

type NumberedMeal = FullMacros & { name: string; number: number; daily: number };

const savedMealLine = (meal: NumberedMeal) =>
  `${meal.number}. ${meal.name}: ${formatMacros(meal)}${meal.daily ? " (daily)" : ""}`;

/**
 * The list of saved meals, for /meals.
 *
 * @param meals Saved meals in display order.
 * @returns The message text.
 */
export function formatSavedMeals(meals: NumberedMeal[]): string {
  if (meals.length === 0) {
    return "No saved meals yet. /save breakfast saves your last meal.";
  }
  return [
    ...meals.map(savedMealLine),
    "",
    "Send a number or name to log one. /edit 1 shows or changes number 1, /forget 1 deletes it.",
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

type DailyMeal = FullMacros & { name: string };

const dailyLine = (daily: DailyMeal[]) => {
  if (daily.length === 0) return "No daily meals.";
  const meals = daily.map(
    (meal) => `${meal.name} (${formatMacros(meal)})`,
  );
  return `Every day: ${meals.join(", ")}`;
};

const aimSentence = (aim: Macros) =>
  `Each main meal aims for ${kcal(aim.calories)} kcal and ${grams(aim.protein_g)} g protein.`;

const DAILY_COVERS_TARGET =
  "Your daily meals already cover your calorie target, so there is no aim per meal.";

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
    "/plan 4 changes the number. /daily oats marks a saved meal you eat every day.",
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
    "/daily oats, or its number, marks or unmarks a saved meal you eat every day. You still log it when you have it.",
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
  const change = `"${name}" is ${daily ? "now a daily meal. You still log it when you have it" : "no longer a daily meal"}.`;
  if (result.aim) return `${change} ${aimSentence(result.aim)}`;
  return result.reason === "daily_covers_target" ? `${change} ${DAILY_COVERS_TARGET}` : change;
}

/**
 * Per-day overview with the average over earlier days that have meals.
 *
 * @param days Days oldest first, ending with today; `totals` is null for a day without meals.
 *   Today is left out of the average, since what is still to be eaten would pull it down.
 * @param trend The weekly weight trend, or null to leave it out.
 * @returns The message text.
 */
export function formatWeek(
  days: { date: string; totals: SummedMacros | null }[],
  trend: WeightTrend | null = null,
): string {
  const lines = days.map(({ date, totals }) => {
    const value = totals ? listMacros(totals) : "–";
    return `${formatDateLabel(date)}: ${value}`;
  });
  const logged = days.slice(0, -1).flatMap((day) => (day.totals ? [day.totals] : []));
  if (logged.length > 0) {
    const average = (key: "calories" | "protein_g" | "carbs_g" | "fat_g") =>
      logged.reduce((sum, totals) => sum + (totals[key] ?? 0), 0) / logged.length;
    // An average that leaves out some meals would be too low, so then there is none.
    const isComplete = logged.every((totals) => totals.without_carbs_fat === 0);
    const averages = {
      calories: average("calories"),
      protein_g: average("protein_g"),
      carbs_g: isComplete ? average("carbs_g") : null,
      fat_g: isComplete ? average("fat_g") : null,
    };
    lines.push(
      "",
      `Average over ${logged.length} ${logged.length === 1 ? "day" : "days"}, not counting today: ${formatMacros(averages)}`,
    );
  }
  if (trend) lines.push("", formatWeightTrend(trend));
  return lines.join("\n");
}

const MEMORY_LABELS = { food: "Food", place: "Place", recipes: "Recipes", body: "Body" };

// Shown for a note that is not set, since /help does not say what each one is for.
const MEMORY_EXAMPLES: Record<MemorySection, string> = {
  food: "my plates are 27 cm",
  place: "Stockholm, Sweden",
  recipes: "no pork, air fryer",
  body: "178 cm, 74 kg, 31, male",
};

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
    ...sections.map((section) => {
      const text = memory?.[section] || null;
      const line = formatMemorySection(section, text);
      return text ? line : `${line}, e.g. ${MEMORY_EXAMPLES[section]}`;
    }),
    "",
    "/memory food followed by text sets a note. /memory food clear removes it.",
  ].join("\n");
}

/**
 * The weekly weight trend.
 *
 * @param trend The trend.
 * @returns For example "Weight, 7-day average: 81.2 kg, down 0.5 kg from the week before."
 */
export function formatWeightTrend({ average, change }: WeightTrend): string {
  const start = `Weight, 7-day average: ${grams(average)} kg`;
  if (change === null) return `${start}.`;
  if (change === 0) return `${start}, the same as the week before.`;
  return `${start}, ${change > 0 ? "up" : "down"} ${grams(Math.abs(change))} kg from the week before.`;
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
  const logged = `Weight logged: ${grams(kg)} kg`;
  if (!previous) return `${logged}.`;
  const date = formatDateLabel(previous.local_date);
  // Rounded before comparing, so that floating-point dust does not count as a change.
  const change = Math.round((kg - previous.kg) * 10) / 10;
  if (change === 0) return `${logged}, the same as on ${date}.`;
  const direction = change > 0 ? "up" : "down";
  return `${logged}, ${direction} ${grams(Math.abs(change))} kg since ${date}.`;
}

const GOAL_WORDS = {
  lose: "losing weight",
  lean: "getting lean",
  recomp: "body recomposition",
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
    `Send /goal ${calories} ${protein_g} to use them. This is an estimate, not medical advice.`,
  ].join("\n");
}

/**
 * Text for /start and /help, grouped by what the owner wants to do.
 *
 * @param isNew Whether to say where to start, for someone without targets.
 * @returns The message as Telegram HTML: bold headings only, so it must be sent in HTML mode
 *   and must not contain any other angle bracket or ampersand.
 */
export function helpText(isNew = false): string {
  return [
    ...(isNew ? ["New here? Send /targets first to get your daily targets.", ""] : []),
    "<b>Log a meal</b>",
    "Send a photo or describe it, ideally with weights.",
    "Forgot one? Name the day, like 1 jan: mcspicy",
    "Name a restaurant or brand and I'll look it up.",
    "Wrong? Send the correction as your next message.",
    "/undo - undo the last correction or meal",
    "/undo 2, or /undo 1 jan 2 - remove meal 2",
    "",
    "<b>Before you eat</b>",
    "/check mcspicy meal - see the numbers first",
    "/suggest mcdonalds - what to order",
    "",
    "<b>Progress</b>",
    "/today - meals and totals. /day 1 jan for others",
    "/week - the last 7 days",
    "/export - your meals as spreadsheet files",
    "/weight 74.2 - log your weight",
    "",
    "<b>Saved meals</b>",
    "/save breakfast - save the last meal",
    "/meals - list them; send a number to log one",
    "/edit breakfast no butter - change one",
    "/forget breakfast - delete one",
    "",
    "<b>Recipes</b>",
    "/recipe japanese curry - sized to your targets",
    "Reply to change it. /save it to log a portion.",
    "",
    "<b>Settings</b>",
    "/goal 1950 150 - set daily kcal and protein",
    "/targets - get suggested targets",
    "/plan 3 - set main meals a day",
    "/daily oats - mark a saved meal as daily",
    "/summary 2300 - set the daily summary time",
    "/summary - turn the summary off or on",
    "/memory - what I know about you",
  ].join("\n");
}
