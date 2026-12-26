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

/**
 * Minutes since local midnight (0-1439) of an instant in a timezone.
 *
 * @param date The instant.
 * @param timeZone IANA timezone name.
 * @returns The local time of day in minutes.
 * @throws RangeError if the timezone is unknown.
 */
export function localMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return part("hour") * 60 + part("minute");
}

/**
 * Parse a time of day. The colon is optional: "21", "7:30", "730", "21:05" and "2105" all work.
 * One or two digits are an hour; with three or four, the last two are the minutes.
 *
 * @param text Text to parse.
 * @returns Minutes since midnight, or null if the text is not a valid 24-hour time.
 */
export function parseClock(text: string): number | null {
  const match = /^(\d{1,2})(?::?(\d{2}))?$/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? "0");
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
}

/**
 * Format minutes since midnight as a 24-hour time.
 *
 * @param minutes Minutes since midnight.
 * @returns For example "07:30".
 */
export function formatClock(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

// A snack at half past midnight belongs to the evening before it.
const DAY_STARTS_AT_HOUR = 4;

/**
 * The day that something eaten at an instant counts towards. A day runs from 04:00 to 04:00.
 *
 * @param unixSeconds Instant in unix seconds.
 * @param timeZone IANA timezone name.
 * @returns The date as YYYY-MM-DD.
 * @throws RangeError if the timezone is unknown.
 */
export function mealDate(unixSeconds: number, timeZone: string): string {
  const date = localDate(unixSeconds, timeZone);
  const hour = localHour(new Date(unixSeconds * 1000), timeZone);
  return hour < DAY_STARTS_AT_HOUR ? addDays(date, -1) : date;
}

/**
 * An instant in words, for telling the model when a message was sent.
 *
 * @param unixSeconds Instant in unix seconds.
 * @param timeZone IANA timezone name.
 * @returns For example "Friday 18 December 2026 at 09:00".
 * @throws RangeError if the timezone is unknown.
 */
export function describeInstant(unixSeconds: number, timeZone: string): string {
  const at = new Date(unixSeconds * 1000);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  const clock = formatClock(localMinutes(at, timeZone));
  return `${part("weekday")} ${part("day")} ${part("month")} ${part("year")} at ${clock}`;
}
