import { describe, expect, it, vi } from "vitest";
import { EstimateError, type MealEstimate } from "../src/estimate";
import { handleUpdate } from "../src/handler";
import {
  at,
  createBot,
  estimateOf,
  links,
  meals,
  notAMeal,
  OWNER,
  rowCounts,
  savedMeals,
  STRANGER,
  NOTHING_STORED,
} from "./helpers";

const NOT_FOUND = "I couldn't find a meal in that. Send a photo or describe what you ate.";
const FAILED = "Couldn't estimate that. Try again, or describe it in more detail.";
const photo = [{ file_id: "p1", width: 800, height: 600 }];

describe("photo messages", () => {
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

  async function sendPhoto() {
    const bot = createBot();
    bot.estimator.willReturn(twoItems);
    await bot.send({
      caption: "lunch",
      photo: [
        { file_id: "large", width: 1280, height: 960 },
        { file_id: "wide", width: 1300, height: 100 },
        { file_id: "small", width: 90, height: 67 },
      ],
    });
    return bot;
  }

  it("downloads the photo with the largest area and passes it with the caption to the estimator", async () => {
    const { telegram, estimator } = await sendPhoto();

    expect(telegram.downloads).toEqual(["large"]);
    expect(estimator.estimates).toEqual([
      { images: [{ base64: "AQID", mediaType: "image/png" }], text: "lunch" },
    ]);
  });

  it("stores one meal with totals summed from the items and then rounded", async () => {
    await sendPhoto();

    expect(await meals()).toMatchObject([
      {
        chat_id: OWNER,
        source: "photo",
        description: "Chicken and rice",
        calories: 508, // 507.8; rounding each item first would give 507
        protein_g: 51.6, // 51.59
        local_date: "2026-12-21",
        user_text: "lunch",
      },
    ]);
  });

  it("replies to the owner's message with the day's totals", async () => {
    const { telegram } = await sendPhoto();

    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0]).toMatchObject({ chatId: OWNER, replyTo: 1 });
    expect(telegram.sent[0]?.text).toContain("\nToday: 508 kcal · 51.6 g protein\n");
  });

  it("links both the owner's message and the bot's reply to the meal", async () => {
    await sendPhoto();

    const [meal] = await meals();
    expect(await links()).toEqual([
      { message_id: 1, meal_id: meal?.id },
      { message_id: 1000, meal_id: meal?.id },
    ]);
  });
});

describe("day boundaries", () => {
  it("files a meal sent at half past midnight under the evening before, and one at 04:00 under the new day", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(
      estimateOf("Dinner", 700, 40),
      estimateOf("Night snack", 200, 10),
      estimateOf("Early breakfast", 300, 20),
    );

    await send({ text: "dinner", date: at("2026-12-21T18:00:00Z") });
    await send({ text: "snack", date: at("2026-12-21T23:30:00Z") });

    expect(telegram.lastText).toContain("Today: 900 kcal · 50 g protein");
    await send({ text: "breakfast", date: at("2026-12-22T03:00:00Z") });

    expect((await meals()).map((m) => m.local_date)).toEqual([
      "2026-12-21",
      "2026-12-21",
      "2026-12-22",
    ]);
    expect(telegram.lastText).toContain("Today: 300 kcal · 20 g protein");
  });
});

describe("text messages", () => {
  it("logs a described meal as a text meal", async () => {
    const { send, estimator } = createBot();
    estimator.willReturn(estimateOf("Oatmeal", 350, 12));

    await send({ text: "a bowl of oatmeal" });

    expect(estimator.estimates).toEqual([{ text: "a bowl of oatmeal" }]);
    expect(await meals()).toMatchObject([{ source: "text", user_text: "a bowl of oatmeal" }]);
  });

  it("stores no meal when the text does not describe one", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(notAMeal);

    await send({ text: "hello there" });

    expect(telegram.sent).toMatchObject([{ text: NOT_FOUND, replyTo: 1 }]);
    expect(await rowCounts()).toMatchObject({ meals: 0, meal_messages: 0 });
  });
});

