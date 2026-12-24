import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { insertRecipe } from "../src/db";
import { EstimateError } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import {
  at,
  createBot,
  estimateOf,
  meals,
  notAMeal,
  NOTHING_STORED,
  OWNER,
  rowCounts,
  rows,
  savedMeals,
  STRANGER,
} from "./helpers";

const USAGE =
  'Usage: /recipe kimchi fried rice 840g chicken breast. Add "4 portions" or "600 kcal each" to choose the portion size.';
const FAILED = "Couldn't make that recipe. Try again, or word it differently.";
const NOT_A_RECIPE =
  "I couldn't turn that into a recipe. Name a dish, and optionally the ingredients you have.";
const NOT_TIED = "That message isn't tied to a logged meal or a recipe.";
const NO_TARGETS = "No targets set, so portions are not sized to a goal. /goal 2200 150 sets them.";
const CHANGE_HINT = "Reply with a change, for example: make it 6 portions.";
const MISSED_AIM = "Could not get within 10% of your aim with these ingredients.";
const SAVE_HINT = "Reply /save <name> to keep one portion as a saved meal.";

/** Sums to 2,328.1 kcal and 218.73 g protein, so 582 kcal and 54.7 g in each of 4 portions. */
const friedRice: Recipe = {
  is_recipe: true,
  title: "Kimchi fried rice with chicken",
  portions: 4,
  ingredients: [
    { name: "Chicken breast", grams: 840, measure: "", calories: 1008.4, protein_g: 193.26 },
    { name: "Rice", grams: 300, measure: "", calories: 1080.4, protein_g: 21.33 },
    { name: "Kimchi", grams: 250.46, measure: "", calories: 62.4, protein_g: 4.14 },
    { name: "Sesame oil", grams: 20, measure: "1.5 tbsp", calories: 176.9, protein_g: 0 },
  ],
  steps: ["Cook the rice.", "Fry the chicken.", "Add the kimchi and rice."],
  note: "Day-old rice works best.",
  user_set_portions: false,
};

/** One portion of `friedRice`. */
const PORTION_ITEMS = [
  { name: "Chicken breast", grams: 210, calories: 252, protein_g: 48.3 },
  { name: "Rice", grams: 75, calories: 270, protein_g: 5.3 },
  { name: "Kimchi", grams: 62.6, calories: 16, protein_g: 1 },
  { name: "Sesame oil", grams: 5, calories: 44, protein_g: 0 },
];

const recipes = () => rows("SELECT * FROM recipes ORDER BY id");

/** `/recipe` as message 1, answered by the bot's message 1000. */
async function withRecipe(recipe: Recipe = friedRice) {
  const bot = createBot();
  bot.estimator.willCook(recipe);
  await bot.send({ text: "/recipe kimchi fried rice" });
  return bot;
}

/** Log one meal on the given instant. Sent as a photo, which is always a new meal. */
async function log(bot: ReturnType<typeof createBot>, name: string, iso: string) {
  bot.estimator.willReturn(estimateOf(name, 600, 30));
  await bot.send({ photo: [{ file_id: name, width: 800, height: 600 }], date: at(iso) });
}

describe("/recipe request", () => {
  it("passes the text after the command and a third of each target, rounded", async () => {
    const { send, estimator } = createBot();
    await send({ text: "/goal 2200 150" });
    estimator.willCook(friedRice);

    await send({ text: "/recipe kimchi fried rice 840g chicken breast" });

    expect(estimator.recipes).toEqual([
      { request: "kimchi fried rice 840g chicken breast", aim: { calories: 733, protein_g: 50 } },
    ]);
  });

  it("passes no aim when no targets are set", async () => {
    const { estimator } = await withRecipe();

    expect(estimator.recipes).toEqual([{ request: "kimchi fried rice", aim: null }]);
  });

  it.each([
    ["keeps line breaks", "/recipe fried rice\n840g chicken\n4 portions", "fried rice\n840g chicken\n4 portions"],
    ["accepts a request on the next line", "/recipe\nrice", "rice"],
    ["accepts the bot name suffix", "/recipe@SomeBot rice", "rice"],
  ])("%s", async (_label, text, request) => {
    const { send, estimator } = createBot();
    estimator.willCook(friedRice);

    await send({ text });

    expect(estimator.recipes).toEqual([{ request, aim: null }]);
  });
});

