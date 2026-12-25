import type { MealRow } from "./db";

/** The columns of a meal that an export uses. */
export type ExportMeal = Pick<
  MealRow,
  "local_date" | "logged_at" | "description" | "calories" | "protein_g"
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

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * Build the two files of an export: every meal, and the totals of each day with a meal.
 *
 * Numbers are whole, because a spreadsheet set to Swedish does not read "42.5" as a number.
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
  const days = new Map<string, { count: number; calories: number; protein_g: number }>();
  for (const meal of meals) {
    const day = days.get(meal.local_date) ?? { count: 0, calories: 0, protein_g: 0 };
    day.count += 1;
    day.calories += meal.calories;
    day.protein_g += meal.protein_g;
    days.set(meal.local_date, day);
  }
  const dates = [...days.keys()];
  const period = `${dates[0]}-to-${dates.at(-1)}`;

  return [
    {
      name: `meals-${period}.csv`,
      caption: `Every meal: ${plural(meals.length, "meal")}`,
      content: csv([
        ["Date", "Time", "Meal", "Calories (kcal)", "Protein (g)"],
        ...meals.map((meal) => [
          meal.local_date,
          clock.format(meal.logged_at * 1000),
          textCell(meal.description),
          Math.round(meal.calories),
          Math.round(meal.protein_g),
        ]),
      ]),
    },
    {
      name: `days-${period}.csv`,
      caption: `Daily totals: ${plural(days.size, "day")}. Days with nothing logged are left out.`,
      content: csv([
        ["Date", "Meals", "Calories (kcal)", "Protein (g)"],
        ...[...days].map(([date, day]) => [
          date,
          day.count,
          Math.round(day.calories),
          Math.round(day.protein_g),
        ]),
      ]),
    },
  ];
}
