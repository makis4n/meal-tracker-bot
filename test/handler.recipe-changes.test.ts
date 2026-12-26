import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertRecipe, type RecipeRow } from "../src/db";
import { EstimateError } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import type { TelegramMessage } from "../src/telegram";
import {
  createBot,
  estimateOf,
  meals,
  NOON,
  NOTHING_STORED,
  OWNER,
  rowCounts,
  rows,
  savedMeals,
  STRANGER,
} from "./helpers";

const CHANGE_FAILED = "Couldn't change that recipe. Try again, or word it differently.";
const CHANGE_NOT_APPLIED =
  "I couldn't apply that. Say what to change, for example: make it 6 portions. To log a portion, reply /save dinner, then send dinner.";
const TOO_OLD = "That recipe is too old to change. Use /recipe to make a new one.";
const NOT_TIED_REPLY =
  "That isn't a logged meal. To log something new, send it without replying.";
const MISSED_AIM = "Couldn't get within 10% of your aim with these ingredients.";
const HINT = "Reply with a change. To log a portion, reply /save dinner, then send dinner.";

/** `/goal 3000 150` with three main meals, so 10% is exactly 100 kcal and 5 g. */
const AIM = { calories: 1000, protein_g: 50 };

type Bot = ReturnType<typeof createBot>;

/** A one-portion recipe, so one portion comes to exactly these numbers. */
function dish(calories: number, protein_g: number, fields: Partial<Recipe> = {}): Recipe {
  return {
    is_recipe: true,
    title: "Stew",
    portions: 1,
    ingredients: [
      { name: `Mix ${calories}/${protein_g}`, grams: 500, measure: "", calories, protein_g },
    ],
    steps: ["Cook it."],
    note: "",
    user_set_portions: false,
    ...fields,
  };
}

const onAim = dish(1000, 50);

const storedRecipes = () => rows<RecipeRow>("SELECT * FROM recipes ORDER BY id");

async function withGoal(now?: () => number) {
  const bot = createBot(now);
  await bot.send({ text: "/goal 3000 150" });
  return bot;
}

/** Targets set, then `/recipe stew` answered with `first`. */
async function cook(first: Recipe, ...adjusted: (Recipe | Error)[]) {
  const bot = await withGoal();
  bot.estimator.willCook(first);
  bot.estimator.willAdjust(...adjusted);
  const command = await bot.send({ text: "/recipe stew" });
  return {
    ...bot,
    commandId: command.message!.message_id,
    recipeId: bot.telegram.sent.at(-1)!.messageId,
  };
}

/** Reply to a message with a text; returns the id of the reply sent by the owner. */
async function change(bot: Bot, targetId: number, text: string, fields: Partial<TelegramMessage> = {}) {
  const update = await bot.send({ text, reply_to_message: bot.replyTo(targetId), ...fields });
  return update.message!.message_id;
}

