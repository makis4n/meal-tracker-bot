import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { addMember } from "../src/db";
import { buildExport, parseExportDays, type ExportMeal } from "../src/export";
import { at, createBot, estimateOf, meals, OWNER } from "./helpers";

const FRIEND = 777;
const ZONE = "Europe/Stockholm";
const MEALS_HEADER = "Date,Time,Meal,Calories (kcal),Protein (g),Carbs (g),Fat (g)";
const DAYS_HEADER = "Date,Meals,Calories (kcal),Protein (g),Carbs (g),Fat (g)";
const USAGE = "Usage: /export sends every meal. /export 30 sends the last 30 days.";

/** The lines of a file, after checking its byte order mark and line endings. */
function linesOf(content: string | undefined): string[] {
  expect(content?.startsWith("\uFEFF")).toBe(true);
  expect(content?.endsWith("\r\n")).toBe(true);
  return content!.slice(1, -2).split("\r\n");
}

async function log(
  bot: ReturnType<typeof createBot>,
  name: string,
  calories: number,
  protein: number,
  iso: string,
  userId = OWNER,
) {
  bot.estimator.willReturn(estimateOf(name, calories, protein, 60.4, 20));
  await bot.send({
    from: { id: userId },
    chat: { id: userId, type: "private" },
    photo: [{ file_id: name, width: 800, height: 600 }],
    date: at(iso),
  });
}

describe("/export", () => {
  it("sends every meal and the totals of each logged day, oldest first", async () => {
    const bot = createBot();
    await log(bot, "Salmon and rice", 710, 45, "2026-12-21T18:00:00Z");
    await log(bot, "Chicken curry", 640, 42, "2026-12-21T11:30:00Z");
    await log(bot, "Köttbullar, potatis", 800, 38, "2025-07-01T10:05:00Z");
    bot.telegram.sent = [];

    await bot.send({ text: "/export", date: at("2026-12-21T19:00:00Z") });

    expect(bot.telegram.sent).toEqual([]);
    const [mealsFile, daysFile, ...rest] = bot.telegram.documents;
    expect(rest).toEqual([]);
    expect(mealsFile).toMatchObject({
      chatId: OWNER,
      name: "meals-2025-07-01-to-2026-12-21.csv",
      caption: "Every meal: 3 meals",
    });
    expect(linesOf(mealsFile?.content)).toEqual([
      MEALS_HEADER,
      // Local time, in summer and in winter.
      '2025-07-01,12:05,"Köttbullar, potatis",800,38,60,20',
      '2026-12-21,12:30,"Chicken curry",640,42,60,20',
      '2026-12-21,19:00,"Salmon and rice",710,45,60,20',
    ]);
    expect(daysFile).toMatchObject({
      chatId: OWNER,
      name: "days-2025-07-01-to-2026-12-21.csv",
      caption: "Daily totals: 2 days. Days with nothing logged are left out.",
    });
    expect(linesOf(daysFile?.content)).toEqual([
      DAYS_HEADER,
      "2025-07-01,1,800,38,60,20",
      "2026-12-21,2,1350,87,121,40",
    ]);
  });

  it("limits the export to a number of days, counting today", async () => {
    const bot = createBot();
    await log(bot, "Too old", 100, 1, "2026-12-19T02:59:00Z");
    // 04:00 in Stockholm, when a new day starts.
    await log(bot, "First day", 200, 2, "2026-12-19T03:00:00Z");
    await log(bot, "Today", 300, 3, "2026-12-21T07:00:00Z");

    await bot.send({ text: "/export 3" });

    expect(linesOf(bot.telegram.documents[0]?.content)).toEqual([
      MEALS_HEADER,
      '2026-12-19,04:00,"First day",200,2,60,20',
      '2026-12-21,08:00,"Today",300,3,60,20',
    ]);
    expect(linesOf(bot.telegram.documents[1]?.content)).toHaveLength(3);
  });

  it.each(["0", "abc", "-3", "30 weeks", "12345", "1.5"])("explains itself on %j", async (arg) => {
    const bot = createBot();
    await log(bot, "Lunch", 500, 30, "2026-12-21T10:00:00Z");

    await bot.send({ text: `/export ${arg}` });

    expect(bot.telegram.lastText).toBe(USAGE);
    expect(bot.telegram.documents).toEqual([]);
  });

  it("says so when there is nothing to export", async () => {
    const bot = createBot();

    await bot.send({ text: "/export" });
    expect(bot.telegram.lastText).toBe("No meals logged yet.");

    await log(bot, "Old", 500, 30, "2026-12-01T10:00:00Z");
    await bot.send({ text: "/export 7" });
    expect(bot.telegram.lastText).toBe("No meals logged since Tue 15 Dec.");
    expect(bot.telegram.documents).toEqual([]);
  });

  it("gives each person only their own meals", async () => {
    const bot = createBot();
    await addMember(env.DB, FRIEND, "Anna", at("2026-12-20T10:00:00Z"));
    await log(bot, "Owner lunch", 500, 30, "2026-12-21T10:00:00Z");
    await log(bot, "Friend lunch", 600, 20, "2026-12-21T10:00:00Z", FRIEND);

    await bot.send({
      from: { id: FRIEND },
      chat: { id: FRIEND, type: "private" },
      text: "/export",
    });

    expect(bot.telegram.documents.map((file) => file.chatId)).toEqual([FRIEND, FRIEND]);
    expect(linesOf(bot.telegram.documents[0]?.content)).toEqual([
      MEALS_HEADER,
      '2026-12-21,11:00,"Friend lunch",600,20,60,20',
    ]);
  });

  it("says so when Telegram rejects a file, and changes nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await log(bot, "Lunch", 500, 30, "2026-12-21T10:00:00Z");
    const before = await meals();
    bot.telegram.documentError = new Error("Telegram sendDocument failed: 400 Bad Request");

    await bot.send({ text: "/export" });

    expect(bot.telegram.lastText).toBe("Couldn't send the export. Try again.");
    expect(logged).toHaveBeenCalledOnce();
    expect(await meals()).toEqual(before);
    logged.mockRestore();
  });
});

