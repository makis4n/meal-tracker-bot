import { describe, expect, it, vi } from "vitest";
import { EstimateError, type MealEstimate } from "../src/estimate";
import type { TelegramMessage } from "../src/telegram";
import {
  at,
  createBot,
  estimateOf,
  meals,
  notAMeal,
  NOTHING_STORED,
  OWNER,
  rowCounts,
  STRANGER,
} from "./helpers";

const USAGE = "Usage: /check mcspicy meal upsize, or send a photo with /check as its caption.";
const NOT_FOUND = "I couldn't find a meal in that. Send a photo or describe what you ate.";
const FAILED = "Couldn't estimate that. Try again, or describe it in more detail.";
const UNREADABLE = "I can't read that file. Send it as a photo instead.";
const IN_CAPTION =
  "Only /check works as a photo caption. Send other commands as text.";
const REPLY_HINT =
  'Send "log it" to log that meal, say what to change in it, or /check another.';

const photo = [{ file_id: "p1", width: 800, height: 600 }];
const image = { base64: "AQID", mediaType: "image/png" };

const twoItems: MealEstimate = {
  is_meal: true,
  description: "Chicken and rice",
  items: [
    { name: "Chicken", grams: 150, calories: 247.4, protein_g: 46.26 },
    { name: "Rice", grams: 200, calories: 260.4, protein_g: 5.33 },
  ],
  confidence: "high",
  note: "Oil is a guess.",
  source: "",
};

/** The tables that hold anything a command could leave behind. */
const NOTHING_KEPT = { meals: 0, meal_messages: 0, saved_meals: 0, recipes: 0, recipe_messages: 0 };

/** Log one meal. Sent as a photo, which is always a new meal. */
async function log(
  bot: ReturnType<typeof createBot>,
  name: string,
  calories: number,
  protein: number,
  iso = "2026-12-21T11:00:00Z",
) {
  bot.estimator.willReturn(estimateOf(name, calories, protein));
  await bot.send({ photo: [{ file_id: name, width: 800, height: 600 }], date: at(iso) });
}