describe("corrections", () => {
  /** A bot with one logged meal: owner message 1, bot reply 1000. */
  async function withMeal() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Pasta", 600, 20));
    await bot.send({ text: "pasta" });
    return bot;
  }

  it.each([
    ["the bot's estimate", 1000],
    ["the owner's original message", 1],
  ])("updates the same meal from a reply to %s", async (_label, target) => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    estimator.willReturn(estimateOf("Large pasta", 900, 31));

    await send({ text: "it was a large one", reply_to_message: replyTo(target) });

    expect(estimator.revisions).toEqual([
      { previous: estimateOf("Pasta", 600, 20), correction: "it was a large one" },
    ]);
    expect(await meals()).toMatchObject([
      { description: "Large pasta", calories: 900, protein_g: 31, user_text: "pasta" },
    ]);
    expect(telegram.lastText).toContain("Today: 900 kcal · 31 g protein");
  });

  it("revises the latest values when replying to the newer bot message", async () => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    estimator.willReturn(estimateOf("Large pasta", 900, 31), estimateOf("Pasta with egg", 980, 38));

    await send({ text: "large", reply_to_message: replyTo(1000) });
    const newer = telegram.sent.at(-1)!.messageId;
    await send({ text: "plus an egg", reply_to_message: replyTo(newer) });

    expect(estimator.revisions[1]?.previous).toEqual(estimateOf("Large pasta", 900, 31));
    expect(await meals()).toMatchObject([{ description: "Pasta with egg", calories: 980 }]);
  });

  it("keeps the meal on its original day when corrected the day after", async () => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    estimator.willReturn(estimateOf("Large pasta", 900, 31));

    await send({
      text: "large",
      date: at("2026-12-22T08:00:00Z"),
      reply_to_message: replyTo(1000),
    });

    expect(await meals()).toMatchObject([{ local_date: "2026-12-21", calories: 900 }]);
    expect(telegram.lastText).toContain("Mon 21 Dec: 900 kcal");
  });

  it("leaves the meal unchanged and says so when the correction is not understood", async () => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    const before = await meals();
    estimator.willReturn(notAMeal);

    await send({ text: "what's the weather", reply_to_message: replyTo(1000) });

    expect(await meals()).toEqual(before);
    expect(telegram.sent.at(-1)).toMatchObject({
      text: "I didn't understand that. The meal is unchanged.",
      replyTo: 2,
    });
  });

  it("can correct the meal by replying to the not-understood message", async () => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    estimator.willReturn(notAMeal, estimateOf("Large pasta", 900, 31));

    await send({ text: "hmm", reply_to_message: replyTo(1000) });
    const explanation = telegram.sent.at(-1)!.messageId;
    await send({ text: "it was large", reply_to_message: replyTo(explanation) });

    expect(await meals()).toMatchObject([{ description: "Large pasta" }]);
  });

  it("corrects the same meal when the retry replies to the failure message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, replyTo, estimator, telegram } = await withMeal();
    estimator.willReturn(new EstimateError("timeout"), estimateOf("Large pasta", 900, 31));

    await send({ text: "it was large", reply_to_message: replyTo(1000) });
    const failure = telegram.sent.at(-1)!;
    await send({ text: "it was large", reply_to_message: replyTo(failure.messageId) });

    expect(failure.text).toBe("Couldn't apply that correction. Reply again to retry.");
    expect(await meals()).toMatchObject([{ description: "Large pasta", calories: 900 }]);
  });

  it("logs nothing for a reply to an undone meal's estimate", async () => {
    const { send, replyTo, estimator, telegram } = await withMeal();
    await send({ text: "/undo" });

    await send({ text: "it was large", reply_to_message: replyTo(1000) });

    expect(telegram.lastText).toBe(
      "That isn't a logged meal. To log something new, send it without replying.",
    );
    expect(estimator.revisions).toEqual([]);
    expect(await meals()).toEqual([]);
  });

  it("stays correctable when sending the estimate reply fails", async () => {
    const { send, replyTo, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Pasta", 600, 20), estimateOf("Large pasta", 900, 31));
    telegram.sendError = new Error("Telegram down");
    await expect(send({ text: "pasta" })).rejects.toThrow("Telegram down");
    telegram.sendError = null;

    await send({ text: "large", reply_to_message: replyTo(1) });

    expect(await meals()).toMatchObject([{ description: "Large pasta" }]);
  });
});

