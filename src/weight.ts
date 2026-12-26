import { addDays } from "./time";

// Fewer weigh-ins than this say more about the day than about the week.
const MIN_ENTRIES = 3;

/** The average weight of a week, and how it compares with the week before. */
export interface WeightTrend {
  /** Average of the last seven days, in kilograms with one decimal. */
  average: number;
  /** That minus the average of the seven days before, or null if those have too few entries. */
  change: number | null;
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/**
 * Work out the weekly trend, which hides the day-to-day swings of a single weigh-in.
 *
 * @param entries Weights of at least the last 14 days, in any order.
 * @param today Local date, YYYY-MM-DD.
 * @returns The trend, or null if the last seven days have fewer than three entries.
 */
export function weightTrend(
  entries: { local_date: string; kg: number }[],
  today: string,
): WeightTrend | null {
  const averageOf = (from: string, to: string) => {
    const kgs = entries.filter((e) => e.local_date >= from && e.local_date <= to).map((e) => e.kg);
    if (kgs.length < MIN_ENTRIES) return null;
    return oneDecimal(kgs.reduce((sum, kg) => sum + kg, 0) / kgs.length);
  };
  const average = averageOf(addDays(today, -6), today);
  if (average === null) return null;
  const before = averageOf(addDays(today, -13), addDays(today, -7));
  return { average, change: before === null ? null : oneDecimal(average - before) };
}
