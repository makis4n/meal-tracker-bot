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
  it("logs a portion with the recipe's own numbers when told right after it", async () => {
    const { bot } = await withChili();
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

    await bot.send({ text: "ate one portion", date: NOON + 60 });

    expect(firstLine(bot)).toBe(ONE_PORTION);
    expect(bot.estimator.routings).toMatchObject([{ title: "Turkey chili", portions: 4 }]);
    expect(bot.estimator.estimates).toEqual([]);
    expect(await meals()).toMatchObject([
      { calories: 725, protein_g: 55, user_text: "ate one portion", logged_at: NOON + 60 },
    ]);
  });

  it.each([
    [0.5, "0.5 × Turkey chili: 363 kcal, 27.5 g protein, 31.3 g carbs, 8.3 g fat"],
    [2, "2 × Turkey chili: 1,450 kcal, 110 g protein, 125 g carbs, 33 g fat"],
    // Nonsense from the model counts as one portion.
    [0, ONE_PORTION],
    [-1, ONE_PORTION],
    [500, ONE_PORTION],
  ])("logs %d portions", async (portions, line) => {
    const { bot } = await withChili();
    bot.estimator.willRoute({ kind: "ate_recipe", portions });

    await bot.send({ text: "ate some of it", date: NOON + 60 });

    expect(firstLine(bot)).toBe(line);
  });

  it.each(["log it", "ate it"])("logs one portion on %j, hours after cooking, without a model call", async (text) => {
    const { bot } = await withChili();

    await bot.send({ text, date: NOON + 5 * HOUR });

    expect(firstLine(bot)).toBe(ONE_PORTION);
    expect(bot.estimator.routings).toEqual([]);
  });

  it("does not take log it for the recipe once something was logged or checked after it", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Burger", 650, 45));
    await bot.send({ text: "/check burger", date: NOON + 60 });

    await bot.send({ text: "log it", date: NOON + 120 });
    expect(await meals()).toMatchObject([{ description: "Burger" }]);

    await bot.send({ text: "log it", date: NOON + 180 });
    expect(bot.telegram.lastText).toBe("That one is already logged.");
    expect(await meals()).toHaveLength(1);
  });

  it("does not log a recipe from the day before on log it", async () => {
    const { bot } = await withChili();

    await bot.send({ text: "log it", date: NOON + 13 * HOUR });

    expect(await meals()).toEqual([]);
  });

  it("logs leftovers the next day, also right after another meal", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Apple", 80, 0));
    await bot.send({ photo: photo("apple"), date: NOON + 24 * HOUR });
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

    await bot.send({ text: "had the turkey chili again", date: NOON + 24 * HOUR + 60 });

    expect(firstLine(bot)).toBe(ONE_PORTION);
    expect(bot.estimator.interpretations).toEqual([]);
    expect(await meals()).toMatchObject([{ description: "Apple" }, { description: "Turkey chili" }]);
  });

  it("handles a text that names the dish as usual when it was not eaten", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Apple", 80, 0), estimateOf("Restaurant chili", 600, 30));
    await bot.send({ photo: photo("apple"), date: NOON + 24 * HOUR });
    bot.estimator.willRoute("meal");
    bot.estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Restaurant chili", 600, 30) });

    await bot.send({ text: "turkey chili at a restaurant", date: NOON + 24 * HOUR + 60 });

    expect((await meals()).map((m) => m.description)).toEqual(["Apple", "Restaurant chili"]);
  });

  it("does not ask about the recipe for a text with no sign of it", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Skyr", 130, 22));

    await bot.send({ text: "200 g skyr", date: NOON + 24 * HOUR });

    expect(bot.estimator.routings).toEqual([]);
  });

  it.each([
    ["the recipe itself, within the hour", 60, "Turkey chili", "it was only half a portion"],
    ["the recipe itself, later", 90, "Turkey chili", "it was only half a portion"],
    ["another dish", 2, "Pad thai", "I only ate half a portion"],
    ["a photo of the dish", 2, "Chili with beans and rice", "I only ate half of the chili"],
  ])("corrects the meal logged after it when told to: %s", async (_label, minutes, name, text) => {
    const { bot } = await withChili();
    if (name === "Turkey chili") await bot.send({ text: "log it", date: NOON + HOUR });
    else {
      bot.estimator.willReturn(estimateOf(name, 900, 30));
      await bot.send({ photo: photo("p"), date: NOON + HOUR });
    }
    bot.estimator.willRoute("corrects_meal");
    bot.estimator.willReturn(estimateOf("Half", 400, 20));

    await bot.send({ text, date: NOON + HOUR + minutes * 60 });

    expect(bot.estimator.routings.at(-1)).toMatchObject({
      minutesAgo: 60 + minutes,
      logged: [expect.stringMatching(`^${name}, \\d+ kcal, ${minutes} minutes ago$`)],
    });
    expect(bot.estimator.revisions).toMatchObject([{ correction: text }]);
    expect(await meals()).toMatchObject([{ description: "Half", calories: 400 }]);
  });

  it("corrects the meal the model points at, not simply the last one", async () => {
    const { bot } = await withChili();
    await bot.send({ text: "log it", date: NOON + 1800 });
    bot.estimator.willReturn(estimateOf("Yogurt", 150, 15));
    await bot.send({ photo: photo("yogurt"), date: NOON + 3000 });
    bot.estimator.willRoute({ kind: "corrects_meal", corrected: 2 });
    bot.estimator.willReturn(estimateOf("Half a portion of chili", 363, 28));

    await bot.send({ text: "the chili was only half a portion", date: NOON + 3300 });

    expect(bot.estimator.routings.at(-1)!.logged).toEqual([
      "Yogurt, 150 kcal, 5 minutes ago",
      "Turkey chili, 725 kcal, 25 minutes ago",
    ]);
    expect((await meals()).map((m) => m.calories)).toEqual([363, 150]);
  });

  it("never offers yesterday's meals for correction, and logs the same words anew", async () => {
    const { bot } = await withChili();
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 }, { kind: "ate_recipe", portions: 1 });
    await bot.send({ text: "ate one portion", date: NOON + HOUR });

    await bot.send({ text: "ate one portion", date: NOON + 25 * HOUR });

    expect(bot.estimator.routings.at(-1)!.logged).toEqual([]);
    expect((await meals()).map((m) => m.local_date)).toEqual(["2026-12-21", "2026-12-22"]);
  });

  it("leaves yesterday's meal alone even if the model says it is corrected", async () => {
    const { bot } = await withChili();
    await bot.send({ text: "log it", date: NOON + HOUR });
    const before = await meals();
    bot.estimator.willRoute("corrects_meal");
    bot.estimator.willReturn(notAMeal);

    await bot.send({ text: "only half a portion", date: NOON + 25 * HOUR });

    expect(await meals()).toEqual(before);
  });

  it("changes no meal when the last thing was a check", async () => {
    const { bot } = await withChili();
    await bot.send({ text: "log it", date: NOON + 1800 });
    const before = await meals();
    bot.estimator.willReturn(estimateOf("Rice", 200, 4), notAMeal);
    await bot.send({ text: "/check rice", date: NOON + 2400 });
    bot.estimator.willRoute("corrects_meal");

    await bot.send({ text: "only half a portion", date: NOON + 2500 });

    expect(await meals()).toEqual(before);
  });

  it("corrects the logged portion also from a reply to the recipe", async () => {
    const { bot, recipeId } = await withChili();
    await bot.send({ text: "log it", date: NOON + HOUR });
    bot.estimator.willRoute("corrects_meal");
    bot.estimator.willReturn(estimateOf("Half", 363, 28));

    await bot.send({ text: "I only ate half a portion", reply_to_message: bot.replyTo(recipeId), date: NOON + 2 * HOUR });

    expect(await meals()).toMatchObject([{ calories: 363 }]);
  });

  it("logs a portion eaten after a snack while cooking", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Banana", 105, 1));
    await bot.send({ photo: photo("banana"), date: NOON + 600 });
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

    await bot.send({ text: "ate one portion", date: NOON + 1800 });

    expect((await meals()).map((m) => m.description)).toEqual(["Banana", "Turkey chili"]);
  });

  it("falls back to the usual handling when the model cannot be asked", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { bot } = await withChili();
    await bot.send({ text: "log it", date: NOON + HOUR });
    bot.estimator.willRoute(new EstimateError("timeout"));
    bot.estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Half", 363, 28) });

    await bot.send({ text: "only half a portion", date: NOON + HOUR + 60 });

    expect(await meals()).toMatchObject([{ calories: 363 }]);
    logged.mockRestore();
  });

  it.each(["had the chili", "two chilis please", "Jag åt chili till middag", "ate one portion", "åt en portion"])(
    "asks about the recipe on %j two hours later",
    async (text) => {
      const { bot } = await withChili();
      bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

      await bot.send({ text, date: NOON + 2 * HOUR });

      expect(firstLine(bot)).toBe(ONE_PORTION);
    },
  );

  it("finds the recipe behind a later /check when it is named, and says what was checked", async () => {
    const { bot } = await withChili();
    bot.estimator.willReturn(estimateOf("Rice", 200, 4));
    await bot.send({ text: "/check rice", date: NOON + 600 });
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

    await bot.send({ text: "ate one portion of the turkey chili", date: NOON + 1200 });

    expect(bot.estimator.routings).toMatchObject([{ logged: [], checked: "Rice" }]);
    expect(firstLine(bot)).toBe(ONE_PORTION);
  });

  it.each([
    ["right after it", NOON + 60, {}],
    ["the next day", NOON + 24 * HOUR, {}],
    ["in a reply", NOON + 24 * HOUR, { reply: true }],
  ])("gives the model the recipe's numbers when it was eaten with something else, %s", async (_l, date, how) => {
    const { bot, recipeId } = await withChili();
    bot.estimator.willRoute("ate_with_other_food");
    bot.estimator.willReturn(estimateOf("Chili and milk", 850, 62));
    const text = "had one portion of the chili with a glass of milk";

    await bot.send({ text, date, ...("reply" in how ? { reply_to_message: bot.replyTo(recipeId) } : {}) });

    expect(bot.estimator.estimates).toEqual([
      { text, recipe: "Turkey chili, 725 kcal, 55 g protein, 62.5 g carbs, 16.5 g fat" },
    ]);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await meals()).toMatchObject([{ description: "Chili and milk" }]);
  });

  it.each(["I’ve had one portion", "I have eaten one portion", "jag åt en portion", "log 1 portion"])(
    "logs from the reply %j",
    async (text) => {
      const { bot, recipeId } = await withChili();
      bot.estimator.willRoute({ kind: "ate_recipe", portions: 1 });

      await bot.send({ text, reply_to_message: bot.replyTo(recipeId) });

      expect(firstLine(bot)).toBe(ONE_PORTION);
    },
  );

  it("does not change the recipe when a reply about eating cannot be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { bot, recipeId } = await withChili();
    bot.estimator.willRoute(new EstimateError("timeout"));
    await bot.send({ text: "ate 2 portions", reply_to_message: bot.replyTo(recipeId) });
    expect(bot.telegram.lastText).toBe("Couldn't work that out just now. Reply again to retry.");
    expect(await meals()).toEqual([]);

    bot.estimator.willRoute({ kind: "ate_recipe", portions: 2 });
    await bot.send({ text: "ate 2 portions", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await meals()).toMatchObject([{ calories: 1450 }]);
    logged.mockRestore();
  });

  it("logs from a reply to the recipe at any time", async () => {
    const { bot, recipeId } = await withChili();
    bot.estimator.willRoute({ kind: "ate_recipe", portions: 2 });
    const later = NOON + 30 * 24 * HOUR;

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(recipeId), date: later });
    await bot.send({ text: "ate 2 portions", reply_to_message: bot.replyTo(recipeId), date: later });

    expect((await meals()).map((m) => m.calories)).toEqual([725, 1450]);
    expect(bot.estimator.recipeRevisions).toEqual([]);
  });

  it("still takes a reply about portions as a change of the recipe", async () => {
    const { bot, recipeId } = await withChili();
    bot.estimator.willRevise({ ...chili, portions: 6 });

    await bot.send({ text: "6 portions", reply_to_message: bot.replyTo(recipeId) });

    expect(bot.estimator.recipeRevisions).toHaveLength(1);
    expect(await meals()).toEqual([]);
  });

  it("changes the recipe when a reply only sounds like eating", async () => {
    const { bot, recipeId } = await withChili();
    bot.estimator.willRoute("recipe_change");
    bot.estimator.willRevise(chili);

    await bot.send({ text: "had no beans, use lentils", reply_to_message: bot.replyTo(recipeId) });

    expect(bot.estimator.recipeRevisions).toHaveLength(1);
    expect(await meals()).toEqual([]);
  });
});

