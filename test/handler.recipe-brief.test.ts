import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { insertRecipe, type RecipeRow } from "../src/db";
import type { Recipe, RecipeChange } from "../src/recipe";
import { createBot, type FakeEstimator, NOON, OWNER, rows, savedMeals } from "./helpers";

const CHANGE_NOT_APPLIED =
  "I couldn't apply that. Say what to change, for example: make it 6 portions. To log a portion, reply /save dinner, then send dinner.";
const TOO_OLD = "That recipe is too old to change. Use /recipe to make a new one.";
const MISSED_AIM = "Couldn't get within 10% of your aim with these ingredients.";
const OFF_AIM = "This puts a portion more than 10% off your aim.";
const ALTERNATIVES = ["courgette (160 g)", "baby corn (150 g)"];
const OFFERED =
  "Alternatives: courgette (160 g), baby corn (150 g). Reply with one to add it.";
const SUMMARY = "Left out the pepper. It works without it.";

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

/** On the aim of `/goal 3000 150` with three main meals: 1,000 kcal and 50 g. */
const onAim = dish(1000, 50);
/** `onAim` after a change, still within 10% of that aim. */
const updated = dish(960, 48.4);

/** A short answer to a change, unless `fields` says otherwise. */
function short(recipe: Recipe = updated, fields: Partial<RecipeChange> = {}): RecipeChange {
  return { recipe, summary: SUMMARY, alternatives: ALTERNATIVES, full: false, ...fields };
}

const storedRecipes = () => rows<RecipeRow>("SELECT * FROM recipes ORDER BY id");

const lastMessageId = (bot: Bot) => bot.telegram.sent.at(-1)!.messageId;

/** `/recipe stew` answered with `first`, after `/goal 3000 150` unless `goal` is false. */
async function cook(first: Recipe = onAim, { goal = true } = {}) {
  const bot = createBot();
  if (goal) await bot.send({ text: "/goal 3000 150" });
  bot.estimator.willCook(first);
  const command = await bot.send({ text: "/recipe stew" });
  return { ...bot, commandId: command.message!.message_id, recipeId: lastMessageId(bot) };
}

/** Reply to a message with a text; returns the id of the reply sent by the owner. */
async function change(bot: Bot, targetId: number, text: string) {
  const update = await bot.send({ text, reply_to_message: bot.replyTo(targetId) });
  return update.message!.message_id;
}

/** A recipe, then "no peppers" sent as a reply to it and answered with `answer`. */
async function changed(answer: RecipeChange | Recipe = short()) {
  const bot = await cook();
  bot.estimator.willRevise(answer);
  const changeId = await change(bot, bot.recipeId, "no peppers");
  return { ...bot, changeId, answerId: lastMessageId(bot) };
}

/** How many calls of each kind the estimator has had. */
const calls = (estimator: FakeEstimator) => ({
  estimate: estimator.estimates.length,
  revise: estimator.revisions.length,
  interpret: estimator.interpretations.length,
  recipe: estimator.recipes.length,
  reviseRecipe: estimator.recipeRevisions.length,
  adjustRecipe: estimator.recipeAdjustments.length,
  routeAfterRecipe: estimator.routings.length,
});

/** The whole reply for `updated` with the goal set. */
const FULL_UPDATED = [
  "Updated: Stew",
  "Makes 1 portion. Each: 960 kcal, 48 g protein (aim 1,000 kcal, 50 g protein)",
  "",
  "Ingredients (whole batch, raw weights)",
  "• Mix 960/48.4, 500 g",
  "",
  "Method",
  "1. Cook it.",
  "",
  "Reply with a change. To log a portion, reply /save dinner, then send dinner.",
].join("\n");

