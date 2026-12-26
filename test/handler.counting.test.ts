import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { pruneAlbums } from "../src/db";
import { EstimateError } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import { at, createBot, estimateOf, links, meals, NOON, notAMeal, rows } from "./helpers";

type Bot = ReturnType<typeof createBot>;
const photo = (id: string) => [{ file_id: id, width: 800, height: 600 }];
const HOUR = 60 * 60;
const lastId = (bot: Bot) => bot.telegram.sent.at(-1)!.messageId;
const firstLine = (bot: Bot) => bot.telegram.lastText.split("\n")[0];

const chili: Recipe = {
  is_recipe: true,
  title: "Turkey chili",
  portions: 4,
  ingredients: [
    { name: "Turkey", grams: 800, measure: "", calories: 1200, protein_g: 170, carbs_g: 0, fat_g: 56 },
    { name: "Beans", grams: 480, measure: "", calories: 1700, protein_g: 50, carbs_g: 250, fat_g: 10 },
  ],
  steps: ["Simmer."],
  note: "",
  user_set_portions: false,
};
const ONE_PORTION = "Turkey chili: 725 kcal, 55 g protein, 62.5 g carbs, 16.5 g fat";

/** `/recipe turkey chili` at noon. */
async function withChili() {
  const bot = createBot();
  bot.estimator.willCook(chili);
  await bot.send({ text: "/recipe turkey chili" });
  return { bot, recipeId: lastId(bot) };
}

describe("eating a recipe", () => {
  const HINT =
    "Nothing is logged yet. To log a portion, reply to this with /save dinner, then send dinner. Send any other food on its own.";

  it("is logged by saving it and sending its name, with the recipe's own numbers", async () => {
    const { bot } = await withChili();
    expect(bot.telegram.lastText).toContain("To log a portion, reply /save dinner, then send dinner.");

    await bot.send({ text: "/save dinner" });
    await bot.send({ text: "dinner", date: NOON + 24 * HOUR });

    expect(firstLine(bot)).toBe(ONE_PORTION);
  });

  it("is answered with how to log it when said right after the recipe, and estimates nothing", async () => {
    const { bot } = await withChili();
    bot.estimator.willRoute("ate_recipe");

    await bot.send({ text: "ate one portion", date: NOON + 60 });

    expect(bot.telegram.lastText).toBe(HINT);
    expect(bot.estimator.estimates).toEqual([]);
    expect(await meals()).toEqual([]);
  });

  it.each([
    ["hours later", 5, false],
    ["in a reply, days later", 72, true],
  ])("is answered with how to log it on log it, %s", async (_label, hours, isReply) => {
    const { bot, recipeId } = await withChili();

    await bot.send({
      text: "log it",
      date: NOON + hours * HOUR,
      ...(isReply ? { reply_to_message: bot.replyTo(recipeId) } : {}),
    });

    expect(bot.telegram.lastText).toBe(HINT);
    expect(await meals()).toEqual([]);
  });

  it.each([
    ["the recipe", async (_bot: Bot, recipeId: number) => recipeId],
    [
      "the answer to log it",
      async (bot: Bot, recipeId: number) => {
        await bot.send({ text: "log it", reply_to_message: bot.replyTo(recipeId), date: NOON + 2 * HOUR });
        return lastId(bot);
      },
    ],
    [
      "the answer to a change that was none",
      async (bot: Bot, recipeId: number) => {
        bot.estimator.willRevise({ ...chili, is_recipe: false });
        await bot.send({ text: "ate one portion", reply_to_message: bot.replyTo(recipeId), date: NOON + 2 * HOUR });
        expect(bot.telegram.lastText).toContain("To log a portion, reply /save dinner");
        return lastId(bot);
      },
    ],
  ])("saves the recipe and not a snack logged since, in a reply to %s", async (_label, target) => {
    const { bot, recipeId } = await withChili();
    bot.estimator.willReturn(estimateOf("Banana", 105, 1));
    await bot.send({ photo: photo("banana"), date: NOON + 1800 });
    const messageId = await target(bot, recipeId);

    await bot.send({ text: "/save dinner", reply_to_message: bot.replyTo(messageId), date: NOON + 3 * HOUR });
    await bot.send({ text: "dinner", date: NOON + 3 * HOUR + 60 });

    expect((await meals()).map((m) => m.calories)).toEqual([105, 725]);
  });

  it("leaves log it to a check made after the recipe", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));
    await bot.send({ text: "/check burger", date: NOON + 60 });

    await bot.send({ text: "log it", date: NOON + 120 });

    expect(await meals()).toMatchObject([{ description: "Burger" }]);
  });

  it("does not log a check made before the recipe on log it", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));
    await bot.send({ text: "/check burger" });
    bot.estimator.willCook(chili);
    await bot.send({ text: "/recipe turkey chili", date: NOON + 60 });

    await bot.send({ text: "log it", date: NOON + 120 });

    expect(bot.telegram.lastText).toBe(HINT);
    expect(await meals()).toEqual([]);
  });
});