describe("text sent shortly after a meal, not as a reply", () => {
  const UPDATED = "Updated your earlier meal. /undo brings the old one back.";

  /** A photo meal at noon; the follow-up text arrives `minutesLater`. */
  async function afterPhotoMeal(minutesLater: number) {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Banana bread", 940, 12));
    await bot.send({ photo });
    const followUp = (text: string) =>
      bot.send({ text, date: at("2026-12-21T11:00:00Z") + minutesLater * 60 });
    return { ...bot, followUp };
  }

  it("updates the meal in place when the text corrects it, so the day counts it once", async () => {
    const { followUp, estimator, telegram } = await afterPhotoMeal(1);
    estimator.willInterpret({
      target: "previous_meal",
      estimate: estimateOf("Sticky toffee pudding", 620, 5.8),
    });

    await followUp("thats a sticky toffee pudding");

    expect(estimator.interpretations).toMatchObject([
      {
        text: "thats a sticky toffee pudding",
        previous: { description: "Banana bread" },
        minutesAgo: 1,
      },
    ]);
    expect(estimator.estimates).toHaveLength(1);
    expect(await meals()).toMatchObject([
      { id: 1, source: "photo", description: "Sticky toffee pudding", calories: 620 },
    ]);
    expect(telegram.lastText.split("\n")[0]).toBe(UPDATED);
    expect(telegram.lastText).toContain("Today: 620 kcal · 5.8 g protein");
  });

  it("links the correction and its answer to the corrected meal", async () => {
    const { followUp, estimator } = await afterPhotoMeal(1);
    estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Pudding", 620, 6) });

    await followUp("thats a pudding");

    expect((await links()).map((l) => l.meal_id)).toEqual([1, 1, 1, 1]);
  });

  it("logs a second meal when the text describes something else", async () => {
    const { followUp, estimator, telegram } = await afterPhotoMeal(5);
    estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Latte", 150, 8) });

    await followUp("also had a latte");

    expect(await meals()).toMatchObject([
      { description: "Banana bread", calories: 940 },
      { description: "Latte", source: "text", user_text: "also had a latte" },
    ]);
    expect(telegram.lastText).not.toContain(UPDATED);
    expect(telegram.lastText).toContain("Today: 1,090 kcal · 20 g protein");
  });

  it("changes nothing when the text is neither a correction nor a meal", async () => {
    const { followUp, estimator, telegram } = await afterPhotoMeal(2);
    estimator.willInterpret({ target: "previous_meal", estimate: notAMeal });

    await followUp("thanks");

    expect(telegram.lastText).toBe(NOT_FOUND);
    expect(await meals()).toMatchObject([{ description: "Banana bread", calories: 940 }]);
  });

  it("keeps the meal unchanged and says so when the check fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { followUp, estimator, telegram } = await afterPhotoMeal(2);
    estimator.willInterpret(new EstimateError("timeout"));

    await followUp("thats a pudding");

    expect(telegram.lastText).toBe(FAILED);
    expect(await meals()).toMatchObject([{ description: "Banana bread", calories: 940 }]);
  });

  it.each([
    // The photo itself accounts for the first estimate call.
    ["exactly an hour later", 60, 1, 1],
    ["more than an hour later", 61, 0, 2],
  ])("checks against the meal %s only inside the hour", async (_label, minutes, interpreted, estimated) => {
    const { followUp, estimator } = await afterPhotoMeal(minutes);
    estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Soup", 200, 8) });
    estimator.willReturn(estimateOf("Soup", 200, 8));

    await followUp("a bowl of soup");

    expect(estimator.interpretations).toHaveLength(interpreted);
    expect(estimator.estimates).toHaveLength(estimated);
    expect(await meals()).toHaveLength(2);
  });

  it("marks a correction made by replying as an update too", async () => {
    const { send, replyTo, estimator, telegram } = await afterPhotoMeal(0);
    estimator.willReturn(estimateOf("Pudding", 620, 6));

    await send({ text: "thats a pudding", reply_to_message: replyTo(1000) });

    expect(telegram.lastText.split("\n")[0]).toBe(UPDATED);
    expect(await meals()).toHaveLength(1);
  });
});

