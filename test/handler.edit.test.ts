import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addMember, saveMeal } from "../src/db";
import { EstimateError, type MealEstimate } from "../src/estimate";
import { handleUpdate, logFromShortcut } from "../src/handler";
import { createBot, estimateOf, meals, NOON, notAMeal, OWNER, savedMeals } from "./helpers";

type Bot = ReturnType<typeof createBot>;
const HOUR = 60 * 60;
const FRIEND = 777;
const UNKNOWN =
  "I don't know that saved meal. Start with its name or number, for example /edit breakfast no butter. /meals lists them.";
const USAGE =
  "Usage: /edit breakfast no butter changes a saved meal, by its name or its number in /meals. /edit breakfast shows what is in it.";
const OFFER = 'Change your saved "breakfast" to this too? Send "yes".';

const toast = estimateOf("Toast with butter", 300, 8, 30, 15);
const dryToast = estimateOf("Dry toast", 200, 8, 30, 4);
const plainToast = estimateOf("Plain toast", 180, 7, 30, 2);
const bigToast = estimateOf("Two slices of toast", 600, 16, 60, 30);

const save = (name: string, estimate: MealEstimate = toast, chatId = OWNER) => {
  const [item] = estimate.items;
  return saveMeal(
    env.DB,
    chatId,
    name,
    {
      description: estimate.description,
      calories: item!.calories,
      protein_g: item!.protein_g,
      carbs_g: item!.carbs_g ?? null,
      fat_g: item!.fat_g ?? null,
      confidence: estimate.confidence,
      note: estimate.note,
      items_json: JSON.stringify(estimate.items),
    },
    NOON,
  );
};

const saved = async (name = "breakfast") =>
  (await savedMeals()).find((meal) => meal.name === name && meal.chat_id === OWNER)!;
const calories = async () => (await meals()).map((meal) => meal.calories);
const lastId = (bot: Bot) => bot.telegram.sent.at(-1)!.messageId;
const modelCalls = ({ estimator }: Bot) =>
  estimator.estimates.length + estimator.revisions.length + estimator.interpretations.length;

async function edit(bot: Bot, text: string, result: MealEstimate, seconds: number) {
  bot.estimator.willReturn(result);
  await bot.send({ text, date: NOON + seconds });
}

async function withBreakfast() {
  await save("breakfast");
  return createBot();
}