// Telegram sends the next message of a chat only once the last one is answered, so the photos
// of an album always come one after the other.
describe("photos sent together", () => {
  const image = { base64: "AQID", mediaType: "image/png" };
  const album = (id: string, caption?: string) => ({
    photo: photo(id),
    media_group_id: "g1",
    ...(caption ? { caption } : {}),
  });

  it("are one meal, estimated again with each photo and the caption", async () => {
    const bot = createBot();
    bot.estimator.willReturn(
      estimateOf("Bar", 250, 15),
      estimateOf("Protein bar", 210, 20),
      estimateOf("Half a protein bar", 105, 10),
    );

    await bot.send(album("bar", "half the bar"));
    await bot.send(album("label"));
    await bot.send(album("back"));

    expect(bot.estimator.estimates).toEqual([
      { images: [image], text: "half the bar" },
      { images: [image, image], text: "half the bar" },
      { images: [image, image, image], text: "half the bar" },
    ]);
    expect(await meals()).toMatchObject([
      { description: "Half a protein bar", calories: 105, user_text: "half the bar" },
    ]);
    expect(bot.telegram.sent.map((m) => m.text.split("\n")[0])).toEqual([
      "Bar: 250 kcal, 15 g protein",
      "Added this photo to the same meal.",
      "Added this photo to the same meal.",
    ]);
  });

  it("all lead to the meal when replied to, and /undo removes it whole", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Bar", 250, 15), estimateOf("Protein bar", 210, 20));
    await bot.send(album("bar"));
    await bot.send(album("label"));
    const [meal] = await meals();
    expect((await links()).map((link) => link.meal_id)).toEqual(Array(4).fill(meal!.id));

    await bot.send({ text: "/undo" });

    expect(await meals()).toEqual([]);
  });

  it("keep the meal when a later photo cannot be added", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Bar", 250, 15), new EstimateError("timeout"), notAMeal);

    await bot.send(album("bar"));
    await bot.send(album("label"));
    await bot.send(album("back"));

    const NOT_ADDED = "Couldn't add this photo. The meal is logged without it. Reply to correct it.";
    expect(bot.telegram.sent.slice(1).map((m) => m.text)).toEqual([NOT_ADDED, NOT_ADDED]);
    expect(await meals()).toMatchObject([{ description: "Bar", calories: 250 }]);

    // The advice works: a reply to the answer corrects the meal.
    bot.estimator.willReturn(estimateOf("Protein bar", 210, 20));
    await bot.send({ text: "210 kcal", reply_to_message: bot.replyTo(lastId(bot)) });
    expect(await meals()).toMatchObject([{ description: "Protein bar" }]);
    logged.mockRestore();
  });

  it.each([
    ["is no meal", notAMeal],
    ["cannot be estimated", new EstimateError("timeout")],
  ])("are still logged when the first photo %s", async (_label, first) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willReturn(first, estimateOf("Protein bar", 210, 20));

    await bot.send(album("label"));
    await bot.send(album("bar"));

    expect(bot.estimator.estimates.at(-1)).toEqual({ images: [image, image] });
    expect(await meals()).toMatchObject([{ description: "Protein bar" }]);
    logged.mockRestore();
  });

  it("are one /check with the command as a caption, and log nothing", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Bar", 250, 15), estimateOf("Protein bar", 210, 20));

    await bot.send(album("bar", "/check half"));
    await bot.send(album("label"));

    expect(bot.estimator.estimates.at(-1)).toEqual({ images: [image, image], text: "half" });
    expect(await meals()).toEqual([]);
    await bot.send({ text: "log it" });
    expect(await meals()).toMatchObject([{ description: "Protein bar", source: "photo" }]);
  });

  it("log nothing when /check is the caption of a later photo", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Bar", 250, 15), estimateOf("Protein bar", 210, 20));

    await bot.send(album("bar"));
    await bot.send(album("label", "/check"));

    expect(await meals()).toEqual([]);
    expect(bot.telegram.lastText).toContain("Not logged. Today with it: 210 kcal");
  });

  it("get one answer when another command is the caption", async () => {
    const bot = createBot();

    await bot.send(album("a", "/recipe stew"));
    await bot.send(album("b"));

    expect(bot.telegram.sent.map((m) => m.text)).toEqual([
      "Only /check works as a photo caption. Send other commands as text.",
    ]);
    expect(bot.estimator.estimates).toEqual([]);
  });

  it("are refused beyond 20 MB, keeping what was logged", async () => {
    const bot = createBot();
    bot.estimator.willReturn(...Array.from({ length: 4 }, () => estimateOf("Feast", 900, 40)));
    const file = (n: number) => ({
      document: { file_id: `d${n}`, mime_type: "image/png", file_size: 5 * 1024 * 1024 },
      media_group_id: "g1",
    });

    for (const n of [1, 2, 3, 4, 5]) await bot.send(file(n));
    const answer = lastId(bot);

    expect(bot.estimator.estimates.map((e) => e.images?.length)).toEqual([1, 2, 3, 4]);
    expect(bot.telegram.lastText).toBe(
      "Those files are too large together, so this one is left out. The meal is logged without it. Reply to correct it.",
    );
    const [meal] = await meals();
    expect(await links()).toContainEqual({ message_id: answer, meal_id: meal!.id });
  });

  it("are two meals when they are two albums", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("One", 100, 1), estimateOf("Two", 200, 2));

    await bot.send(album("a"));
    await bot.send({ ...album("b"), media_group_id: "g2" });

    expect((await meals()).map((m) => m.description)).toEqual(["One", "Two"]);
  });

  it("are forgotten after a while, unlike the meal", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("One", 100, 1));
    await bot.send(album("a"));

    await pruneAlbums(env.DB, NOON);
    expect(await rows("SELECT * FROM album_photos")).toHaveLength(1);
    await pruneAlbums(env.DB, NOON + 1);

    expect(await rows("SELECT * FROM album_photos")).toEqual([]);
    expect(await meals()).toHaveLength(1);
  });
});