describe("logging a saved meal by name", () => {
  const breakfast: MealEstimate = {
    is_meal: true,
    description: "Oats with whey",
    items: [
      { name: "Oats", grams: 80, calories: 300, protein_g: 10.5 },
      { name: "Whey", grams: 30, calories: 120, protein_g: 24 },
    ],
    confidence: "high",
    note: "Weighed.",
    source: "",
  };

  /** Breakfast logged at noon (messages 1 and 1000) and saved as "morning oats". */
  async function withSaved() {
    const bot = createBot();
    bot.estimator.willReturn(breakfast);
    await bot.send({ photo });
    await bot.send({ text: "/save morning oats" });
    return bot;
  }

  const LATER = at("2026-12-21T14:00:00Z");

  it("logs a new meal with the saved values and what was typed", async () => {
    const { send } = await withSaved();

    await send({ text: "  Morning   OATS ", date: LATER });

    const [original, copy] = await meals();
    expect(await meals()).toHaveLength(2);
    expect(copy).toMatchObject({
      description: "Oats with whey",
      calories: 420,
      protein_g: 34.5,
      confidence: "high",
      note: "Weighed.",
      items_json: original!.items_json,
      source: "text",
      user_text: "  Morning   OATS ",
      logged_at: LATER,
      local_date: "2026-12-21",
    });
  });

  it("uses neither the estimator nor the typing indicator", async () => {
    const { send, estimator, telegram } = await withSaved();
    const actions = telegram.actions.length;

    await send({ text: "morning oats", date: LATER });

    expect(estimator.estimates).toHaveLength(1);
    expect(estimator.revisions).toEqual([]);
    expect(estimator.interpretations).toEqual([]);
    expect(telegram.actions).toHaveLength(actions);
  });

  it("replies with the usual estimate and the day's totals", async () => {
    const { send, telegram } = await withSaved();

    await send({ text: "morning oats", date: LATER });

    expect(telegram.sent.at(-1)).toMatchObject({
      replyTo: 3,
      text: [
        "Oats with whey: 420 kcal, 34.5 g protein",
        "• Oats, 80 g: 300 kcal, 10.5 g protein",
        "• Whey, 30 g: 120 kcal, 24 g protein",
        "Confidence: high. Weighed.",
        "",
        "Today: 840 kcal · 69 g protein",
        "Reply to correct it.",
      ].join("\n"),
    });
  });

  it("links the owner's message and the reply to the new meal", async () => {
    const { send, telegram } = await withSaved();

    await send({ text: "morning oats", date: LATER });

    const copy = (await meals())[1]!;
    expect((await links()).filter((l) => l.meal_id === copy.id).map((l) => l.message_id)).toEqual([
      3,
      telegram.sent.at(-1)!.messageId,
    ]);
  });

  it("logs a second meal, not a correction, right after another meal", async () => {
    const { send, estimator } = await withSaved();

    await send({ text: "morning oats", date: at("2026-12-21T11:01:00Z") });

    expect(estimator.interpretations).toEqual([]);
    expect(await meals()).toHaveLength(2);
  });

  it("changes only the logged copy when the copy is corrected", async () => {
    const { send, replyTo, estimator, telegram } = await withSaved();
    const saved = await savedMeals();
    await send({ text: "morning oats", date: LATER });
    const estimateMessage = telegram.sent.at(-1)!.messageId;
    estimator.willReturn(estimateOf("Large oats", 700, 50));

    await send({ text: "large", date: LATER, reply_to_message: replyTo(estimateMessage) });

    expect(await meals()).toMatchObject([
      { description: "Oats with whey", calories: 420 },
      { description: "Large oats", calories: 700 },
    ]);
    expect(await savedMeals()).toEqual(saved);
  });

  it("keeps the saved meal when the logged copy is undone", async () => {
    const { send } = await withSaved();
    const saved = await savedMeals();
    await send({ text: "morning oats", date: LATER });

    await send({ text: "/undo", date: LATER });

    expect(await meals()).toHaveLength(1);
    expect(await savedMeals()).toEqual(saved);
  });

  it("estimates text that only contains the name among other words", async () => {
    const { send, estimator } = await withSaved();
    estimator.willReturn(estimateOf("Oats and banana", 500, 15));

    await send({ text: "morning oats and a banana", date: LATER });

    expect(estimator.estimates.at(-1)).toEqual({ text: "morning oats and a banana" });
    expect((await meals()).at(-1)).toMatchObject({ description: "Oats and banana" });
  });

  it("treats a reply whose text is a saved name as a correction", async () => {
    const { send, replyTo, estimator } = await withSaved();
    estimator.willReturn(estimateOf("Large oats", 700, 50));

    await send({ text: "morning oats", reply_to_message: replyTo(1000) });

    expect(estimator.revisions).toMatchObject([{ correction: "morning oats" }]);
    expect(await meals()).toMatchObject([{ description: "Large oats" }]);
  });

  it("files a saved meal sent at half past midnight under the evening before", async () => {
    const { send, telegram } = await withSaved();

    await send({ text: "morning oats", date: at("2026-12-21T23:30:00Z") });

    expect((await meals()).map((m) => m.local_date)).toEqual(["2026-12-21", "2026-12-21"]);
    expect(telegram.lastText).toContain("Today: 840 kcal · 69 g protein");
  });

  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
    ["a message with no sender", { from: undefined }],
  ])("silently ignores a saved name from %s", async (_label, who) => {
    const { send, telegram } = await withSaved();
    const before = await rowCounts();
    const replies = telegram.sent.length;

    await send({ ...who, text: "morning oats", date: LATER });

    expect(telegram.sent).toHaveLength(replies);
    expect(await rowCounts()).toEqual(before);
  });
});