describe("/edit", () => {
  it.each(["breakfast", "1"])("changes the saved meal named as %s in place", async (ref) => {
    const bot = await withBreakfast();
    await bot.send({ text: "/daily breakfast" });
    await bot.send({ text: "breakfast", date: NOON + 10 });
    const before = await saved();

    await edit(bot, `/edit ${ref} no butter`, dryToast, 20);

    expect(bot.estimator.revisions).toMatchObject([
      { previous: { description: "Toast with butter", items: toast.items }, correction: "no butter" },
    ]);
    expect(await saved()).toMatchObject({
      name: "breakfast",
      number: before.number,
      daily: 1,
      description: "Dry toast",
      calories: 200,
      fat_g: 4,
    });
    expect(await meals()).toMatchObject([{ description: "Toast with butter", calories: 300 }]);
    expect(bot.telegram.lastText).toContain('Changed your saved "breakfast" (number 1). Nothing was logged.');
    expect(bot.telegram.lastText).toContain("Before: 300 kcal, 8 g protein");
    expect(bot.telegram.lastText).toContain("Dry toast: 200 kcal, 8 g protein");
  });

  it("is what the name logs afterwards", async () => {
    const bot = await withBreakfast();
    await edit(bot, "/edit breakfast no butter", dryToast, 10);

    await bot.send({ text: "breakfast", date: NOON + 20 });

    expect(await meals()).toMatchObject([{ description: "Dry toast", calories: 200 }]);
  });

  it.each([
    ["the longest name", "/edit oats with banana More Milk", "oats with banana", "More Milk"],
    ["the shorter name", "/edit oats More Milk", "oats", "More Milk"],
    ["capitals, spaces and a colon", "/edit  Oats   WITH  Banana:  More Milk", "oats with banana", "More Milk"],
  ])("picks %s and keeps the case of the change", async (_label, text, name, change) => {
    await save("oats", estimateOf("Oats", 300, 10));
    await save("oats with banana", estimateOf("Banana oats", 400, 11));
    const bot = createBot();

    await edit(bot, text, dryToast, 10);

    expect(bot.estimator.revisions[0]?.correction).toBe(change);
    expect((await savedMeals()).filter((m) => m.description === "Dry toast")).toMatchObject([{ name }]);
  });

  it.each([
    ["a name alone", "/edit breakfast", /^Your saved "breakfast" \(number 1\):\nToast with butter: 300 kcal/],
    ["nothing", "/edit", USAGE],
    ["an unknown name", "/edit lunch no butter", UNKNOWN],
    ["an unknown number", "/edit 7 no butter", UNKNOWN],
  ])("calls no model for %s", async (_label, text, answer) => {
    const bot = await withBreakfast();

    await bot.send({ text });

    expect(bot.telegram.lastText).toMatch(answer);
    expect(modelCalls(bot)).toBe(0);
    expect(await meals()).toEqual([]);
  });

  it.each([
    ["is not a meal", notAMeal, "I didn't understand that."],
    ["has no items", { ...toast, items: [] }, "I didn't understand that."],
    ["fails", new EstimateError("unusable_output", "bad"), "Couldn't make that change."],
  ])("leaves the saved meal as it was when the answer %s", async (_label, result, answer) => {
    const bot = await withBreakfast();
    const before = await saved();
    bot.estimator.willReturn(result);

    await bot.send({ text: "/edit breakfast hmm" });

    expect(bot.telegram.lastText).toContain(answer);
    expect(bot.telegram.lastText).toMatch(/unchanged|as it was/);
    expect(await saved()).toEqual(before);
  });

  it("says so and adds nothing to undo when the result is the same", async () => {
    const bot = await withBreakfast();

    await edit(bot, "/edit breakfast same", toast, 10);
    expect(bot.telegram.lastText).toBe('Your saved "breakfast" is already like that. Nothing was changed.');

    await bot.send({ text: "/undo", date: NOON + 20 });
    expect(bot.telegram.lastText).toBe("Nothing to undo.");
  });

  it("does not touch another chat's saved meal", async () => {
    await addMember(env.DB, FRIEND, "Anna", 0);
    await save("breakfast", toast, FRIEND);
    const bot = createBot();

    await bot.send({ text: "/edit breakfast no butter" });
    expect(bot.telegram.lastText).toBe(UNKNOWN);
    await save("breakfast");
    await edit(bot, "/edit breakfast no butter", dryToast, 10);

    expect((await savedMeals()).find((m) => m.chat_id === FRIEND)).toMatchObject({
      calories: 300,
      versions_json: null,
    });
  });
});

describe("/edit beside other things", () => {
  it.each(["breakfast", "1"])("keeps a daily meal logged as %s counted as eaten for /suggest", async (text) => {
    const bot = await withBreakfast();
    await bot.send({ text: "/goal 2000 150" });
    await bot.send({ text: "/daily breakfast" });
    await bot.send({ text, date: NOON + 10 });
    await edit(bot, "/edit breakfast no butter", dryToast, 20);
    bot.estimator.willSuggest(new Error("not needed"));

    await bot.send({ text: "/suggest x", date: NOON + 6 * HOUR });

    expect(bot.estimator.suggestions[0]?.budget).toEqual({ calories: 1700, protein_g: 142 });
  });

  /** Run `other` while the model works on an /edit sent at NOON + 10. */
  async function during(bot: Bot, other: () => Promise<unknown>) {
    const revise = bot.estimator.revise.bind(bot.estimator);
    bot.estimator.revise = async (previous, correction) => {
      bot.estimator.revise = revise;
      await other();
      bot.estimator.willReturn(dryToast);
      return revise(previous, correction);
    };
    await bot.send({ text: "/edit breakfast no butter", date: NOON + 10 });
  }

  it("does not overwrite a change made in the meantime", async () => {
    const bot = await withBreakfast();

    await during(bot, () => edit(bot, "/edit breakfast plain", plainToast, 13));

    expect(bot.telegram.lastText).toContain("was changed in the meantime");
    expect(await saved()).toMatchObject({ description: "Plain toast" });
  });

  it("is undone first when a correction overtook it", async () => {
    const bot = await withBreakfast();
    await bot.send({ text: "breakfast" });
    const meal = lastId(bot);
    await during(bot, async () => {
      bot.estimator.willReturn(bigToast);
      await bot.send({ text: "two", reply_to_message: bot.replyTo(meal), date: NOON + 13 });
    });

    await bot.send({ text: "/undo", date: NOON + 20 });

    expect(await saved()).toMatchObject({ calories: 300 });
    expect(await calories()).toEqual([600]);
  });
});

