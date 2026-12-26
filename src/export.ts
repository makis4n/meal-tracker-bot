import type { MealRow, WeightRow } from "./db";
import { sumIfKnown } from "./nutrition";
import { localDate, mealDate } from "./time";

/** The columns of a meal that an export uses. */
export type ExportMeal = Pick<
  MealRow,
  "local_date" | "logged_at" | "description" | "calories" | "protein_g" | "carbs_g" | "fat_g"
>;

export interface ExportFile {
  name: string;
  caption: string;
  content: string;
}

/**
 * Parse how far back to export.
 *
 * @param args Arguments of /export: none, or a number of days such as "30" or "30 days".
 * @returns The number of days counting today, "all" when none is given, or null if the
 *   arguments are not understood.
 */
export function parseExportDays(args: string[]): number | "all" | null {
  if (args.length === 0) return "all";
  const match = /^(\d{1,4})(?: ?days?)?$/i.exec(args.join(" "));
  return Number(match?.[1]) || null;
}

// Excel reads a CSV file as UTF-8 only when it starts with this, and names hold å, ä and ö.
const BYTE_ORDER_MARK = "\uFEFF";

/** Quote a text cell. One that a spreadsheet would run as a formula is marked as text. */
function textCell(text: string): string {
  const safe = /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

const csv = (rows: (string | number)[][]) =>
  BYTE_ORDER_MARK + rows.map((row) => `${row.join(",")}\r\n`).join("");

/** A whole number, or an empty cell for a figure that is not known. */
const wholeCell = (value: number | null) => (value === null ? "" : Math.round(value));

const NUTRITION_HEADERS = ["Calories (kcal)", "Protein (g)", "Carbs (g)", "Fat (g)"];

/** The cells under `NUTRITION_HEADERS`, summed over the given meals. */
const nutritionCells = (meals: ExportMeal[]) => [
  wholeCell(meals.reduce((total, meal) => total + meal.calories, 0)),
  wholeCell(meals.reduce((total, meal) => total + meal.protein_g, 0)),
  wholeCell(sumIfKnown(meals, "carbs_g")),
  wholeCell(sumIfKnown(meals, "fat_g")),
];

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * Build the two files of an export: every meal, and the totals of each day with a meal.
 *
 * Numbers are whole, because a spreadsheet set to Swedish does not read "42.5" as a number.
 * The time is empty for a meal logged on another day than it was eaten.
 * Carbs and fat are empty for a meal from before they were tracked, and for a day with one.
 *
 * @param meals The meals, oldest first. At least one.
 * @param timeZone IANA timezone name for the times.
 * @returns The meals file, then the days file.
 * @throws RangeError if the timezone is unknown.
 */
export function buildExport(meals: ExportMeal[], timeZone: string): [ExportFile, ExportFile] {
  // One formatter for all rows: making one is slow, and an export can hold years of meals.
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const days = new Map<string, ExportMeal[]>();
  for (const meal of meals) {
    const day = days.get(meal.local_date);
    if (day) day.push(meal);
    else days.set(meal.local_date, [meal]);
  }
  const dates = [...days.keys()];
  const period = `${dates[0]}-to-${dates.at(-1)}`;

  return [
    {
      name: `meals-${period}.csv`,
      caption: `Every meal: ${plural(meals.length, "meal")}`,
      content: csv([
        ["Date", "Time", "Meal", ...NUTRITION_HEADERS],
        ...meals.map((meal) => [
          meal.local_date,
          // By the calendar too: until days ran from 04:00, that is how meals were dated.
          [mealDate, localDate].some((day) => day(meal.logged_at, timeZone) === meal.local_date)
            ? clock.format(meal.logged_at * 1000)
            : "",
          textCell(meal.description),
          ...nutritionCells([meal]),
        ]),
      ]),
    },
    {
      name: `days-${period}.csv`,
      caption: `Daily totals: ${plural(days.size, "day")}. Days with nothing logged are left out.`,
      content: csv([
        ["Date", "Meals", ...NUTRITION_HEADERS],
        ...[...days].map(([date, day]) => [date, day.length, ...nutritionCells(day)]),
      ]),
    },
  ];
}

/**
 * Build the file of logged weights.
 *
 * In grams, because a whole number is read as a number by every spreadsheet, and "81.4" is not
 * by one set to Swedish.
 *
 * @param weights The weights, oldest first. At least one.
 * @returns The file.
 */
export function buildWeightExport(weights: Pick<WeightRow, "local_date" | "kg">[]): ExportFile {
  return {
    name: `weights-${weights[0]!.local_date}-to-${weights.at(-1)!.local_date}.csv`,
    caption: `Weights: ${plural(weights.length, "day")}, in grams so that every spreadsheet reads them as numbers.`,
    content: csv([
      ["Date", "Weight (g)"],
      ...weights.map(({ local_date, kg }) => [local_date, Math.round(kg * 1000)]),
    ]),
  };
}