describe("logging a saved meal by number", () => {
  /** "oats" saved as number 1 and "soup" as number 2, both from meals logged at noon. */
  async function withSaved() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Oats with whey", 420, 34.5));
    await bot.send({ photo });
    await bot.send({ text: "/save oats" });
    bot.estimator.willReturn(estimateOf("Tomato soup", 250, 8));
    await bot.send({ photo });
    await bot.send({ text: "/save soup" });
    return bot;
  }

  const LATER = at("2026-12-21T14:00:00Z");

  it("logs a new meal with the saved values of that number and what was typed", async () => {
    const { send } = await withSaved();

    await send({ text: "2", date: LATER });

    const [, soup, copy] = await meals();
    expect(await meals()).toHaveLength(3);
    expect(copy).toMatchObject({
      description: "Tomato soup",
      calories: 250,
      protein_g: 8,
      confidence: soup!.confidence,
      note: soup!.note,
      items_json: soup!.items_json,
      source: "text",
      user_text: "2",
      logged_at: LATER,
    });
  });

  it("uses neither the estimator nor the typing indicator", async () => {
    const { send, estimator, telegram } = await withSaved();
    const actions = telegram.actions.length;

    await send({ text: "2", date: LATER });

    expect(estimator.estimates).toHaveLength(2);
    expect(estimator.revisions).toEqual([]);
    expect(estimator.interpretations).toEqual([]);
    expect(telegram.actions).toHaveLength(actions);
  });

  it("replies with the usual estimate and the day's totals", async () => {
    const { send, telegram } = await withSaved();

    await send({ text: "2", date: LATER });

    expect(telegram.sent.at(-1)).toMatchObject({
      replyTo: 5,
      text: [
        "Tomato soup: 250 kcal, 8 g protein",
        "• Tomato soup, 100 g: 250 kcal, 8 g protein",
        "Confidence: medium.",
        "",
        "Today: 920 kcal · 50.5 g protein",
        "Reply to correct it.",
      ].join("\n"),
    });
  });

  it("links the owner's message and the reply to the new meal", async () => {
    const { send, telegram } = await withSaved();

    await send({ text: "2", date: LATER });

    const copy = (await meals())[2]!;
    expect((await links()).filter((l) => l.meal_id === copy.id).map((l) => l.message_id)).toEqual([
      5,
      telegram.sent.at(-1)!.messageId,
    ]);
  });

  it.each([" 2 ", "002"])("accepts the number typed as %j", async (text) => {
    const { send } = await withSaved();

    await send({ text, date: LATER });

    expect((await meals())[2]).toMatchObject({ description: "Tomato soup", user_text: text });
  });

  it("logs the same meal by its name as by its number", async () => {
    const { send } = await withSaved();

    await send({ text: "soup", date: LATER });
    await send({ text: "2", date: LATER });

    const [, , byName, byNumber] = await meals();
    const { id: _a, user_text: _b, ...named } = byName!;
    const { id: _c, user_text: _d, ...numbered } = byNumber!;
    expect(numbered).toEqual(named);
  });

  it("logs a new meal, not a correction, within an hour of another meal", async () => {
    const { send, estimator } = await withSaved();

    await send({ text: "1", date: at("2026-12-21T11:01:00Z") });

    expect(estimator.interpretations).toEqual([]);
    expect((await meals()).map((m) => m.description)).toEqual([
      "Oats with whey",
      "Tomato soup",
      "Oats with whey",
    ]);
  });

  it("treats a number sent as a reply as a correction of that meal", async () => {
    const { send, replyTo, estimator } = await withSaved();
    estimator.willReturn(estimateOf("Two bowls of oats", 840, 69));

    await send({ text: "2", reply_to_message: replyTo(1000) });

    expect(estimator.revisions).toMatchObject([{ correction: "2" }]);
    expect((await meals()).map((m) => m.description)).toEqual([
      "Two bowls of oats",
      "Tomato soup",
    ]);
  });
});