describe("/recipe reply", () => {
  it("replies to the command with the portion, batch, ingredients, method and note", async () => {
    const { send, estimator, telegram } = createBot();
    await send({ text: "/goal 2200 150" });
    estimator.willCook(friedRice);

    await send({ text: "/recipe kimchi fried rice" });

    expect(telegram.sent.at(-1)).toMatchObject({
      replyTo: 2,
      text: [
        "Kimchi fried rice with chicken",
        "Makes 4 portions. Each: 582 kcal, 54.7 g protein (aim 733 kcal, 50 g)",
        "Whole batch: 2,328 kcal, 218.7 g protein",
        "",
        "Ingredients (whole batch, raw weights)",
        "• Chicken breast, 840 g",
        "• Rice, 300 g",
        "• Kimchi, 250.5 g",
        "• Sesame oil, 20 g (1.5 tbsp)",
        "",
        "Method",
        "1. Cook the rice.",
        "2. Fry the chicken.",
        "3. Add the kimchi and rice.",
        "",
        "Note: Day-old rice works best.",
        "",
        MISSED_AIM,
        CHANGE_HINT,
        SAVE_HINT,
      ].join("\n"),
    });
  });

  it("says 1 portion in the singular", async () => {
    const { telegram } = await withRecipe({ ...friedRice, portions: 1 });

    expect(telegram.lastText).toContain("\nMakes 1 portion. Each: 2,328 kcal");
  });

  it("leaves out the note paragraph when the note is empty", async () => {
    const { telegram } = await withRecipe({ ...friedRice, note: "" });

    expect(telegram.lastText).not.toContain("Note:");
    expect(telegram.lastText).toContain("3. Add the kimchi and rice.\n\nNo targets set");
  });

  it("says how to set targets, instead of showing an aim, when there are none", async () => {
    const { telegram } = await withRecipe();

    expect(telegram.lastText).not.toContain("(aim");
    expect(telegram.lastText.split("\n").slice(-3)).toEqual([NO_TARGETS, CHANGE_HINT, SAVE_HINT]);
  });
});

describe("/recipe storage", () => {
  it("stores one portion with the ids of the command and the reply", async () => {
    await withRecipe();

    const [stored, ...others] = await rows<{ items_json: string }>("SELECT * FROM recipes");
    expect(others).toEqual([]);
    expect(stored).toMatchObject({
      chat_id: OWNER,
      request_message_id: 1,
      reply_message_id: 1000,
      created_at: at("2026-12-21T11:00:00Z"),
      title: "Kimchi fried rice with chicken",
      portions: 4,
      calories: 582,
      protein_g: 54.7,
    });
    expect(JSON.parse(stored!.items_json)).toEqual(PORTION_ITEMS);
  });

  it("logs no meal and leaves the day's totals unchanged", async () => {
    const bot = createBot();
    await log(bot, "Lunch", "2026-12-21T11:00:00Z");
    await bot.send({ text: "/today" });
    const before = bot.telegram.lastText;
    bot.estimator.willCook(friedRice);

    await bot.send({ text: "/recipe fried rice" });
    await bot.send({ text: "/today" });

    expect(bot.telegram.lastText).toBe(before);
    expect(await meals()).toHaveLength(1);
  });

  it("shows typing and makes no estimator call other than the recipe", async () => {
    const { estimator, telegram } = await withRecipe();

    expect(telegram.actions).toEqual([OWNER]);
    expect(estimator.recipes).toHaveLength(1);
    expect(estimator.estimates).toEqual([]);
    expect(estimator.revisions).toEqual([]);
    expect(estimator.interpretations).toEqual([]);
  });
});