describe("/undo after /edit", () => {
  const undo = (bot: Bot, seconds: number) => bot.send({ text: "/undo", date: NOON + seconds });

  it("undoes edits one by one and says what comes next", async () => {
    const bot = await withBreakfast();
    await edit(bot, "/edit breakfast no butter", dryToast, 10);
    await edit(bot, "/edit breakfast plain", plainToast, 20);

    await undo(bot, 30);
    expect(await saved()).toMatchObject({ description: "Dry toast", calories: 200 });
    expect(bot.telegram.lastText).toContain('Change undone. Your saved "breakfast" is back to: Dry toast');
    expect(bot.telegram.lastText).toContain('/undo again undoes the change to your saved "breakfast".');

    await undo(bot, 40);
    expect(await saved()).toMatchObject({ description: "Toast with butter", calories: 300, fat_g: 15 });
    expect(bot.telegram.lastText).not.toContain("/undo again");

    await undo(bot, 50);
    expect(bot.telegram.lastText).toBe("Nothing to undo.");
  });

  it("removes a meal logged after the edit first", async () => {
    const bot = await withBreakfast();
    await edit(bot, "/edit breakfast no butter", dryToast, 10);
    await bot.send({ text: "breakfast", date: NOON + 20 });

    await undo(bot, 30);
    expect(await meals()).toEqual([]);
    expect(await saved()).toMatchObject({ calories: 200 });

    await undo(bot, 40);
    expect(await saved()).toMatchObject({ calories: 300 });
  });

  it("undoes the edit before a meal logged ahead of it", async () => {
    const bot = await withBreakfast();
    await bot.send({ text: "breakfast", date: NOON + 10 });
    await edit(bot, "/edit breakfast no butter", dryToast, 20);

    await undo(bot, 30);

    expect(await saved()).toMatchObject({ calories: 300 });
    expect(await calories()).toEqual([300]);
    expect(bot.telegram.lastText).toContain("/undo again removes Toast with butter.");
  });

  it("forgets the edits once the name is saved again", async () => {
    const bot = createBot();
    await save("breakfast");
    bot.estimator.willReturn(plainToast);
    await bot.send({ text: "plain toast" });
    await edit(bot, "/edit breakfast no butter", dryToast, 10);
    await bot.send({ text: "/save breakfast", date: NOON + 20 });

    await undo(bot, 30);

    expect(await meals()).toEqual([]);
    expect(await saved()).toMatchObject({ description: "Plain toast" });
  });
});

/** Breakfast logged by sending `text` at noon. */
async function logged(text = "breakfast") {
  const bot = await withBreakfast();
  await bot.send({ text });
  return { bot, mealMessage: lastId(bot) };
}

/** Correct by reply, a minute after noon. */
async function correct(bot: Bot, messageId: number, result: MealEstimate = dryToast) {
  bot.estimator.willReturn(result);
  await bot.send({ text: "no butter", reply_to_message: bot.replyTo(messageId), date: NOON + 60 });
}

async function offered() {
  const { bot, mealMessage } = await logged();
  await correct(bot, mealMessage);
  return { bot, answerId: lastId(bot) };
}

