import type { Targets } from "./db";
import type { MealEstimate } from "./estimate";

interface Macros {
  calories: number;
  protein_g: number;
}

interface NamedMeal extends Macros {
  description: string;
}

const MAX_ITEM_LINES = 12;

const kcal = (value: number) => Math.round(value).toLocaleString("en-US");
const grams = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });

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
  meal: Macros & Pick<MealEstimate, "description" | "items" | "confidence" | "note">;
  dayLabel: string;
  totals: Macros;
  targets: Targets | null;
  /** True when an existing meal was changed, so the owner can see nothing was added. */
  updated?: boolean;
}): string {
  const { meal } = input;
  const shown =
    meal.items.length > MAX_ITEM_LINES ? meal.items.slice(0, MAX_ITEM_LINES - 1) : meal.items;
  const hidden = meal.items.length - shown.length;
  return [
    ...(input.updated ? ["Updated the meal you logged earlier."] : []),
    `${meal.description}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein`,
    ...shown.map(
      (item) =>
        `• ${item.name}, ${grams(item.grams)} g: ${kcal(item.calories)} kcal, ${grams(item.protein_g)} g`,
    ),
    ...(hidden > 0 ? [`…and ${hidden} more`] : []),
    [`Confidence: ${meal.confidence}.`, meal.note].filter(Boolean).join(" "),
    "",
    formatTotalsLine(input.dayLabel, input.totals, input.targets),
    "Reply to this message to correct it.",
  ].join("\n");
}

/**
 * Reply for a recipe.
 *
 * @param input.title Name of the dish.
 * @param input.portions Number of portions the batch makes.
 * @param input.portion One portion's totals.
 * @param input.batch The whole batch's totals.
 * @param input.ingredients Ingredients with raw weights for the whole batch.
 * @param input.steps Method, in order.
 * @param input.note Caveat, or an empty string.
 * @param input.aim What a portion was aimed at, or null if no targets are set.
 * @returns The message text.
 */
export function formatRecipeReply(input: {
  title: string;
  portions: number;
  portion: Macros;
  batch: Macros;
  ingredients: { name: string; grams: number }[];
  steps: string[];
  note: string;
  aim: Macros | null;
}): string {
  const { portion, batch, aim } = input;
  const aimText = aim ? ` (aim ${kcal(aim.calories)} kcal, ${grams(aim.protein_g)} g)` : "";
  return [
    input.title,
    `Makes ${input.portions} ${input.portions === 1 ? "portion" : "portions"}. Each: ${kcal(portion.calories)} kcal, ${grams(portion.protein_g)} g protein${aimText}`,
    `Whole batch: ${kcal(batch.calories)} kcal, ${grams(batch.protein_g)} g protein`,
    "",
    "Ingredients (whole batch, raw weights)",
    ...input.ingredients.map((item) => `• ${item.name}, ${grams(item.grams)} g`),
    "",
    "Method",
    ...input.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
    ...(input.note ? [`Note: ${input.note}`, ""] : []),
    ...(aim
      ? []
      : ["No targets set, so portions are not sized to a goal. /goal 2200 150 sets them."]),
    "Reply /save <name> to keep one portion as a saved meal.",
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
  const lines = meals.map(
    (meal) => `• ${meal.description}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g`,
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

type NumberedMeal = Macros & { name: string; number: number };

const savedMealLine = (meal: NumberedMeal) =>
  `${meal.number}. ${meal.name}: ${kcal(meal.calories)} kcal, ${grams(meal.protein_g)} g protein`;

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
    "",
    "<b>Fix a mistake</b>",
    "Send the correction as your next message, or reply to the estimate.",
    "/undo - remove the last meal",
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
    "/recipe kimchi fried rice 840g chicken breast - a recipe with portions sized to your targets",
    "Reply /save kimchi fried rice to keep one portion as a saved meal.",
    "",
    "<b>Settings</b>",
    "/goal 2200 150 - set daily calorie and protein targets",
    "/summary 2030 - set the time of the daily summary",
    "/summary - turn the summary off or on",
  ].join("\n");
}