describe("short answer to a change", () => {
  it("is only what changed and the alternatives: no title, numbers or hints", async () => {
    const bot = await cook(onAim, { goal: false });
    bot.estimator.willRevise(short(dish(1201, 80.5, { portions: 2 })));

    const changeId = await change(bot, bot.recipeId, "no peppers");

    expect(bot.telegram.sent.at(-1)).toMatchObject({
      replyTo: changeId,
      text: [SUMMARY, OFFERED].join("\n"),
    });
  });

  it("stays the same two lines when targets are set and the portion is near the aim", async () => {
    const { telegram } = await changed();

    expect(telegram.lastText).toBe([SUMMARY, OFFERED].join("\n"));
  });

  it("says Changed as asked when there is no summary", async () => {
    const { telegram } = await changed(short(updated, { summary: "" }));

    expect(telegram.lastText.split("\n")[0]).toBe("Changed as asked.");
  });

  it("leaves out the alternatives line when there are none", async () => {
    const { telegram } = await changed(short(updated, { alternatives: [] }));

    expect(telegram.lastText).not.toContain("You could use instead");
  });

  it("shows and remembers only the first three alternatives", async () => {
    const { telegram } = await changed(short(updated, { alternatives: ["a", "b", "c", "d"] }));

    expect(telegram.lastText).toContain("Alternatives: a, b, c. Reply with one to add it.");
    expect((await storedRecipes()).at(-1)!.request).toBe(
      "stew\nChange: no peppers. Offered instead: a, b, c.",
    );
  });

  it("is not adjusted when off the aim, and warns about it under the summary", async () => {
    const { telegram, estimator } = await changed(short(dish(700, 50)));

    expect(estimator.recipeAdjustments).toEqual([]);
    expect(telegram.lastText).toBe([SUMMARY, OFF_AIM, OFFERED].join("\n"));
  });

  it("does not report a missed aim for portions the user chose", async () => {
    const { telegram, estimator } = await changed(
      short(dish(700, 50, { user_set_portions: true })),
    );

    expect(estimator.recipeAdjustments).toEqual([]);
    expect(telegram.lastText).not.toContain(MISSED_AIM);
  });

  it("stores the updated recipe as a new row and leaves the original untouched", async () => {
    const bot = await cook();
    const before = await storedRecipes();
    bot.estimator.willRevise(short());

    const changeId = await change(bot, bot.recipeId, "no peppers");

    const [first, second, ...others] = await storedRecipes();
    expect(others).toEqual([]);
    expect([first]).toEqual(before);
    expect(second).toMatchObject({
      request_message_id: changeId,
      reply_message_id: lastMessageId(bot),
      calories: 960,
      protein_g: 48.4,
    });
    expect(JSON.parse(second!.recipe_json!)).toEqual(updated);
  });

  it.each([
    [
      "what was offered",
      "no peppers",
      ALTERNATIVES,
      "stew\nChange: no peppers. Offered instead: courgette (160 g), baby corn (150 g).",
    ],
    [
      "no doubled punctuation",
      "no peppers!",
      ALTERNATIVES,
      "stew\nChange: no peppers. Offered instead: courgette (160 g), baby corn (150 g).",
    ],
    ["the change alone without alternatives", "no peppers", [], "stew\nChange: no peppers"],
  ])("keeps %s in the request history", async (_label, text, alternatives, request) => {
    const bot = await cook();
    bot.estimator.willRevise(short(updated, { alternatives }));

    await change(bot, bot.recipeId, text);

    expect((await storedRecipes()).at(-1)!.request).toBe(request);
  });

  it("adds an offered alternative from a reply, knowing what was offered", async () => {
    const bot = await changed();
    bot.estimator.willRevise(short(onAim, { alternatives: [] }));

    await change(bot, bot.answerId, "courgette");

    expect(bot.estimator.recipeRevisions[1]).toMatchObject({
      request: "stew\nChange: no peppers. Offered instead: courgette (160 g), baby corn (150 g).",
      recipe: updated,
      change: "courgette",
    });
    const stored = await storedRecipes();
    expect(stored).toHaveLength(3);
    expect(JSON.parse(stored[2]!.recipe_json!)).toEqual(onAim);
  });

  it.each([
    ["as a reply to it", true],
    ["without a reply", false],
  ])("saves the updated portion with /save %s", async (_label, asReply) => {
    const bot = await changed();

    await bot.send({
      text: "/save x",
      ...(asReply ? { reply_to_message: bot.replyTo(bot.answerId) } : {}),
    });

    expect(await savedMeals()).toMatchObject([{ calories: 960, protein_g: 48.4 }]);
  });

  it("is given for a plain message after a recipe that is routed as a change", async () => {
    const bot = await cook(onAim, { goal: false });
    bot.estimator.willRoute("recipe_change");
    bot.estimator.willRevise(short());

    await bot.send({ text: "no peppers" });

    expect(bot.telegram.lastText).toBe(
      [SUMMARY, OFFERED].join("\n"),
    );
  });

  it("tells the router what was offered when an alternative is sent plainly", async () => {
    const bot = await changed();
    bot.estimator.willRoute("recipe_change");
    bot.estimator.willRevise(short(onAim, { alternatives: [] }));

    await bot.send({ text: "courgette" });

    expect(bot.estimator.routings[0]).toMatchObject({ text: "courgette", offered: ALTERNATIVES });
    expect(bot.estimator.recipeRevisions.at(-1)).toMatchObject({ change: "courgette" });
  });
});

describe("full answer to a change", () => {
  it("is shown in full, adjusted to the aim, and keeps no offer in the history", async () => {
    const bot = await cook();
    bot.estimator.willRevise(short(dish(1300, 50), { full: true }));
    bot.estimator.willAdjust(updated);

    await change(bot, bot.recipeId, "no peppers");

    expect(bot.estimator.recipeAdjustments).toHaveLength(1);
    expect(bot.telegram.lastText).toBe(FULL_UPDATED);
    expect((await storedRecipes()).at(-1)!.request).toBe("stew\nChange: no peppers");
  });
});