describe("more than one of a saved meal", () => {
  async function withShake() {
    const bot = createBot();
    bot.estimator.willReturn({
      ...estimateOf("Whey shake", 120, 24.3, 3.3, 1.5),
      note: "Weighed.",
    });
    await bot.send({ photo: photo("shake") });
    await bot.send({ text: "/save shake" });
    return bot;
  }

  it.each(["2 shake", "2 shakes", "2x shake", "shake x2", "2 x 1", "double shake"])(
    "logs two on %j without the model, within the hour",
    async (text) => {
      const bot = await withShake();

      await bot.send({ text, date: NOON + 60 });

      expect(firstLine(bot)).toBe("2 × Whey shake: 240 kcal, 48.6 g protein, 6.6 g carbs, 3 g fat");
      expect(bot.estimator.estimates).toHaveLength(1);
      expect(bot.estimator.interpretations).toEqual([]);
      const [, logged] = await meals();
      expect(logged).toMatchObject({ calories: 240, protein_g: 48.6, user_text: text, note: "Weighed." });
      expect(JSON.parse(logged!.items_json)).toEqual([
        { name: "Whey shake", grams: 200, calories: 240, protein_g: 48.6, carbs_g: 6.6, fat_g: 3 },
      ]);
    },
  );

  it("logs half", async () => {
    const bot = await withShake();

    await bot.send({ text: "half shake" });

    expect(firstLine(bot)).toBe("0.5 × Whey shake: 60 kcal, 12.2 g protein, 1.7 g carbs, 0.8 g fat");
  });

  it("prefers a saved meal with exactly that name", async () => {
    const bot = await withShake();
    bot.estimator.willReturn(estimateOf("Big shake", 500, 60));
    await bot.send({ photo: photo("big") });
    await bot.send({ text: "/save 2 shakes" });

    await bot.send({ text: "2 shakes" });

    expect((await meals()).at(-1)).toMatchObject({ description: "Big shake", calories: 500 });
  });

  it("leaves other counted food to the model", async () => {
    const bot = await withShake();
    bot.estimator.willReturn(estimateOf("Two eggs", 150, 13));

    await bot.send({ text: "2 eggs", date: NOON + 2 * HOUR });

    expect(bot.estimator.estimates.at(-1)).toEqual({ text: "2 eggs" });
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
        "Correction undone. Back to: Chicken and rice (700 kcal, 55 g protein).",
        "",
        "Today: 700 kcal · 55 g protein",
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