describe.each([
  ["matching no saved meal", true, "3"],
  ["of zero", true, "0"],
  ["of five digits", true, "10000"],
  ["with no saved meals at all", false, "1"],
])("a bare number %s", (_label, hasSaved, text) => {
  /** One meal logged at noon, saved as number 1 and 2 if `hasSaved`. */
  async function withMeal() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Oats", 350, 12));
    await bot.send({ photo });
    if (hasSaved) {
      await bot.send({ text: "/save oats" });
      await bot.send({ text: "/save porridge" });
    }
    return bot;
  }

  it("is interpreted as a follow-up shortly after a meal", async () => {
    const { send, estimator } = await withMeal();
    estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Oats", 500, 18) });

    await send({ text, date: at("2026-12-21T11:05:00Z") });

    expect(estimator.interpretations).toMatchObject([{ text }]);
    expect(await meals()).toMatchObject([{ calories: 500 }]);
  });

  it("is estimated as text when no meal is recent", async () => {
    const { send, estimator } = await withMeal();
    estimator.willReturn(estimateOf("Something", 100, 1));

    await send({ text, date: at("2026-12-21T14:00:00Z") });

    expect(estimator.estimates.at(-1)).toEqual({ text });
    expect(estimator.interpretations).toEqual([]);
    expect(await meals()).toHaveLength(2);
  });
});

