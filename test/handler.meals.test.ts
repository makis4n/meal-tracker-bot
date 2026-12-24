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
  STRANGER,
  NOTHING_STORED,
} from "./helpers";

const NOT_FOUND = "I couldn't find a meal in that. Send a photo, or describe what you ate.";
const FAILED = "Couldn't estimate that one. Try again, or add a caption with what it is.";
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
      { image: { base64: "AQID", mediaType: "image/png" }, text: "lunch" },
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
  it("files a meal sent at 23:30 UTC under the next Stockholm day and totals only that day", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willReturn(estimateOf("Dinner", 700, 40), estimateOf("Night snack", 200, 10));

    await send({ text: "dinner", date: at("2026-12-21T18:00:00Z") });
    await send({ text: "snack", date: at("2026-12-21T23:30:00Z") });

    expect((await meals()).map((m) => m.local_date)).toEqual(["2026-12-21", "2026-12-22"]);
    expect(telegram.lastText).toContain("Today: 200 kcal · 10 g protein");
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
      text: "I didn't understand that correction, so the meal is unchanged.",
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
      "That message isn't tied to a logged meal. To log something new, send it without replying.",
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