/** Log a meal, save it and mark it as had every day. */
async function addDaily(bot: Bot, calories: number, protein: number) {
  bot.estimator.willReturn(estimateOf("shake", calories, protein));
  await bot.send({ photo: [{ file_id: "shake", width: 800, height: 600 }] });
  await bot.send({ text: "/save shake" });
  await bot.send({ text: "/daily shake" });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("check and adjust", () => {
  it.each([
    ["calories exactly 10% under", 900, 50],
    ["calories exactly 10% over", 1100, 50],
    ["protein exactly 10% under", 1000, 45],
    ["protein exactly 10% over", 1000, 55],
  ])("does not adjust with %s", async (_label, calories, protein) => {
    const { estimator, telegram } = await cook(dish(calories, protein));

    expect(estimator.recipeAdjustments).toEqual([]);
    expect(telegram.actions).toEqual([OWNER]);
    expect(telegram.lastText).not.toContain(MISSED_AIM);
  });

  it.each([
    ["calories just under", 899, 50],
    ["calories just over", 1101, 50],
    ["protein just under", 1000, 44.9],
    ["protein just over", 1000, 55.1],
  ])("asks once for adjusted amounts with %s", async (_label, calories, protein) => {
    const first = dish(calories, protein);

    const { estimator, telegram } = await cook(first);

    expect(estimator.recipeAdjustments).toEqual([
      {
        request: "stew",
        recipe: first,
        portion: { calories, protein_g: protein, carbs_g: null, fat_g: null },
        aim: AIM,
      },
    ]);
    expect(telegram.actions).toEqual([OWNER, OWNER]);
  });

  it("passes one portion as summed by the app, not the whole batch", async () => {
    const { estimator } = await cook(dish(2600, 130, { portions: 2 }));

    expect(estimator.recipeAdjustments).toMatchObject([
      { portion: { calories: 1300, protein_g: 65 } },
    ]);
  });

  it("shows and stores the adjusted recipe when it is closer to the aim", async () => {
    const adjusted = dish(1150, 50);

    const { telegram } = await cook(dish(1300, 50), adjusted);

    expect(telegram.lastText).toContain("Each: 1,150 kcal, 50 g protein");
    expect(telegram.lastText).toContain("• Mix 1150/50, 500 g");
    expect(telegram.lastText).not.toContain("Mix 1300/50");
    const [stored] = await storedRecipes();
    expect(stored).toMatchObject({ calories: 1150, protein_g: 50 });
    expect(JSON.parse(stored!.recipe_json!)).toEqual(adjusted);
    expect(JSON.parse(stored!.items_json)).toMatchObject([{ name: "Mix 1150/50" }]);
  });

  it.each([
    ["equally far off", 1300, dish(700, 50)],
    ["further off", 1300, dish(1400, 50)],
    ["not a recipe", 1300, dish(1000, 50, { is_recipe: false })],
    // Far enough off that an empty recipe's error of 100% would count as closer.
    ["without ingredients", 2500, dish(1000, 50, { ingredients: [] })],
  ])("keeps the first recipe when the adjusted one is %s", async (_label, calories, adjusted) => {
    const first = dish(calories, 50);

    const { estimator, telegram } = await cook(first, adjusted);

    expect(estimator.recipeAdjustments).toHaveLength(1);
    expect(telegram.lastText).toContain(`• Mix ${calories}/50, 500 g`);
    const [stored] = await storedRecipes();
    expect(stored!.calories).toBe(calories);
    expect(JSON.parse(stored!.recipe_json!)).toEqual(first);
  });

  it.each([
    ["an EstimateError", new EstimateError("timeout")],
    ["an unexpected error", new Error("boom")],
  ])("sends and stores the first recipe when adjusting throws %s", async (_label, error) => {
    const { telegram } = await cook(dish(1300, 50), error);

    expect(telegram.sent).toHaveLength(2); // The /goal answer and the recipe.
    expect(telegram.lastText.startsWith("Stew\nMakes 1 portion. Each: 1,300 kcal")).toBe(true);
    expect(await storedRecipes()).toMatchObject([{ calories: 1300 }]);
  });

  it("leaves portions the user chose alone and does not report a missed aim", async () => {
    const { estimator, telegram } = await cook(dish(2000, 10, { user_set_portions: true }));

    expect(estimator.recipeAdjustments).toEqual([]);
    expect(telegram.lastText).toContain("(aim 1,000 kcal, 50 g protein)");
    expect(telegram.lastText).not.toContain(MISSED_AIM);
  });

  it("does not adjust when no targets are set", async () => {
    const bot = createBot();
    bot.estimator.willCook(dish(5000, 1));

    await bot.send({ text: "/recipe stew" });

    expect(bot.estimator.recipeAdjustments).toEqual([]);
    expect(bot.telegram.lastText).not.toContain(MISSED_AIM);
  });

  it("does not adjust when the daily items cover the calorie target", async () => {
    const bot = await withGoal();
    await addDaily(bot, 3000, 30);
    bot.estimator.willCook(dish(5000, 1));

    await bot.send({ text: "/recipe stew" });

    expect(bot.estimator.recipeAdjustments).toEqual([]);
    expect(bot.telegram.lastText).toContain("already cover your calorie target");
    expect(bot.telegram.lastText).not.toContain(MISSED_AIM);
  });

  it("ignores protein when the daily items leave no protein to aim for", async () => {
    const bot = await withGoal();
    await addDaily(bot, 300, 180);
    bot.estimator.willCook(dish(900, 80));

    await bot.send({ text: "/recipe stew" });

    expect(bot.estimator.recipes).toMatchObject([{ aim: { calories: 900, protein_g: 0 } }]);
    expect(bot.estimator.recipeAdjustments).toEqual([]);
    expect(bot.telegram.lastText).not.toContain(MISSED_AIM);
  });
});

describe("check and adjust time limit", () => {
  /** A bot whose clock moves on by `elapsed` ms while the model writes or changes a recipe. */
  async function slowBot(elapsed: number) {
    let time = 1_000_000;
    const bot = await withGoal(() => time);
    const { estimator } = bot;
    const recipe = estimator.recipe.bind(estimator);
    estimator.recipe = async (input) => {
      time += elapsed;
      return recipe(input);
    };
    const reviseRecipe = estimator.reviseRecipe.bind(estimator);
    estimator.reviseRecipe = async (input) => {
      time += elapsed;
      return reviseRecipe(input);
    };
    return bot;
  }

  it.each([
    [30_000, 1],
    [30_001, 0],
  ])("after %i ms for the first recipe makes %i adjustment calls", async (elapsed, count) => {
    const bot = await slowBot(elapsed);
    bot.estimator.willCook(dish(1300, 50));

    await bot.send({ text: "/recipe stew" });

    expect(bot.estimator.recipeAdjustments).toHaveLength(count);
    expect(bot.telegram.lastText).toContain("Each: 1,300 kcal");
    expect(bot.telegram.lastText).toContain(MISSED_AIM);
  });

  it("applies to a slow change as well", async () => {
    const bot = await slowBot(30_001);
    bot.estimator.willCook(onAim);
    await bot.send({ text: "/recipe stew" });
    bot.estimator.willRevise(dish(1300, 50));

    await change(bot, bot.telegram.sent.at(-1)!.messageId, "more rice");

    expect(bot.estimator.recipeAdjustments).toEqual([]);
    expect(bot.telegram.lastText).toContain("Updated: Stew");
  });
});

describe("missed aim line", () => {
  it("sits directly above the two hints when the final recipe is still off", async () => {
    const { telegram } = await cook(dish(1300, 50), dish(1200, 50));

    expect(telegram.lastText.split("\n").slice(-2)).toEqual([MISSED_AIM, HINT]);
  });

  it("is left out when the adjusted recipe is within 10%", async () => {
    const { telegram } = await cook(dish(1300, 50), dish(1100, 50));

    expect(telegram.lastText).not.toContain(MISSED_AIM);
    expect(telegram.lastText.split("\n").at(-1)).toBe(HINT);
  });
});

describe("changing a recipe by replying", () => {
  it.each([
    ["the bot's recipe", "recipeId"],
    ["the owner's /recipe command", "commandId"],
  ] as const)("revises from a reply to %s without touching meals", async (_label, target) => {
    const bot = await cook(onAim);
    bot.estimator.willRevise(onAim);

    await change(bot, bot[target], "no sesame oil");

    expect(bot.estimator.recipeRevisions).toEqual([
      { request: "stew", recipe: onAim, change: "no sesame oil", aim: AIM },
    ]);
    expect(bot.estimator.recipes).toHaveLength(1);
    expect(bot.estimator.revisions).toEqual([]);
    expect(bot.estimator.interpretations).toEqual([]);
    expect(bot.estimator.estimates).toEqual([]);
    expect(await meals()).toEqual([]);
  });

  it("answers the change message with the revised numbers under an Updated title", async () => {
    const bot = await cook(onAim);
    bot.estimator.willRevise(dish(1050, 52));

    const changeId = await change(bot, bot.recipeId, "add an egg");

    const sent = bot.telegram.sent.at(-1)!;
    expect(sent.replyTo).toBe(changeId);
    expect(sent.text.split("\n").slice(0, 2)).toEqual([
      "Updated: Stew",
      "Makes 1 portion. Each: 1,050 kcal, 52 g protein (aim 1,000 kcal, 50 g protein)",
    ]);
  });

  it("stores the revision as a new row and leaves the first untouched", async () => {
    const bot = await cook(onAim);
    const before = await storedRecipes();
    bot.estimator.willRevise(dish(1050, 52));

    const changeId = await change(bot, bot.recipeId, "add an egg");

    const [first, second, ...others] = await storedRecipes();
    expect(others).toEqual([]);
    expect([first]).toEqual(before);
    expect(second).toMatchObject({
      request_message_id: changeId,
      reply_message_id: bot.telegram.sent.at(-1)!.messageId,
      request: "stew\nChange: add an egg",
      calories: 1050,
      protein_g: 52,
    });
    expect(JSON.parse(second!.recipe_json!)).toEqual(dish(1050, 52));
  });

  it("builds a second change on the updated recipe and the accumulated request", async () => {
    const bot = await cook(onAim);
    const updated = dish(1050, 52);
    bot.estimator.willRevise(updated, onAim);
    await change(bot, bot.recipeId, "add an egg");

    await change(bot, bot.telegram.sent.at(-1)!.messageId, "less salt");

    expect(bot.estimator.recipeRevisions[1]).toEqual({
      request: "stew\nChange: add an egg",
      recipe: updated,
      change: "less salt",
      aim: AIM,
    });
    expect((await storedRecipes()).at(-1)!.request).toBe(
      "stew\nChange: add an egg\nChange: less salt",
    );
  });

  it.each([
    ["a reply to the original", "original", 1000],
    ["a reply to the updated one", "updated", 1050],
    ["no reply", "none", 1050],
  ])("saves the right portion with %s", async (_label, target, calories) => {
    const bot = await cook(onAim);
    bot.estimator.willRevise(dish(1050, 52));
    await change(bot, bot.recipeId, "add an egg");
    const ids: Record<string, number> = {
      original: bot.recipeId,
      updated: bot.telegram.sent.at(-1)!.messageId,
    };

    await bot.send({
      text: "/save x",
      ...(target === "none" ? {} : { reply_to_message: bot.replyTo(ids[target]!) }),
    });

    expect(await savedMeals()).toMatchObject([{ calories }]);
  });

  it("adjusts a revision that misses the aim", async () => {
    const bot = await cook(onAim);
    const revised = dish(1300, 50);
    bot.estimator.willRevise(revised);
    bot.estimator.willAdjust(dish(1050, 50));

    await change(bot, bot.recipeId, "more rice");

    expect(bot.estimator.recipeAdjustments).toEqual([
      {
        request: "stew\nChange: more rice",
        recipe: revised,
        portion: { calories: 1300, protein_g: 50, carbs_g: null, fat_g: null },
        aim: AIM,
      },
    ]);
    expect(bot.telegram.lastText).toContain("Updated: Stew\nMakes 1 portion. Each: 1,050 kcal");
    expect((await storedRecipes()).at(-1)!.calories).toBe(1050);
  });

  it("does not adjust a revision whose portions the user chose", async () => {
    const bot = await cook(onAim);
    bot.estimator.willRevise(dish(3000, 150, { portions: 6, user_set_portions: true }));

    await change(bot, bot.recipeId, "make it 6 portions");

    expect(bot.estimator.recipeAdjustments).toEqual([]);
    expect(bot.telegram.lastText).toContain("Makes 6 portions. Each: 500 kcal");
    expect(bot.telegram.lastText).not.toContain(MISSED_AIM);
  });

  it("aims a revision at the current plan, not the one the recipe was made with", async () => {
    const bot = await cook(onAim);
    await bot.send({ text: "/plan 4" });
    bot.estimator.willRevise(dish(750, 38));

    await change(bot, bot.recipeId, "smaller");

    expect(bot.estimator.recipeRevisions).toMatchObject([
      { aim: { calories: 750, protein_g: 38 } },
    ]);
  });
});

describe("a change that does not produce a recipe", () => {
  it.each([
    ["the call throws an EstimateError", new EstimateError("timeout"), CHANGE_FAILED],
    ["the call throws another error", new Error("boom"), CHANGE_FAILED],
    ["the result is not a recipe", dish(1000, 50, { is_recipe: false }), CHANGE_NOT_APPLIED],
    ["the result has no ingredients", dish(1000, 50, { ingredients: [] }), CHANGE_NOT_APPLIED],
  ])("says so and keeps only the original when %s", async (_label, result, text) => {
    const bot = await cook(onAim);
    const before = await storedRecipes();
    bot.estimator.willRevise(result);

    const changeId = await change(bot, bot.recipeId, "thanks");

    expect(bot.telegram.sent.at(-1)).toMatchObject({ text, replyTo: changeId });
    expect(await storedRecipes()).toEqual(before);
  });

  it.each([
    ["the failure message", "bot", "error"],
    ["the owner's failed change", "owner", "error"],
    ["the not-applied message", "bot", "unusable"],
    ["the owner's change that was not applied", "owner", "unusable"],
  ])("can be retried by replying to %s", async (_label, target, kind) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = await cook(onAim);
    bot.estimator.willRevise(
      kind === "error" ? new EstimateError("timeout") : { ...onAim, is_recipe: false },
      onAim,
    );
    const changeId = await change(bot, bot.recipeId, "no oil");
    const failureId = bot.telegram.sent.at(-1)!.messageId;

    await change(bot, target === "bot" ? failureId : changeId, "no oil please");

    expect(bot.estimator.recipeRevisions).toHaveLength(2);
    // The retry starts from the original recipe and request, not from the failed attempt.
    expect(bot.estimator.recipeRevisions[1]).toMatchObject({
      request: bot.estimator.recipeRevisions[0]!.request,
      change: "no oil please",
    });
    expect(bot.telegram.lastText.split("\n")[0]).toBe(`Updated: ${onAim.title}`);
  });
});