describe("asking for the full recipe", () => {
  it.each([
    "full recipe",
    "Full Recipe ",
    "full",
    "recipe",
    "show recipe",
    "show full recipe",
    "whole recipe",
  ])("resends the updated recipe for %j without a model call or a new row", async (text) => {
    const bot = await changed();
    const before = calls(bot.estimator);
    const stored = await storedRecipes();

    const askId = await change(bot, bot.answerId, text);

    expect(bot.telegram.sent.at(-1)).toMatchObject({ text: FULL_UPDATED, replyTo: askId });
    expect(calls(bot.estimator)).toEqual(before);
    expect(await storedRecipes()).toEqual(stored);
  });

  it("resends an unchanged recipe without the Updated title", async () => {
    const bot = await cook();
    const original = bot.telegram.lastText;

    await change(bot, bot.recipeId, "full recipe");

    expect(bot.telegram.lastText).toBe(original);
    expect(original.startsWith("Stew\n")).toBe(true);
  });

  it.each([
    ["the resent recipe", "resent"],
    ["the owner's request for it", "ask"],
  ])("can be followed by a change sent as a reply to %s", async (_label, target) => {
    const bot = await changed();
    const askId = await change(bot, bot.answerId, "full recipe");
    const resentId = lastMessageId(bot);
    bot.estimator.willRevise(short(onAim));

    await change(bot, target === "resent" ? resentId : askId, "less salt");

    expect(bot.estimator.recipeRevisions[1]).toMatchObject({
      recipe: updated,
      change: "less salt",
    });
  });

  it("resends the latest recipe for a plain message, without routing it", async () => {
    const bot = await changed();
    const before = calls(bot.estimator);

    const update = await bot.send({ text: "full recipe" });

    expect(bot.telegram.sent.at(-1)).toMatchObject({
      text: FULL_UPDATED,
      replyTo: update.message!.message_id,
    });
    expect(calls(bot.estimator)).toEqual(before);
    expect(await storedRecipes()).toHaveLength(2);
  });

  it("says a recipe that cannot be read back is too old", async () => {
    const bot = createBot();
    await insertRecipe(env.DB, {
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
      request: "stew",
      recipe_json: null,
    });

    await change(bot, 501, "full recipe");

    expect(bot.telegram.sent.map((m) => m.text)).toEqual([TOO_OLD]);
  });

  it.each(["show me the full recipe please", "full recipe with rice"])(
    "treats %j as a change, not as a request to resend",
    async (text) => {
      const bot = await cook();
      bot.estimator.willRevise(short());

      await change(bot, bot.recipeId, text);

      expect(bot.estimator.recipeRevisions).toMatchObject([{ change: text }]);
    },
  );

  it.each(["full recipe.", "Full recipe!", '"full recipe"', "\u201cfull recipe\u201d", "full recipe ?"])(
    "resends for %j as well, ignoring quotes and closing punctuation",
    async (text) => {
      const bot = await changed();

      await change(bot, bot.answerId, text);

      // Still only the one change that `changed()` made: no model call for the resend.
      expect(bot.estimator.recipeRevisions).toHaveLength(1);
      expect(bot.telegram.lastText.startsWith("Updated: Stew\nMakes 1 portion.")).toBe(true);
    },
  );

  // Accepted: a /save without a reply always takes the newest version, even right after an
  // older one was shown again. Replying to the version you want saves that one.
  it("saves the newest version with a /save without a reply, even after resending an older one", async () => {
    const bot = await changed();
    await change(bot, bot.recipeId, "full recipe");
    const resent = bot.telegram.sent.at(-1)!.messageId;

    await bot.send({ text: "/save newest" });
    await bot.send({ text: "/save older", reply_to_message: bot.replyTo(resent) });

    expect(await savedMeals()).toMatchObject([
      { name: "newest", calories: 960 },
      { name: "older", calories: 1000 },
    ]);
  });
});

describe("a change answer that is not a recipe", () => {
  it.each([
    ["short", false],
    ["full", true],
  ])("says it could not be applied and stores nothing for a %s answer", async (_label, full) => {
    const bot = await cook();
    const before = await storedRecipes();
    bot.estimator.willRevise(short({ ...onAim, is_recipe: false }, { full }));

    const changeId = await change(bot, bot.recipeId, "thanks");

    expect(bot.telegram.sent.at(-1)).toMatchObject({ text: CHANGE_NOT_APPLIED, replyTo: changeId });
    expect(await storedRecipes()).toEqual(before);
  });
});
