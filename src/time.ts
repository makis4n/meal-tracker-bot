/**
 * Calendar date of an instant in a timezone.
 *
 * @param unixSeconds Instant in unix seconds.
 * @param timeZone IANA timezone name.
 * @returns The date as YYYY-MM-DD.
 * @throws RangeError if the timezone is unknown.
 */
export function localDate(unixSeconds: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(unixSeconds * 1000));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * Hour of day (0-23) of an instant in a timezone.
 *
 * @param date The instant.
 * @param timeZone IANA timezone name.
 * @returns The local hour.
 * @throws RangeError if the timezone is unknown.
 */
export function localHour(date: Date, timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(date),
  );
}

/**
 * Shift a calendar date by a number of days.
 *
 * @param localDate Date as YYYY-MM-DD.
 * @param n Days to add; may be negative.
 * @returns The shifted date as YYYY-MM-DD.
 */
export function addDays(localDate: string, n: number): string {
  const date = new Date(`${localDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}
