import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { insertAside, insertRecipe, saveMeal } from "../src/db";
import { createEstimator, type MealEstimate } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import { createBot, estimateOf, meals, NOON, OWNER, rows, savedMeals, withRemember } from "./helpers";
import { stubFetch } from "./network";

const photo = [{ file_id: "p1", width: 800, height: 600 }];

const curry: MealEstimate = {
  is_meal: true,
  description: "Chicken curry",
  items: [
    { name: "Chicken", grams: 150, calories: 250, protein_g: 46, carbs_g: 0.04, fat_g: 5.41 },
    { name: "Rice", grams: 200, calories: 260, protein_g: 5, carbs_g: 57.33, fat_g: 0.61 },
  ],
  confidence: "high",
  note: "",
  source: "",
};
const CURRY_FIGURES = "510 kcal, 51 g protein, 57.4 g carbs, 6 g fat";
const CURRY_LINE = `Chicken curry: ${CURRY_FIGURES}`;

const firstLine = (bot: ReturnType<typeof createBot>) => bot.telegram.lastText.split("\n")[0];

async function withCurry() {
  const bot = createBot();
  bot.estimator.willReturn(curry);
  await bot.send({ photo });
  return bot;
}

describe("carbs and fat of a meal", () => {
  it("are summed from the items, stored, and shown for the meal, its items and the day", async () => {
    const bot = await withCurry();

    expect(await meals()).toMatchObject([{ carbs_g: 57.4, fat_g: 6 }]);
    expect(bot.telegram.lastText).toBe(
      [
        CURRY_LINE,
        "• Chicken, 150 g: 250 kcal, 46 g P, 0 g C, 5.4 g F",
        "• Rice, 200 g: 260 kcal, 5 g P, 57.3 g C, 0.6 g F",
        "Confidence: high.",
        "",
        "Today: 510 kcal · 51 g protein · 57.4 g carbs · 6 g fat",
        "Reply to correct it.",
      ].join("\n"),
    );
  });

  it.each([
    ["/today", "1. Chicken curry: 510 kcal, 51 g P, 57.4 g C, 6 g F"],
    ["/today", "Today: 510 kcal · 51 g protein · 57.4 g carbs · 6 g fat"],
    ["/week", "Mon 21 Dec: 510 kcal, 51 g P, 57.4 g C, 6 g F"],
    ["/undo", `Removed: Chicken curry (${CURRY_FIGURES}).`],
    ["/save curry", `Saved "curry" as number 2: Chicken curry, ${CURRY_FIGURES}. Send`],
    ["/meals", `1. lunch: ${CURRY_FIGURES}`],
    ["/daily", `Every day: lunch (${CURRY_FIGURES})`],
  ])("are shown by %s", async (text, line) => {
    const bot = await withCurry();
    await bot.send({ text: "/save lunch" });
    if (text === "/daily") await bot.send({ text: "/daily lunch" });

    await bot.send({ text });

    expect(bot.telegram.lastText).toContain(line);
  });

  it("carry a + in the day's totals when another meal has none, and are left out when none has", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Old soup", 200, 10), curry);
    await bot.send({ photo });
    expect(bot.telegram.lastText).toContain("Today: 200 kcal · 10 g protein\n");

    await bot.send({ photo });

    expect(bot.telegram.lastText).toContain(
      "Today: 710 kcal · 61 g protein · 57.4+ g carbs · 6+ g fat",
    );
  });

  it.each([
    ["nothing", [], "Today with it: 510 kcal · 51 g protein · 57.4 g carbs · 6 g fat"],
    ["a meal without them", [estimateOf("Old soup", 200, 10)], "Today with it: 710 kcal · 61 g protein · 57.4+ g carbs · 6+ g fat"],
    ["one with them", [estimateOf("Bread", 100, 3, 20, 1)], "Today with it: 610 kcal · 54 g protein · 77.4 g carbs · 7 g fat"],
  ])("are added up by /check after %s", async (_label, before, line) => {
    const bot = createBot();
    bot.estimator.willReturn(...before, curry);
    for (const _ of before) await bot.send({ photo });

    await bot.send({ text: "/check curry" });

    expect(bot.telegram.lastText).toContain(line);
  });

  it("are replaced by a correction", async () => {
    const bot = await withCurry();
    bot.estimator.willReturn(estimateOf("Curry", 700, 55, 80, 12));

    await bot.send({ text: "more rice", reply_to_message: bot.replyTo(1000) });

    expect(bot.telegram.lastText).toContain("Curry: 700 kcal, 55 g protein, 80 g carbs, 12 g fat");
    expect(await meals()).toMatchObject([{ carbs_g: 80, fat_g: 12 }]);
  });

  it("are shown by /check and logged as shown", async () => {
    const bot = createBot();
    bot.estimator.willReturn(curry);

    await bot.send({ text: "/check curry" });
    expect(firstLine(bot)).toBe(CURRY_LINE);
    await bot.send({ text: "log it" });

    expect(firstLine(bot)).toBe(CURRY_LINE);
    expect(await meals()).toMatchObject([{ carbs_g: 57.4, fat_g: 6 }]);
  });

  it("are kept by a saved meal", async () => {
    const bot = await withCurry();
    await bot.send({ text: "/save curry" });
    expect(await savedMeals()).toMatchObject([{ carbs_g: 57.4, fat_g: 6 }]);

    await bot.send({ text: "1" });

    expect(firstLine(bot)).toBe(CURRY_LINE);
    expect((await meals())[1]).toMatchObject({ carbs_g: 57.4, fat_g: 6 });
  });

  it("are updated when a saved meal is replaced", async () => {
    const bot = await withCurry();
    await bot.send({ text: "/save curry" });
    bot.estimator.willReturn(estimateOf("Curry", 700, 55, 80, 12));
    await bot.send({ photo });

    await bot.send({ text: "/save curry" });

    expect(await savedMeals()).toMatchObject([{ carbs_g: 80, fat_g: 12 }]);
  });

  it("are zero, not unknown, when every item has none", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Black coffee", 2, 0, 0, 0));

    await bot.send({ photo });

    expect(firstLine(bot)).toBe("Black coffee: 2 kcal, 0 g protein, 0 g carbs, 0 g fat");
    expect(await meals()).toMatchObject([{ carbs_g: 0, fat_g: 0 }]);
  });
});