describe("/recipe without a recipe", () => {
  it.each(["/recipe", "/recipe   \n ", "/recipe@SomeBot"])(
    "answers %j with the usage line without asking the model",
    async (text) => {
      const { send, estimator, telegram } = createBot();

      await send({ text });

      expect(telegram.sent.map((m) => m.text)).toEqual([USAGE]);
      expect(estimator.recipes).toEqual([]);
      expect(await recipes()).toEqual([]);
    },
  );

  it.each([
    ["the request is not a recipe", { ...friedRice, is_recipe: false }],
    ["there are no ingredients", { ...friedRice, ingredients: [] }],
  ])("says so and stores nothing when %s", async (_label, answer) => {
    const { telegram } = await withRecipe(answer);

    expect(telegram.sent).toMatchObject([{ text: NOT_A_RECIPE, replyTo: 1 }]);
    expect(await recipes()).toEqual([]);
  });

  it.each([
    ["an EstimateError", new EstimateError("timeout")],
    ["an unexpected error", new Error("boom")],
  ])("replies that it failed and stores nothing on %s", async (_label, error) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    estimator.willCook(error);

    await expect(send({ text: "/recipe rice" })).resolves.toBeDefined();

    expect(telegram.sent).toMatchObject([{ text: FAILED, replyTo: 1 }]);
    expect(await recipes()).toEqual([]);
  });

  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, estimator, telegram } = createBot();

    await send({ ...who, text: "/recipe rice" });

    expect(telegram.sent).toEqual([]);
    expect(telegram.actions).toEqual([]);
    expect(estimator.recipes).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});

describe("saving a recipe portion", () => {
  it.each([
    ["the bot's recipe", 1000],
    ["the owner's /recipe command", 1],
  ])("saves one portion from a reply to %s", async (_label, target) => {
    const { send, replyTo, telegram } = await withRecipe();

    await send({ text: "/save kimchi rice", reply_to_message: replyTo(target) });

    expect(telegram.lastText).toBe(
      'Saved "kimchi rice" as number 1: Kimchi fried rice with chicken, 582 kcal, 54.7 g protein. Send 1 or "kimchi rice" to log it again.',
    );
    const [saved] = await savedMeals();
    expect(saved).toMatchObject({
      name: "kimchi rice",
      description: "Kimchi fried rice with chicken",
      calories: 582,
      protein_g: 54.7,
      note: "One of 4 portions of a recipe.",
    });
    expect(JSON.parse(saved!.items_json)).toEqual(PORTION_ITEMS);
  });

  it("notes a single-portion recipe as one portion", async () => {
    const { send } = await withRecipe({ ...friedRice, portions: 1 });

    await send({ text: "/save rice" });

    expect(await savedMeals()).toMatchObject([{ note: "One portion of a recipe." }]);
  });

  it("saves the recipe without a reply when no meal is logged", async () => {
    const { send } = await withRecipe();

    await send({ text: "/save rice" });

    expect(await savedMeals()).toMatchObject([{ calories: 582 }]);
  });

  it.each([
    ["the recipe, made after the meal", "2026-12-21T10:59:59Z", "Kimchi fried rice with chicken"],
    ["the recipe, on an exact tie", "2026-12-21T11:00:00Z", "Kimchi fried rice with chicken"],
    ["the meal, logged after the recipe", "2026-12-21T11:00:01Z", "Lunch"],
  ])("without a reply saves %s", async (_label, mealAt, description) => {
    // The recipe is made at 11:00:00Z.
    const bot = await withRecipe();
    await log(bot, "Lunch", mealAt);

    await bot.send({ text: "/save x" });

    expect(await savedMeals()).toMatchObject([{ description }]);
  });

  it("still saves the meal from a reply to it when a recipe is newer", async () => {
    const bot = createBot();
    await log(bot, "Lunch", "2026-12-21T10:00:00Z");
    bot.estimator.willCook(friedRice);
    await bot.send({ text: "/recipe rice" });

    await bot.send({ text: "/save x", reply_to_message: bot.replyTo(1) });

    expect(await savedMeals()).toMatchObject([{ description: "Lunch" }]);
  });

  it("logs the saved portion by its number and counts it in the day's totals", async () => {
    const { send, telegram } = await withRecipe();
    await send({ text: "/save rice" });

    await send({ text: "1" });

    expect(await meals()).toMatchObject([
      { description: "Kimchi fried rice with chicken", calories: 582, protein_g: 54.7 },
    ]);
    expect(telegram.lastText).toContain("Today: 582 kcal · 54.7 g protein");
  });

  it("saves nothing from a reply to a message without a meal or a recipe", async () => {
    const { send, replyTo, telegram } = await withRecipe();

    await send({ text: "/save x", reply_to_message: replyTo(5555) });

    expect(telegram.lastText).toBe(NOT_TIED);
    expect(await savedMeals()).toEqual([]);
  });

  it("cannot save another chat's recipe, by reply or without one", async () => {
    const { send, replyTo, telegram } = createBot();
    await insertRecipe(env.DB, {
      chat_id: 555,
      request_message_id: 1,
      reply_message_id: 1000,
      created_at: at("2026-12-21T11:00:00Z"),
      title: "Theirs",
      portions: 2,
      calories: 100,
      protein_g: 5,
      items_json: "[]",
      request: null,
      recipe_json: null,
    });

    await send({ text: "/save x", reply_to_message: replyTo(1000) });
    expect(telegram.lastText).toBe(NOT_TIED);

    await send({ text: "/save x" });
    expect(telegram.lastText).toBe("Nothing logged yet to save.");
    expect(await savedMeals()).toEqual([]);
  });
});