describe("/check as text", () => {
  it.each([
    ["the words after the command", "/check burger and fries", "burger and fries"],
    ["line breaks after the command", "/check burger\nand fries", "burger\nand fries"],
    ["the words after a command with the bot's name", "/check@SomeBot x", "x"],
  ])("estimates %s", async (_label, text, passed) => {
    const { send, estimator } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({ text });

    expect(estimator.estimates).toEqual([{ text: passed }]);
  });

  it("sends the typing indicator", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({ text: "/check burger" });

    expect(telegram.actions).toEqual([OWNER]);
  });

  it("replies with the meal and what today would come to against the targets", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 1950 150" });
    await log(bot, "Lunch", 900, 40);
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));

    await bot.send({ text: "/check burger" });

    expect(bot.telegram.sent.at(-1)).toMatchObject({ chatId: OWNER, replyTo: 3 });
    expect(bot.telegram.lastText).toBe(
      [
        "Burger: 650 kcal, 45 g protein",
        "• Burger, 100 g: 650 kcal, 45 g protein",
        "Confidence: medium.",
        "",
        "Not logged. Today with it: 1,550 / 1,950 kcal · 85 / 150 g protein",
        'Send "log it" to log it.',
      ].join("\n"),
    );
  });

  it("sums the items in code, rounding after adding, and shows no targets when none are set", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(twoItems);

    await send({ text: "/check chicken and rice" });

    expect(telegram.lastText).toBe(
      [
        "Chicken and rice: 508 kcal, 51.6 g protein",
        "• Chicken, 150 g: 247 kcal, 46.3 g protein",
        "• Rice, 200 g: 260 kcal, 5.3 g protein",
        "Confidence: high. Oil is a guess.",
        "",
        "Not logged. Today with it: 508 kcal · 51.6 g protein",
        'Send "log it" to log it.',
      ].join("\n"),
    );
  });

  it("adds only what is logged on the message's local date", async () => {
    const bot = createBot();
    await log(bot, "Yesterday", 800, 30, "2026-12-21T11:00:00Z");
    // 04:30 on the 22nd in Stockholm.
    await log(bot, "Early snack", 200, 10, "2026-12-22T03:30:00Z");
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));

    await bot.send({ text: "/check burger", date: at("2026-12-22T11:00:00Z") });

    expect(bot.telegram.lastText).toContain("Today with it: 850 kcal · 55 g protein");
  });

  it("stores nothing and leaves /today as it was", async () => {
    const bot = createBot();
    await log(bot, "Lunch", 900, 40);
    await bot.send({ text: "/today" });
    const before = { rows: await rowCounts(), today: bot.telegram.lastText };
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));

    await bot.send({ text: "/check burger" });
    const after = await rowCounts();
    await bot.send({ text: "/today" });

    expect(after).toEqual({
      ...before.rows,
      processed_updates: before.rows.processed_updates! + 1,
      // What was shown is kept, so that it can be logged.
      asides: 1,
    });
    expect(bot.telegram.lastText).toBe(before.today);
  });

  it.each(["/check", "/check   "])("answers %j with the usage line without estimating", async (text) => {
    const { send, estimator, telegram } = createBot();

    await send({ text });

    expect(telegram.sent.map((m) => m.text)).toEqual([USAGE]);
    expect(estimator.estimates).toEqual([]);
  });

  it("says so when the text is not a meal", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(notAMeal);

    await send({ text: "/check the weather" });

    expect(telegram.sent).toMatchObject([{ text: NOT_FOUND, replyTo: 1 }]);
    expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
  });

  it.each([
    ["an EstimateError", new EstimateError("timeout")],
    ["a plain Error", new Error("boom")],
  ])("says the estimate failed on %s", async (_label, failure) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(failure);

    await expect(send({ text: "/check burger" })).resolves.toBeDefined();

    expect(telegram.sent).toMatchObject([{ text: FAILED, replyTo: 1 }]);
    expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
  });
});