describe("/undo after a correction", () => {
  /** Lunch at noon, which "banana" ten minutes later was wrongly taken to correct. */
  async function withWrongCorrection() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Chicken and rice", 700, 55, 80, 12));
    await bot.send({ photo: photo("lunch") });
    bot.estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Banana", 105, 1, 27, 0) });
    await bot.send({ text: "banana", date: NOON + 600 });
    return bot;
  }

  it("brings the meal back exactly as it was, then removes it", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Chicken and rice", 700, 55, 80, 12));
    await bot.send({ photo: photo("lunch") });
    const before = await meals();
    bot.estimator.willReturn(estimateOf("Pudding", 105, 1));
    await bot.send({ text: "pudding", reply_to_message: bot.replyTo(1000), date: NOON + 60 });
    expect(await meals()).not.toEqual(before);

    await bot.send({ text: "/undo", date: NOON + 120 });

    expect(bot.telegram.lastText).toBe(
      [
        "Correction undone. Back to: Chicken and rice (700 kcal, 55 g protein, 80 g carbs, 12 g fat).",
        "",
        "Today: 700 kcal · 55 g protein · 80 g carbs · 12 g fat",
        "/undo again removes Chicken and rice.",
      ].join("\n"),
    );
    expect(await meals()).toEqual(before);

    await bot.send({ text: "/undo", date: NOON + 180 });
    expect(await meals()).toEqual([]);
  });

  it("goes back one correction at a time", async () => {
    const bot = await withWrongCorrection();
    bot.estimator.willReturn(estimateOf("Two bananas", 210, 2));
    await bot.send({ text: "two", reply_to_message: bot.replyTo(lastId(bot)), date: NOON + 900 });

    await bot.send({ text: "/undo", date: NOON + 960 });
    expect(await meals()).toMatchObject([{ description: "Banana" }]);
    expect(bot.telegram.lastText).toContain("/undo again undoes the correction to Banana.");

    await bot.send({ text: "/undo", date: NOON + 970 });
    expect(await meals()).toMatchObject([{ description: "Chicken and rice" }]);
  });

  it("removes a meal logged after the correction first", async () => {
    const bot = await withWrongCorrection();
    bot.estimator.willReturn(estimateOf("Dinner", 900, 60));
    await bot.send({ photo: photo("dinner"), date: NOON + 6 * HOUR });

    await bot.send({ text: "/undo", date: NOON + 7 * HOUR });
    expect(await meals()).toMatchObject([{ description: "Banana" }]);

    await bot.send({ text: "/undo", date: NOON + 7 * HOUR });
    expect(await meals()).toMatchObject([{ description: "Chicken and rice" }]);
  });

  it("undoes a correction made to an older meal after a newer one was logged", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Lunch", 700, 55), estimateOf("Dinner", 900, 60), estimateOf("Snack", 100, 5));
    await bot.send({ photo: photo("lunch") });
    await bot.send({ photo: photo("dinner"), date: NOON + 6 * HOUR });
    await bot.send({ text: "snack", reply_to_message: bot.replyTo(1000), date: at("2026-12-21T18:00:00Z") });

    await bot.send({ text: "/undo", date: at("2026-12-21T18:05:00Z") });

    expect((await meals()).map((m) => m.description)).toEqual(["Lunch", "Dinner"]);
    expect(bot.telegram.lastText).toContain("/undo again removes Dinner.");
  });

  it("says what the next /undo does also when that is about another meal", async () => {
    const bot = createBot();
    const correctLunch = async (name: string, minutes: number) => {
      bot.estimator.willReturn(estimateOf(name, 500, 30));
      await bot.send({ text: name, reply_to_message: bot.replyTo(1000), date: NOON + minutes * 60 });
    };
    bot.estimator.willReturn(estimateOf("Lunch", 700, 55));
    await bot.send({ photo: photo("lunch") });
    await correctLunch("Lunch 2", 10);
    bot.estimator.willReturn(estimateOf("Dinner", 900, 60));
    await bot.send({ photo: photo("dinner"), date: NOON + 6 * HOUR });
    await correctLunch("Lunch 3", 6 * 60 + 5);

    await bot.send({ text: "/undo", date: NOON + 7 * HOUR });
    expect(bot.telegram.lastText).toContain("/undo again removes Dinner.");
    await bot.send({ text: "/undo", date: NOON + 7 * HOUR });
    expect((await meals()).map((m) => m.description)).toEqual(["Lunch 2"]);
  });

  it("leaves /undo with a number as a removal", async () => {
    const bot = await withWrongCorrection();

    await bot.send({ text: "/undo 1", date: NOON + 660 });

    expect(await meals()).toEqual([]);
  });
});