describe("messages around a recipe", () => {
  const NEITHER =
    "I couldn't find a meal or a change to the recipe in that. Say what to change, or describe what you ate.";

  /** A lunch at 11:50 Stockholm time, then a recipe at noon. */
  async function lunchThenRecipe() {
    const bot = createBot();
    await log(bot, "Lunch", "2026-12-21T10:50:00Z");
    bot.estimator.willCook(friedRice);
    await bot.send({ text: "/recipe fried rice" });
    return bot;
  }

  it("does not offer a message sent after a recipe as a correction of an earlier meal", async () => {
    const bot = await lunchThenRecipe();
    bot.estimator.willReturn(notAMeal);

    await bot.send({ text: "make it 6 portions" });

    expect(bot.estimator.interpretations).toEqual([]);
    expect(bot.telegram.lastText).toBe(NEITHER);
    expect(await meals()).toMatchObject([{ description: "Lunch" }]);
  });

  it("changes the recipe when a plain message after it asks for a change", async () => {
    const bot = await lunchThenRecipe();
    bot.estimator.willRoute("recipe_change");
    bot.estimator.willRevise({ ...friedRice, title: "Fried rice without egg" });

    await bot.send({ text: "no egg" });

    expect(bot.estimator.routings).toEqual([
      {
        text: "no egg",
        title: friedRice.title,
        ingredients: friedRice.ingredients.map((item) => item.name),
      },
    ]);
    expect(bot.estimator.recipeRevisions).toMatchObject([
      { request: "fried rice", change: "no egg", recipe: { title: friedRice.title } },
    ]);
    expect(bot.telegram.lastText.split("\n")[0]).toBe("Updated: Fried rice without egg");
    // Only the lunch photo was ever estimated, and it is still the only meal.
    expect(bot.estimator.estimates).toHaveLength(1);
    expect(await meals()).toMatchObject([{ description: "Lunch" }]);
    expect(await rows("SELECT title FROM recipes ORDER BY id")).toEqual([
      { title: friedRice.title },
      { title: "Fried rice without egg" },
    ]);
  });

  it("says so when a plain message after a recipe is neither a change nor a meal", async () => {
    const bot = await lunchThenRecipe();
    bot.estimator.willRoute("other");

    await bot.send({ text: "thanks" });

    expect(bot.telegram.lastText).toBe(NEITHER);
    expect(bot.estimator.estimates).toHaveLength(1);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await meals()).toMatchObject([{ description: "Lunch" }]);
  });

  it("falls back to a meal estimate, changing nothing, when it cannot tell", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = await lunchThenRecipe();
    bot.estimator.willRoute(new Error("model unavailable"));
    bot.estimator.willReturn(notAMeal);

    await bot.send({ text: "no egg" });

    expect(bot.telegram.lastText).toBe(NEITHER);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await rows("SELECT COUNT(*) AS n FROM recipes")).toEqual([{ n: 1 }]);
  });

  it("logs a saved meal sent by name after a recipe without asking what it is", async () => {
    const bot = await lunchThenRecipe();
    await bot.send({ text: "/save lunchbox" });

    await bot.send({ text: "lunchbox" });

    expect(bot.estimator.routings).toEqual([]);
    expect((await meals()).at(-1)).toMatchObject({ user_text: "lunchbox" });
  });

  it("does not ask what a message is about when no recipe was made", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Banana", 105, 1.3));

    await bot.send({ text: "a banana" });

    expect(bot.estimator.routings).toEqual([]);
  });

  it("still logs a meal described after a recipe, as a new meal", async () => {
    const bot = await lunchThenRecipe();
    bot.estimator.willReturn(estimateOf("Banana", 105, 1.3));

    await bot.send({ text: "a banana" });

    expect(await meals()).toMatchObject([{ description: "Lunch" }, { description: "Banana" }]);
  });

  it("checks a message against the last meal again once a meal is logged after the recipe", async () => {
    const bot = await lunchThenRecipe();
    await log(bot, "Snack", "2026-12-21T11:05:00Z");
    bot.estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("Big snack", 300, 9) });

    await bot.send({ text: "it was a big one", date: at("2026-12-21T11:06:00Z") });

    expect(bot.estimator.routings).toEqual([]);

    expect(bot.estimator.interpretations).toHaveLength(1);
    expect(await meals()).toMatchObject([{ description: "Lunch" }, { description: "Big snack" }]);
  });

  it("checks a message against the last meal again an hour after the recipe", async () => {
    const bot = await lunchThenRecipe();
    await log(bot, "Snack", "2026-12-21T10:55:00Z");
    bot.estimator.willReturn(estimateOf("Tea", 2, 0));

    // 12:01: over an hour after the recipe and after both meals, so no follow-up check at all.
    await bot.send({ text: "tea", date: at("2026-12-21T12:01:00Z") });

    expect(bot.estimator.routings).toEqual([]);

    expect(bot.estimator.interpretations).toEqual([]);
    expect(await meals()).toHaveLength(3);
  });

  it("treats a text reply to a recipe as a change to it, not as a meal correction", async () => {
    const bot = await lunchThenRecipe();
    bot.estimator.willRevise({ ...friedRice, portions: 6 });
    const recipeMessage = bot.telegram.sent.at(-1)!.messageId;

    await bot.send({ text: "make it 6 portions", reply_to_message: bot.replyTo(recipeMessage) });

    expect(bot.telegram.lastText).toContain("Updated: Kimchi fried rice with chicken\nMakes 6 portions.");
    expect(bot.estimator.revisions).toEqual([]);
    expect(await meals()).toMatchObject([{ description: "Lunch" }]);
  });

  it.each([
    ["a photo", { photo: [{ file_id: "p1", width: 800, height: 600 }] }],
    ["an image file", { document: { file_id: "d1", mime_type: "image/jpeg", file_size: 1000 } }],
  ])("does not log a meal for %s captioned with a command", async (_label, media) => {
    const { send, estimator, telegram } = createBot();

    await send({ caption: "/recipe something with this", ...media });

    expect(telegram.lastText).toBe(
      "Commands don't work as a photo caption. Send the command as a text message, or send the photo with a normal caption.",
    );
    expect(estimator.estimates).toEqual([]);
    expect(estimator.recipes).toEqual([]);
    expect(telegram.downloads).toEqual([]);
    expect(await meals()).toEqual([]);
  });
});