describe("parseExportDays", () => {
  it.each([
    [[], "all"],
    [["30"], 30],
    [["1", "day"], 1],
    [["30", "Days"], 30],
    [["30days"], 30],
    [["0"], null],
    [["last", "30"], null],
  ])("reads %j as %j", (args, expected) => {
    expect(parseExportDays(args)).toBe(expected);
  });
});

describe("buildExport", () => {
  const meal = (fields: Partial<ExportMeal>): ExportMeal => ({
    local_date: "2026-12-21",
    logged_at: at("2026-12-21T11:00:00Z"),
    description: "Lunch",
    calories: 500,
    protein_g: 30,
    carbs_g: 60,
    fat_g: 20,
    ...fields,
  });

  it("sums a day before rounding", () => {
    const [, days] = buildExport(
      [meal({ calories: 100.4, protein_g: 10.4 }), meal({ calories: 100.4, protein_g: 10.4 })],
      ZONE,
    );

    expect(linesOf(days.content)[1]).toBe("2026-12-21,2,201,21,120,40");
  });

  it.each([
    ['7" pizza', '"7"" pizza"'],
    ["Rice\nand beans", '"Rice\nand beans"'],
    ['=HYPERLINK("http://x.test")', `"'=HYPERLINK(""http://x.test"")"`],
    [" +1", `"' +1"`],
    ["@SUM(A1)", `"'@SUM(A1)"`],
    ["-2 eggs", `"'-2 eggs"`],
    ["Fish - fried", '"Fish - fried"'],
  ])("writes the name %j safely", (description, cell) => {
    const [file] = buildExport([meal({ description })], ZONE);

    expect(linesOf(file.content)[1]).toBe(`2026-12-21,12:00,${cell},500,30,60,20`);
  });

  it("leaves unknown carbs and fat empty, for the meal and for its whole day", () => {
    const [mealsFile, daysFile] = buildExport(
      [
        meal({ local_date: "2026-12-20", carbs_g: 0, fat_g: 0 }),
        meal({ carbs_g: null, fat_g: null }),
        meal({}),
      ],
      ZONE,
    );

    expect(linesOf(mealsFile.content).slice(1)).toEqual([
      // Logged the day after, so the time says nothing about when it was eaten.
      '2026-12-20,,"Lunch",500,30,0,0',
      '2026-12-21,12:00,"Lunch",500,30,,',
      '2026-12-21,12:00,"Lunch",500,30,60,20',
    ]);
    expect(linesOf(daysFile.content).slice(1)).toEqual([
      "2026-12-20,1,500,30,0,0",
      "2026-12-21,2,1000,60,,",
    ]);
  });

  it("keeps the time of a night meal, dated by either rule", () => {
    const logged_at = at("2026-12-20T23:20:00Z");
    const [file] = buildExport(
      [meal({ logged_at, local_date: "2026-12-20" }), meal({ logged_at, local_date: "2026-12-21" })],
      ZONE,
    );

    expect(linesOf(file.content).slice(1).map((line) => line.split(",").slice(0, 2))).toEqual([
      ["2026-12-20", "00:20"],
      ["2026-12-21", "00:20"],
    ]);
  });

  it("counts one meal and one day in the singular", () => {
    const [mealsFile, daysFile] = buildExport([meal({})], ZONE);

    expect(mealsFile.caption).toBe("Every meal: 1 meal");
    expect(daysFile.caption).toMatch(/^Daily totals: 1 day\./);
  });
});