describe("after a /check", () => {
  /** Lunch logged (messages 1 and 1000), then a check (messages 2 and 1001). */
  async function checkedAfterLunch() {
    const bot = createBot();
    await log(bot, "Lunch", 900, 40);
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));
    await bot.send({ text: "/check burger" });
    return bot;
  }

  it.each([
    ["the check answer", 1001],
    ["the /check message", 2],
  ])("changes the check on a reply to %s, and logs it as last shown", async (_label, target) => {
    const bot = await checkedAfterLunch();
    const before = await meals();
    bot.estimator.willInterpret({
      target: "previous_meal",
      estimate: estimateOf("Burger, no fries", 450, 40),
    });

    await bot.send({ text: "no fries", reply_to_message: bot.replyTo(target) });

    expect(bot.estimator.interpretations).toMatchObject([
      { previous: { description: "Burger" }, text: "no fries", checked: true },
    ]);
    expect(bot.telegram.lastText).toContain("Burger, no fries: 450 kcal");
    expect(bot.telegram.lastText).toContain("Not logged. Today with it: 1,350 kcal");
    expect(await meals()).toEqual(before);

    await bot.send({ text: "log it" });
    expect((await meals()).at(-1)).toMatchObject({
      description: "Burger, no fries",
      user_text: "burger; no fries",
    });
  });

  it("keeps the check when a reply to it makes no sense", async () => {
    const bot = await checkedAfterLunch();
    bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });

    await bot.send({ text: "hello", reply_to_message: bot.replyTo(1001) });
    expect(bot.telegram.lastText).toBe(REPLY_HINT);

    await bot.send({ text: "log it" });
    expect((await meals()).at(-1)).toMatchObject({ description: "Burger" });
  });

  it("corrects the meal once the check is logged, also in a reply to the check", async () => {
    const bot = await checkedAfterLunch();
    await bot.send({ text: "log it" });
    bot.estimator.willReturn(estimateOf("Burger, no fries", 450, 40));

    await bot.send({ text: "no fries", reply_to_message: bot.replyTo(1001) });

    expect((await meals()).map((m) => m.calories)).toEqual([900, 450]);
    expect(bot.telegram.lastText).toMatch(/^Updated your earlier meal\./);
  });

  it.each([
    ["a plain message", {}],
    ["a reply", { reply: true }],
  ])("logs what was checked when %s says it was eaten, and only once", async (_label, how) => {
    const bot = await checkedAfterLunch();
    bot.estimator.willInterpret({
      target: "ate_checked",
      estimate: estimateOf("Burger, no fries", 450, 40),
    });

    await bot.send({
      text: "had it without the fries",
      ...("reply" in how ? { reply_to_message: bot.replyTo(1001) } : {}),
    });

    expect((await meals()).map((m) => m.description)).toEqual(["Lunch", "Burger, no fries"]);
    await bot.send({ text: "log it" });
    expect(bot.telegram.lastText).toBe("That one is already logged.");
    expect(await meals()).toHaveLength(2);
  });

  it("keeps the day that was named for it", async () => {
    const bot = await checkedAfterLunch();
    bot.estimator.willInterpret({
      target: "previous_meal",
      estimate: { ...estimateOf("Burger", 650, 45), days_ago: 1 },
    });

    await bot.send({ text: "for yesterday" });
    expect(bot.telegram.lastText).toContain("Not logged. Sun 20 Dec with it: 650 kcal");
    await bot.send({ text: "log it" });

    expect((await meals()).at(-1)).toMatchObject({ description: "Burger", local_date: "2026-12-20" });
  });

  it("changes the check on a plain message about it", async () => {
    const bot = await checkedAfterLunch();
    const before = await meals();
    bot.estimator.willInterpret({
      target: "previous_meal",
      estimate: estimateOf("Double burger", 900, 75),
    });

    await bot.send({ text: "double patty instead" });

    expect(bot.estimator.interpretations).toMatchObject([
      { text: "double patty instead", previous: { description: "Burger" }, checked: true },
    ]);
    expect(bot.telegram.lastText).toContain("Double burger: 900 kcal");
    expect(bot.telegram.lastText).toContain("Not logged.");
    expect(await meals()).toEqual(before);
  });

  it("does not offer a plain message after a check as a correction of the earlier meal", async () => {
    const bot = await checkedAfterLunch();
    const before = await meals();
    bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });

    await bot.send({ text: "without fries" });

    expect(bot.estimator.interpretations).toMatchObject([{ previous: { description: "Burger" } }]);
    expect(await meals()).toEqual(before);
  });

  it("logs a meal described after a check as a new meal", async () => {
    const bot = await checkedAfterLunch();
    bot.estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Apple", 80, 0) });

    await bot.send({ text: "an apple" });

    expect((await meals()).map((m) => m.description)).toEqual(["Lunch", "Apple"]);
  });

  it("lets a recipe made after the check take the next message", async () => {
    const bot = await checkedAfterLunch();
    bot.estimator.willCook({
      is_recipe: true,
      title: "Rice",
      portions: 1,
      ingredients: [{ name: "Rice", grams: 100, measure: "", calories: 360, protein_g: 7 }],
      steps: ["Boil the rice."],
      note: "",
      user_set_portions: false,
    });
    await bot.send({ text: "/recipe rice" });
    bot.estimator.willRoute("other");

    await bot.send({ text: "thanks" });

    // Routed as a message after a recipe, not estimated as a meal after a check.
    expect(bot.estimator.routings).toHaveLength(1);
  });

  it("offers messages to the last meal again once a meal is logged after the check", async () => {
    const bot = await checkedAfterLunch();
    bot.estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Apple", 80, 0) });
    await bot.send({ text: "an apple" });
    bot.estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Big apple", 120, 0) });

    await bot.send({ text: "it was a big one" });

    expect(bot.estimator.interpretations.at(-1)).toMatchObject({
      text: "it was a big one",
      previous: { description: "Apple" },
    });
    expect(bot.estimator.interpretations.at(-1)).not.toHaveProperty("checked");
  });
});