describe("carbs and fat of a suggested option", () => {
  it.each([
    [false, false, "Confidence: high. From Diner."],
    [false, true, "Confidence: high. From Diner. Carbs and fat are estimates."],
    [true, true, "Confidence: low. From Diner. Estimated figures."],
  ])("with estimated %s and carbs_fat_estimated %s say so once logged", async (estimated, carbs_fat_estimated, line) => {
    const bot = createBot();
    bot.estimator.willSuggest({
      found: true,
      restaurant: "Diner",
      options: [
        {
          name: "Salad",
          calories: 450,
          protein_g: 38,
          carbs_g: 20,
          fat_g: 24,
          carbs_fat_estimated,
          estimated,
          reason: "",
        },
      ],
      note: "",
    });
    await bot.send({ text: "/suggest diner" });

    await bot.send({ text: "1" });

    expect(firstLine(bot)).toBe("Salad: 450 kcal, 38 g protein, 20 g carbs, 24 g fat");
    expect(bot.telegram.lastText).toContain(`\n${line}\n`);
  });
});

describe("carbs and fat of a recipe", () => {
  const stew: Recipe = {
    is_recipe: true,
    title: "Stew",
    portions: 2,
    ingredients: [
      { name: "Beef", grams: 300, measure: "", calories: 600, protein_g: 60, carbs_g: 0, fat_g: 40.5 },
      { name: "Potato", grams: 400, measure: "", calories: 300, protein_g: 8, carbs_g: 65, fat_g: 0.4 },
    ],
    steps: ["Simmer."],
    note: "",
    user_set_portions: false,
  };

  it("are shown and stored for one portion, and come with it when it is logged", async () => {
    const bot = createBot();
    bot.estimator.willCook(stew);

    await bot.send({ text: "/recipe stew" });
    expect(bot.telegram.lastText).toContain("Each: 450 kcal, 34 g protein, 33 g carbs, 21 g fat\n");
    expect(await rows("SELECT carbs_g, fat_g FROM recipes")).toEqual([{ carbs_g: 32.5, fat_g: 20.5 }]);

    await bot.send({ text: "/save stew" });
    await bot.send({ text: "1" });
    expect(firstLine(bot)).toBe("Stew: 450 kcal, 34 g protein, 32.5 g carbs, 20.5 g fat");
  });
});