describe("access control", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
    ["a message with no sender", { from: undefined }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram, estimator } = createBot();

    await send({ ...who, text: "a burger" });
    await send({ ...who, photo });
    await send({ ...who, text: "/goal 2000 150" });

    expect(telegram.sent).toEqual([]);
    expect(telegram.actions).toEqual([]);
    expect(telegram.downloads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });

  it("tells a stranger their id on /id and does nothing else", async () => {
    const { send, telegram, estimator } = createBot();

    await send({ from: { id: STRANGER }, chat: { id: STRANGER, type: "private" }, text: "/id" });

    expect(telegram.sent).toMatchObject([
      { chatId: STRANGER, text: `Your Telegram user ID is ${STRANGER}.` },
    ]);
    expect(estimator.estimates).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});

describe("repeated delivery", () => {
  it("handles the same update only once", async () => {
    const { send, deps, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Oatmeal", 350, 12), estimateOf("Oatmeal", 350, 12));

    const update = await send({ text: "oatmeal" });
    await handleUpdate(update, deps);

    expect(estimator.estimates).toHaveLength(1);
    expect(telegram.sent).toHaveLength(1);
    expect(await meals()).toHaveLength(1);
  });
});

describe("failures", () => {
  it.each([
    ["an EstimateError", new EstimateError("rate_limit")],
    ["an unexpected error", new Error("boom")],
  ])("replies that it failed and stores no meal when the estimator throws %s", async (_l, error) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(error);

    await expect(send({ text: "a burger" })).resolves.toBeDefined();

    expect(telegram.sent).toMatchObject([{ text: FAILED, replyTo: 1 }]);
    expect(await rowCounts()).toMatchObject({ meals: 0, meal_messages: 0 });
  });

  it("replies that it failed when the photo cannot be downloaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    telegram.downloadError = new Error("download failed");

    await expect(send({ photo })).resolves.toBeDefined();

    expect(telegram.sent).toMatchObject([{ text: FAILED, replyTo: 1 }]);
    expect(estimator.estimates).toEqual([]);
    expect(await rowCounts()).toMatchObject({ meals: 0, meal_messages: 0 });
  });

  it("logs the meal even if the typing indicator fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    vi.spyOn(telegram, "sendChatAction").mockRejectedValue(new Error("nope"));
    estimator.willReturn(estimateOf("Oatmeal", 350, 12));

    await send({ text: "oatmeal" });

    expect(await meals()).toHaveLength(1);
  });
});

describe("image files", () => {
  const document = { file_id: "d1", mime_type: "image/jpeg" };
  const LIMIT = 5 * 1024 * 1024;

  it("estimates an image file of exactly 5 MB", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Soup", 200, 8));

    await send({ document: { ...document, file_size: LIMIT } });

    expect(telegram.downloads).toEqual(["d1"]);
    expect(await meals()).toMatchObject([{ source: "photo", description: "Soup" }]);
  });

  it.each([
    ["over 5 MB", LIMIT + 1],
    ["of unknown size", undefined],
  ])("asks for a photo instead for a file %s", async (_label, file_size) => {
    const { send, estimator, telegram } = createBot();

    await send({ document: { ...document, file_size } });

    expect(telegram.sent).toMatchObject([
      { text: "I can't read that file. Send it as a photo instead.", replyTo: 1 },
    ]);
    expect(telegram.downloads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
  });

  it("asks for a photo instead for an image format Claude cannot read", async () => {
    const { send, estimator, telegram } = createBot();

    await send({ document: { file_id: "d3", mime_type: "image/heic", file_size: 1000 } });

    expect(telegram.sent).toMatchObject([
      { text: "I can't read that file. Send it as a photo instead.", replyTo: 1 },
    ]);
    expect(telegram.downloads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
  });

  it("ignores a file that is not an image", async () => {
    const { send, telegram } = createBot();

    await send({ document: { file_id: "d2", mime_type: "application/pdf", file_size: 100 } });

    expect(telegram.sent).toEqual([]);
    expect(telegram.downloads).toEqual([]);
  });
});
