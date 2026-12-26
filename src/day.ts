import { addDays } from "./time";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// Full names in English and Swedish. Any of them may be cut to three letters or more.
const MONTH_NAMES =
  "january februari february mars march april may maj june juni july juli august augusti september sept october oktober november december januari".split(
    " ",
  );
const WEEKDAY_NAMES = [
  ["sunday", "söndag"],
  ["monday", "måndag"],
  ["tuesday", "tisdag"],
  ["wednesday", "onsdag"],
  ["thursday", "torsdag"],
  ["friday", "fredag"],
  ["saturday", "lördag"],
];

const isShortFor = (word: string, name: string) => word.length >= 3 && name.startsWith(word);

/** The number of a month, from 1, or null. */
function monthNumber(word: string): number | null {
  const name = MONTH_NAMES.find((full) => isShortFor(word, full));
  if (!name) return null;
  const short = name.slice(0, 3).replace("maj", "may").replace("okt", "oct");
  return MONTHS.indexOf(short) + 1 || null;
}

/** The number of a weekday, from 0 for Sunday, or -1. */
const weekdayNumber = (word: string) =>
  WEEKDAY_NAMES.findIndex((names) => names.some((name) => isShortFor(word, name)));

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** A date as YYYY-MM-DD, or null if there is no such day, as for 31 February. */
function realDate(year: number, month: number, day: number): string | null {
  const pad = (value: number) => String(value).padStart(2, "0");
  const text = `${year}-${pad(month)}-${pad(day)}`;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

/** The latest such day that is not after `today`, or that day of the given year. */
function pastDate(today: string, month: number, day: number, year?: number): string | null {
  const thisYear = Number(today.slice(0, 4));
  // Back far enough for 29 February.
  const years = year === undefined ? Array.from({ length: 9 }, (_, i) => thisYear - i) : [year];
  for (const candidate of years) {
    const date = realDate(candidate, month, day);
    if (date !== null && date <= today) return date;
  }
  return null;
}

/**
 * Read the name of a day that is not in the future, in English or Swedish.
 *
 * @param text For example "yesterday", "2 days ago", "thursday", "1 jan", "jan 1", "24/12",
 *   "1 jan 2026" or "2026-01-01".
 * @param today The calendar date, YYYY-MM-DD, that the words count from.
 * @returns The date as YYYY-MM-DD, or null if the text is not the name of such a day. A day
 *   without a year, and a weekday, is the latest one, today included. "Last monday" is never
 *   today.
 */
export function parseDay(text: string, today: string): string | null {
  const phrase = text.trim().toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(today|idag|i dag)$/.test(phrase)) return today;
  if (/^(yesterday|igår|i går)$/.test(phrase)) return addDays(today, -1);
  if (/^(the )?day before yesterday$|^(i )?förrgår$/.test(phrase)) return addDays(today, -2);
  const ago = /^(\d{1,3}) (?:days? ago|dag(?:ar)? sed?an?)$/.exec(phrase);
  if (ago) return addDays(today, -Number(ago[1]));

  // "Sat 19 dec", as the bot writes days. A weekday that does not fit is a mistake to ask about.
  const both = /^(\p{L}+) (?=\d)(.+)$/u.exec(phrase);
  const named = both ? weekdayNumber(both[1]!) : -1;
  if (both && named !== -1) {
    const date = parseDay(both[2]!, today);
    return date !== null && weekdayOf(date) === named ? date : null;
  }

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(phrase);
  if (iso) return pastDate(today, Number(iso[2]), Number(iso[3]), Number(iso[1]));
  const slashed = /^(\d{1,2})\/(\d{1,2})$/.exec(phrase);
  if (slashed) return pastDate(today, Number(slashed[2]), Number(slashed[1]));

  const dated =
    /^(?:on |the |den )*(\d{1,2})(?:st|nd|rd|th|:e)? (?:of )?(\p{L}+)(?: (\d{4}))?$/u.exec(phrase) ??
    /^(?:on )?(\p{L}+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/u.exec(phrase);
  if (dated) {
    const [, first = "", second = "", year] = dated;
    const [day, word] = /^\d/.test(first) ? [first, second] : [second, first];
    const month = monthNumber(word);
    if (month === null) return null;
    return pastDate(today, month, Number(day), year === undefined ? undefined : Number(year));
  }

  // "I måndags" is last Monday, and the "s" belongs to that. "Fridays" is a restaurant.
  const last = /^(?:last|i) (.+)$/.exec(phrase);
  const word = last ? last[1]!.replace(/(?<=dag)s$/, "") : phrase.replace(/^(?:on|på) /, "");
  const weekday = weekdayNumber(word);
  if (weekday === -1) return null;
  const back = (weekdayOf(today) - weekday + 7) % 7;
  return addDays(today, -(back === 0 && last ? 7 : back));
}

/**
 * Split a message that starts with a day and a colon, such as "1 jan: mcspicy".
 *
 * @param text Text as typed.
 * @param today The calendar date it was sent on, YYYY-MM-DD.
 * @returns The day as YYYY-MM-DD and what follows, or null if the text does not start that way.
 */
export function splitDay(text: string, today: string): { date: string; rest: string } | null {
  const match = /^([^:\n]{3,30}):\s*(\S[\s\S]*)$/.exec(text.trim());
  const date = match && parseDay(match[1]!, today);
  return date ? { date, rest: match[2]! } : null;
}

/**
 * Name a day so that `parseDay` reads it back.
 *
 * @param date The day, YYYY-MM-DD, not in the future.
 * @param today The calendar date, YYYY-MM-DD.
 * @returns For example "1 jan", with the year if it is not the latest such day.
 */
export function nameDay(date: string, today: string): string {
  const short = `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
  return parseDay(short, today) === date ? short : `${short} ${date.slice(0, 4)}`;
}