describe("what was stored before carbs and fat were tracked", () => {
  const OLD = {
    description: "Oats",
    calories: 300,
    protein_g: 10,
    carbs_g: null,
    fat_g: null,
    confidence: "medium" as const,
    note: "",
    items_json: JSON.stringify([{ name: "Oats", grams: 80, calories: 300, protein_g: 10 }]),
  };

  it("logs an old saved meal without them", async () => {
    await saveMeal(env.DB, OWNER, "oats", OLD, 0);
    const bot = createBot();

    await bot.send({ text: "oats" });

    expect(firstLine(bot)).toBe("Oats: 300 kcal, 10 g protein");
    expect(await meals()).toMatchObject([{ carbs_g: null, fat_g: null }]);
  });

  it("counts them as unknown when only some items have them", async () => {
    const bot = createBot();
    const [oats] = estimateOf("Oats", 300, 10).items;
    bot.estimator.willReturn({ ...curry, items: [...curry.items, oats!] });

    await bot.send({ photo });

    expect(firstLine(bot)).toBe("Chicken curry: 810 kcal, 61 g protein");
    expect(await meals()).toMatchObject([{ carbs_g: null, fat_g: null }]);
  });

  it("still logs an old /check", async () => {
    await insertAside(env.DB, {
      chat_id: OWNER,
      request_message_id: 500,
      reply_message_id: 501,
      created_at: NOON,
      kind: "check",
      payload_json: JSON.stringify({
        estimate: estimateOf("Oats", 300, 10),
        source: "text",
        user_text: "oats",
      }),
    });
    const bot = createBot();

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(501) });

    expect(firstLine(bot)).toBe("Oats: 300 kcal, 10 g protein");
    expect(await meals()).toHaveLength(1);
  });

  it("still logs an old /suggest option", async () => {
    await insertAside(env.DB, {
      chat_id: OWNER,
      request_message_id: 500,
      reply_message_id: 501,
      created_at: NOON,
      kind: "suggest",
      payload_json: JSON.stringify({
        restaurant: "Diner",
        options: [{ name: "Salad", calories: 450, protein_g: 38, estimated: false }],
      }),
    });
    const bot = createBot();

    await bot.send({ text: "1", reply_to_message: bot.replyTo(501) });

    expect(firstLine(bot)).toBe("Salad: 450 kcal, 38 g protein");
  });

  it("can still change an old recipe, which then has them", async () => {
    const old = {
      is_recipe: true,
      title: "Rice",
      portions: 1,
      ingredients: [{ name: "Rice", grams: 100, measure: "", calories: 360, protein_g: 7 }],
      steps: ["Boil."],
      note: "",
      user_set_portions: false,
    };
    await insertRecipe(env.DB, {
      chat_id: OWNER,
      request_message_id: 500,
      reply_message_id: 501,
      created_at: NOON,
      title: "Rice",
      portions: 1,
      calories: 360,
      protein_g: 7,
      carbs_g: null,
      fat_g: null,
      items_json: "[]",
      request: "rice",
      recipe_json: JSON.stringify(old),
    });
    const bot = createBot();
    const [rice] = old.ingredients;
    bot.estimator.willRevise({ ...old, ingredients: [{ ...rice!, carbs_g: 79, fat_g: 1 }] });

    await bot.send({ text: "no salt", reply_to_message: bot.replyTo(501) });

    expect(bot.estimator.recipeRevisions).toMatchObject([{ recipe: old }]);
    expect((await rows("SELECT carbs_g, fat_g FROM recipes ORDER BY id")).at(-1)).toEqual({
      carbs_g: 79,
      fat_g: 1,
    });
  });
});

describe("the answer asked of Claude", () => {
  const estimator = () =>
    createEstimator({
      apiKey: "test",
      model: "test-model",
      effort: "high",
      webSearch: false,
      timeZone: "Europe/Stockholm",
    });
  const answerWith = (answer: object) =>
    stubFetch((url) =>
      url.startsWith("https://api.anthropic.com/v1/messages")
        ? Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "test-model",
            content: [{ type: "text", text: JSON.stringify(withRemember(answer)) }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : undefined,
    );

  it("requires carbs and fat on every item of a meal", async () => {
    const calls = answerWith(curry);

    expect(await estimator().estimate({ text: "curry" })).toEqual(curry);

    const { output_config } = calls[0]?.body as {
      output_config: { format: { schema: { properties: { items: { items: { required: string[] } } } } } };
    };
    expect(output_config.format.schema.properties.items.items.required).toEqual(
      expect.arrayContaining(["carbs_g", "fat_g"]),
    );
  });

  it("is refused when an item lacks them", async () => {
    answerWith(estimateOf("Curry", 500, 40));

    await expect(estimator().estimate({ text: "curry" })).rejects.toMatchObject({
      reason: "unparseable",
    });
  });
});