describe("recipes that cannot be changed", () => {
  const row = {
    chat_id: OWNER,
    request_message_id: 500,
    reply_message_id: 501,
    created_at: NOON,
    title: "Old",
    portions: 1,
    calories: 100,
    protein_g: 5,
    carbs_g: null,
    fat_g: null,
    items_json: "[]",
  };
  const json = JSON.stringify(onAim);

  it.each([
    ["no request or recipe", null, null],
    ["no request", null, json],
    ["no recipe", "stew", null],
    ["a recipe that is not JSON", "stew", "{oops"],
    ["a recipe that does not match the schema", "stew", JSON.stringify({ title: "Stew" })],
    ["a recipe that is JSON null", "stew", "null"],
  ])("says a stored row with %s is too old, without a model call", async (_label, request, recipe_json) => {
    const bot = createBot();
    await insertRecipe(env.DB, { ...row, request, recipe_json });

    await change(bot, 501, "make it 6 portions");

    expect(bot.telegram.sent.map((m) => m.text)).toEqual([TOO_OLD]);
    expect(bot.telegram.actions).toEqual([]);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await storedRecipes()).toHaveLength(1);
  });

  it("does not treat a reply as a change to another chat's recipe with the same message id", async () => {
    const bot = createBot();
    await insertRecipe(env.DB, { ...row, chat_id: 555, request: "stew", recipe_json: json });

    await change(bot, 501, "make it 6 portions");

    expect(bot.telegram.sent.map((m) => m.text)).toEqual([NOT_TIED_REPLY]);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await storedRecipes()).toHaveLength(1);
  });

  it.each([
    ["a stranger", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("ignores a reply to a recipe from %s", async (_label, who) => {
    const bot = createBot();
    // Stored for the chat the reply comes from, so only the access check can stop it.
    await insertRecipe(env.DB, { ...row, chat_id: who.chat.id, request: "stew", recipe_json: json });

    await change(bot, 501, "make it 6 portions", who);

    expect(bot.telegram.sent).toEqual([]);
    expect(bot.telegram.actions).toEqual([]);
    expect(bot.estimator.recipeRevisions).toEqual([]);
    expect(await rowCounts()).toEqual({ ...NOTHING_STORED, recipes: 1 });
  });
});