describe("/check as a photo caption", () => {
  it("estimates the largest photo without passing the command as text", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({
      caption: "/check",
      photo: [
        { file_id: "small", width: 90, height: 67 },
        { file_id: "large", width: 1280, height: 960 },
      ],
    });

    expect(telegram.downloads).toEqual(["large"]);
    expect(estimator.estimates).toEqual([{ images: [image] }]);
    expect(telegram.sent).toMatchObject([{ replyTo: 1 }]);
    expect(telegram.lastText).toContain(
      "\nNot logged. Today with it: 650 kcal · 45 g protein",
    );
    expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
  });

  it.each([
    ["/check with extra sauce", "with extra sauce"],
    ["/check@SomeBot half of it", "half of it"],
  ])("passes the words after %j with the image", async (caption, text) => {
    const { send, estimator } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({ caption, photo });

    expect(estimator.estimates).toEqual([{ images: [image], text }]);
  });

  const file = (mime_type: string, file_size?: number): TelegramMessage["document"] => ({
    file_id: "d1",
    mime_type,
    file_size,
  });

  it("estimates a readable image file of exactly 5 MB", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({ caption: "/check", document: file("image/jpeg", 5 * 1024 * 1024) });

    expect(telegram.downloads).toEqual(["d1"]);
    expect(estimator.estimates).toEqual([{ images: [image] }]);
    expect(telegram.lastText).toContain("Not logged.");
    expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
  });

  it.each([
    ["over 5 MB", file("image/jpeg", 5 * 1024 * 1024 + 1)],
    ["of unknown size", file("image/jpeg")],
    ["that is a HEIC image", file("image/heic", 1000)],
    ["that is a PDF", file("application/pdf", 1000)],
  ])("refuses a file %s without downloading it", async (_label, document) => {
    const { send, estimator, telegram } = createBot();

    await send({ caption: "/check", document });

    expect(telegram.sent).toMatchObject([{ text: UNREADABLE, replyTo: 1 }]);
    expect(telegram.downloads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
  });

  it("says the estimate failed when the download fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    telegram.downloadError = new Error("gone");

    await send({ caption: "/check", photo });

    expect(telegram.sent).toMatchObject([{ text: FAILED, replyTo: 1 }]);
    expect(estimator.estimates).toEqual([]);
    expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
  });
});

describe("other captions", () => {
  it.each(["/recipe x", "/today", "/undo", "/suggest x"])(
    "refuses %s as a photo caption and logs nothing",
    async (caption) => {
      const { send, estimator, telegram } = createBot();

      await send({ caption, photo });

      expect(telegram.sent).toMatchObject([{ text: IN_CAPTION, replyTo: 1 }]);
      expect(telegram.downloads).toEqual([]);
      expect(estimator.estimates).toEqual([]);
      expect(estimator.suggestions).toEqual([]);
      expect(await rowCounts()).toMatchObject(NOTHING_KEPT);
    },
  );

  it("still logs a photo with a normal caption", async () => {
    const { send, estimator } = createBot();
    estimator.willReturn(estimateOf("Burger", 650, 45));

    await send({ caption: "check this out", photo });

    expect(await meals()).toMatchObject([{ description: "Burger" }]);
  });
});

describe("/check from others", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram, estimator } = createBot();

    await send({ ...who, text: "/check x" });
    await send({ ...who, caption: "/check", photo });

    expect(telegram.sent).toEqual([]);
    expect(telegram.actions).toEqual([]);
    expect(telegram.downloads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});