describe("the offer to change the saved meal after a correction", () => {
  it.each(["breakfast", "1", "yesterday: breakfast"])(
    "ends the reply to a correction of a meal logged with %s",
    async (text) => {
      const { bot, mealMessage } = await logged(text);

      await correct(bot, mealMessage);

      expect(bot.telegram.lastText.split("\n").at(-1)).toBe(OFFER);
    },
  );

  it("is made after a correction sent as a plain message", async () => {
    const { bot } = await logged();
    bot.estimator.willInterpret({ target: "previous_meal", estimate: dryToast });

    await bot.send({ text: "no butter", date: NOON + 60 });

    expect(bot.telegram.lastText).toContain(OFFER);
  });

  it("is made for a meal logged by the shortcut", async () => {
    await save("breakfast");
    const bot = createBot(() => NOON * 1000);
    await logFromShortcut("breakfast", bot.deps);

    await correct(bot, lastId(bot));
    expect(bot.telegram.lastText).toContain(OFFER);
    await bot.send({ text: "yes", date: NOON + 120 });

    expect(await saved()).toMatchObject({ description: "Dry toast" });
  });

  it("is not made for a meal that was not logged from a saved one", async () => {
    const bot = await withBreakfast();
    bot.estimator.willReturn(toast);
    await bot.send({ text: "toast with butter" });

    await correct(bot, lastId(bot));

    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("is not made when only the day changes", async () => {
    const { bot, mealMessage } = await logged();

    await correct(bot, mealMessage, { ...toast, days_ago: 1 } as MealEstimate);

    expect((await meals())[0]?.local_date).toBe("2026-12-20");
    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("is not made when only the day changes of a meal whose saved meal was edited since", async () => {
    const { bot, mealMessage } = await logged();
    await edit(bot, "/edit breakfast no butter", dryToast, 30);

    await correct(bot, mealMessage, { ...toast, days_ago: 1 } as MealEstimate);

    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("is not made once the saved meal is forgotten", async () => {
    const { bot, mealMessage } = await logged();
    await bot.send({ text: "/forget breakfast", date: NOON + 30 });

    await correct(bot, mealMessage);

    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("is not made once another meal is saved under the name", async () => {
    const { bot, mealMessage } = await logged();
    bot.estimator.willInterpret({ target: "new_meal", estimate: bigToast });
    await bot.send({ text: "two slices", date: NOON + 20 });
    await bot.send({ text: "/save breakfast", date: NOON + 30 });

    await correct(bot, mealMessage);

    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("is not made when only the day changes of a recipe portion or a meal without carbs and fat", async () => {
    const portion = (name: string) => ({ name, grams: 50, calories: 51, protein_g: 2.6, carbs_g: 1, fat_g: 1 });
    const recipe = { ...toast, description: "Curry", items: [portion("a"), portion("b"), portion("c")] };
    await save("curry", { ...recipe, items: [{ ...portion("a"), calories: 152, protein_g: 7.7, carbs_g: 3, fat_g: 3 }] });
    await env.DB.prepare("UPDATE saved_meals SET items_json = ?").bind(JSON.stringify(recipe.items)).run();
    await save("shake", estimateOf("Shake", 200, 30));
    const bot = createBot();

    await bot.send({ text: "curry" });
    await correct(bot, lastId(bot), { ...recipe, days_ago: 1 } as MealEstimate);
    expect(bot.telegram.lastText).not.toContain("Change your saved");

    await bot.send({ text: "shake", date: NOON + 70 });
    await correct(bot, lastId(bot), { ...estimateOf("Shake", 200, 30, 5, 2), days_ago: 1 } as MealEstimate);
    expect(bot.telegram.lastText).not.toContain("Change your saved");
  });

  it("ends when an edited message corrects another meal", async () => {
    const bot = await withBreakfast();
    bot.estimator.willReturn(plainToast);
    await bot.send({ text: "plain toast", date: NOON - 60 });
    const first = 1;
    await bot.send({ text: "breakfast" });
    await correct(bot, lastId(bot));
    bot.estimator.willReturn(bigToast);
    await handleUpdate(
      {
        update_id: 500,
        edited_message: {
          message_id: first,
          from: { id: OWNER },
          chat: { id: OWNER, type: "private" },
          date: NOON - 60,
          edit_date: NOON + 90,
          text: "two slices of toast",
        },
      },
      bot.deps,
    );
    expect(bot.telegram.lastText).toContain("Two slices of toast");

    await yesGoesToModel(bot, NOON + 120);
  });

  it("leaves a saved meal called y loggable", async () => {
    const { bot } = await offered();
    await save("y", plainToast);

    await bot.send({ text: "y", date: NOON + 120 });

    expect(await calories()).toEqual([200, 180]);
    expect(await saved()).toMatchObject({ calories: 300 });
  });

  it("changes the saved meal on yes, without a model call or a new meal", async () => {
    const { bot } = await offered();
    const calls = modelCalls(bot);

    await bot.send({ text: "Yes.", date: NOON + 60 + HOUR });

    expect(await saved()).toMatchObject({ description: "Dry toast", calories: 200, fat_g: 4 });
    expect(bot.telegram.lastText).toContain('Changed your saved "breakfast"');
    expect(modelCalls(bot)).toBe(calls);
    expect(await calories()).toEqual([200]);
  });

  it("leaves the saved meal on no", async () => {
    const { bot } = await offered();
    const calls = modelCalls(bot);

    await bot.send({ text: "no", date: NOON + 120 });

    expect(bot.telegram.lastText).toBe('Your saved "breakfast" stays as it was.');
    expect(await saved()).toMatchObject({ calories: 300 });
    expect(modelCalls(bot)).toBe(calls);
    expect(await calories()).toEqual([200]);
  });

  /** Send a plain yes that is expected to reach the model, which finds no meal in it. */
  async function yesGoesToModel(bot: Bot, date: number) {
    const calls = modelCalls(bot);
    bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });
    bot.estimator.willReturn(notAMeal);
    await bot.send({ text: "yes", date });
    expect(modelCalls(bot)).toBe(calls + 1);
    expect(await saved()).toMatchObject({ calories: 300 });
  }

  it("is over after any other message", async () => {
    const { bot } = await offered();
    await bot.send({ text: "/today", date: NOON + 120 });

    await yesGoesToModel(bot, NOON + 180);
  });

  it("does not take a plain yes more than an hour after the correction", async () => {
    const { bot } = await offered();

    await yesGoesToModel(bot, NOON + 61 + HOUR);
  });

  it("is not there for a yes without a correction", async () => {
    const { bot } = await logged();

    await yesGoesToModel(bot, NOON + 60);
  });

  it("is taken from a reply to the corrected meal at any time", async () => {
    const { bot, answerId } = await offered();
    await bot.send({ text: "/today", date: NOON + 120 });

    await bot.send({ text: "yes", reply_to_message: bot.replyTo(answerId), date: NOON + 48 * HOUR });

    expect(await saved()).toMatchObject({ description: "Dry toast" });
  });

  it("changes nothing on a second yes", async () => {
    const { bot, answerId } = await offered();
    await bot.send({ text: "yes", date: NOON + 120 });
    const after = await saved();

    await bot.send({ text: "yes", reply_to_message: bot.replyTo(answerId), date: NOON + 180 });

    expect(bot.telegram.lastText).toContain("already like that");
    expect(await saved()).toEqual(after);
  });

  it("is undone before the correction it came from", async () => {
    const { bot } = await offered();
    await bot.send({ text: "yes", date: NOON + 120 });

    await bot.send({ text: "/undo", date: NOON + 180 });
    expect(await saved()).toMatchObject({ description: "Toast with butter" });
    expect(await calories()).toEqual([200]);

    await bot.send({ text: "/undo", date: NOON + 240 });
    expect(await calories()).toEqual([300]);
  });

  it("changes the saved meal to the latest correction", async () => {
    const { bot, answerId } = await offered();
    await correct(bot, answerId, bigToast);

    await bot.send({ text: "yes", date: NOON + 120 });

    expect(await saved()).toMatchObject({ description: "Two slices of toast", calories: 600 });
  });
});
