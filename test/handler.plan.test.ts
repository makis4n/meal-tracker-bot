import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { saveMeal, setSavedMealDaily } from "../src/db";
import type { Recipe } from "../src/recipe";
import {
  createBot,
  estimateOf,
  meals,
  NOTHING_STORED,
  rowCounts,
  rows,
  savedMeals,
  STRANGER,
} from "./helpers";

const PLAN_USAGE =
  "Usage: /plan 3 sets your main meals a day (1 to 8). /plan shows your plan.";
const DAILY_USAGE =
  "Usage: /daily oats, or its number, marks or unmarks a saved meal you eat every day.";
const DAILY_HINT =
  "/daily oats, or its number, marks or unmarks a saved meal you eat every day. You still log it when you have it.";
const PLAN_HINT =
  "/plan 4 changes the number. /daily oats marks a saved meal you eat every day.";
const NOTHING_DAILY = "No daily meals.";
const COVERED = "Your daily meals already cover your calorie target, so there is no aim per meal.";
const NO_TARGETS = "No targets set, so there is no aim per meal. /goal 1950 150 sets them.";
const DEFAULT_AIM = "Each main meal aims for 733 kcal and 50 g protein.";
const MARKED = '"shake" is now a daily meal. You still log it when you have it.';
const UNMARKED = '"shake" is no longer a daily meal.';

/** The whole /plan reply. */
const planText = (first: string, daily: string, aim: string) =>
  [first, daily, aim, "", PLAN_HINT].join("\n");

const mainMeals = () => rows("SELECT main_meals FROM chat_settings");
const dailyFlags = () => rows("SELECT name, daily FROM saved_meals ORDER BY number");

/** Log a meal as a photo, which is always a new meal, and save it under `name`. */
async function save(
  bot: ReturnType<typeof createBot>,
  name: string,
  calories: number,
  protein: number,
) {
  bot.estimator.willReturn(estimateOf(name, calories, protein));
  await bot.send({ photo: [{ file_id: name, width: 800, height: 600 }] });
  await bot.send({ text: `/save ${name}` });
}

/** Targets 2200/150, with "shake" (130 kcal, 25 g) as saved meal 1, not yet daily. */
async function withShake() {
  const bot = createBot();
  await bot.send({ text: "/goal 2200 150" });
  await save(bot, "shake", 130, 25);
  return bot;
}

describe("/plan", () => {
  it("shows three main meals, nothing daily and a third of each target by default", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/goal 2200 150" });

    await send({ text: "/plan" });

    expect(telegram.lastText).toBe(planText("3 main meals a day.", NOTHING_DAILY, DEFAULT_AIM));
  });

  it("stores nothing when only showing the plan", async () => {
    const { send } = createBot();

    await send({ text: "/plan" });

    expect(await mainMeals()).toEqual([]);
  });

  it("stores the number of main meals and replies with the new plan, then shows it again", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/goal 2200 150" });
    const expected = planText(
      "4 main meals a day.",
      NOTHING_DAILY,
      "Each main meal aims for 550 kcal and 38 g protein.",
    );

    await send({ text: "/plan 4" });
    expect(telegram.lastText).toBe(expected);
    await send({ text: "/plan" });

    expect(telegram.lastText).toBe(expected);
    expect(await mainMeals()).toEqual([{ main_meals: 4 }]);
  });

  it("says 1 main meal in the singular", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/goal 2200 150" });

    await send({ text: "/plan 1" });

    expect(telegram.lastText).toBe(
      planText(
        "1 main meal a day.",
        NOTHING_DAILY,
        "Each main meal aims for 2,200 kcal and 150 g protein.",
      ),
    );
  });

  it.each([1, 8])("accepts the boundary value %i", async (n) => {
    const { send } = createBot();

    await send({ text: `/plan ${n}` });

    expect(await mainMeals()).toEqual([{ main_meals: n }]);
  });

  it.each(["0", "9", "3.5", "three", "3 4", "-1"])(
    "rejects '/plan %s' with the usage line and keeps the stored number",
    async (args) => {
      const { send, telegram } = createBot();
      await send({ text: "/plan 5" });

      await send({ text: `/plan ${args}` });

      expect(telegram.lastText).toBe(PLAN_USAGE);
      expect(await mainMeals()).toEqual([{ main_meals: 5 }]);
    },
  );

  it("says how to set targets when there are none", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/plan" });

    expect(telegram.lastText).toBe(planText("3 main meals a day.", NOTHING_DAILY, NO_TARGETS));
  });

  it("lists the daily meals in number order and subtracts them from the aim", async () => {
    const bot = await withShake();
    await save(bot, "yoghurt", 95, 10);
    // Marked in the opposite order to their numbers.
    await bot.send({ text: "/daily yoghurt" });
    await bot.send({ text: "/daily shake" });

    await bot.send({ text: "/plan" });

    expect(bot.telegram.lastText).toBe(
      planText(
        "3 main meals a day.",
        "Every day: shake (130 kcal, 25 g protein), yoghurt (95 kcal, 10 g protein)",
        "Each main meal aims for 658 kcal and 38 g protein.",
      ),
    );
  });

  it.each([
    ["equal", 500],
    ["exceed", 650],
  ])("gives no aim when the daily calories %s the target", async (_label, calories) => {
    const bot = createBot();
    await bot.send({ text: "/goal 500 100" });
    await save(bot, "gainer", calories, 40);
    await bot.send({ text: "/daily gainer" });

    await bot.send({ text: "/plan" });

    expect(bot.telegram.lastText.split("\n")[2]).toBe(COVERED);
  });

  it("keeps the summary time when the number of meals is set", async () => {
    const { send } = createBot();
    await send({ text: "/summary 2030" });

    await send({ text: "/plan 4" });

    expect(
      await rows("SELECT summary_minutes, summary_enabled, main_meals FROM chat_settings"),
    ).toEqual([{ summary_minutes: 1230, summary_enabled: 1, main_meals: 4 }]);
  });

  it("keeps the number of meals when the summary time is set", async () => {
    const { send } = createBot();
    await send({ text: "/plan 4" });

    await send({ text: "/summary 2030" });

    expect(
      await rows("SELECT summary_minutes, summary_enabled, main_meals FROM chat_settings"),
    ).toEqual([{ summary_minutes: 1230, summary_enabled: 1, main_meals: 4 }]);
  });

  it("ignores another chat's daily meals", async () => {
    const meal = {
      description: "Theirs",
      calories: 900,
      protein_g: 60,
      carbs_g: null,
      fat_g: null,
      confidence: "medium" as const,
      note: "",
      items_json: "[]",
    };
    await saveMeal(env.DB, 555, "theirs", meal, 0);
    await setSavedMealDaily(env.DB, 555, "theirs", true);
    const { send, telegram } = createBot();
    await send({ text: "/goal 2200 150" });

    await send({ text: "/plan" });

    expect(telegram.lastText).toBe(planText("3 main meals a day.", NOTHING_DAILY, DEFAULT_AIM));
  });
});

describe("/daily", () => {
  it("says nothing is marked and how to mark one", async () => {
    const { send, telegram } = await withShake();

    await send({ text: "/daily" });

    expect(telegram.lastText).toBe(`${NOTHING_DAILY}\n\n${DAILY_HINT}`);
  });

  it("lists the marked meals", async () => {
    const { send, telegram } = await withShake();
    await send({ text: "/daily shake" });

    await send({ text: "/daily" });

    expect(telegram.lastText).toBe(
      `Every day: shake (130 kcal, 25 g protein)\n\n${DAILY_HINT}`,
    );
  });

  it("marks a saved meal and replies with the new aim", async () => {
    const { send, telegram } = await withShake();

    await send({ text: "/daily shake" });

    expect(telegram.lastText).toBe(
      `${MARKED} Each main meal aims for 690 kcal and 42 g protein.`,
    );
    expect(await dailyFlags()).toEqual([{ name: "shake", daily: 1 }]);
  });

  it("unmarks a meal when sent again", async () => {
    const { send, telegram } = await withShake();
    await send({ text: "/daily shake" });

    await send({ text: "/daily shake" });

    expect(telegram.lastText).toBe(`${UNMARKED} ${DEFAULT_AIM}`);
    expect(await dailyFlags()).toEqual([{ name: "shake", daily: 0 }]);
  });

  it("marks only the meal with the given number", async () => {
    const bot = await withShake();
    await save(bot, "yoghurt", 95, 10);

    await bot.send({ text: "/daily 2" });

    expect(bot.telegram.lastText).toMatch(/^"yoghurt" is now a daily meal\./);
    expect(await dailyFlags()).toEqual([
      { name: "shake", daily: 0 },
      { name: "yoghurt", daily: 1 },
    ]);
  });

  it("matches a name whatever its case and spacing", async () => {
    const bot = createBot();
    await save(bot, "protein shake", 130, 25);

    await bot.send({ text: "/daily   Protein    SHAKE " });

    expect(await dailyFlags()).toEqual([{ name: "protein shake", daily: 1 }]);
  });

  it.each([
    ["marking", 1, MARKED],
    ["unmarking", 2, UNMARKED],
  ])("says nothing about an aim without targets when %s", async (_label, times, text) => {
    const bot = createBot();
    await save(bot, "shake", 130, 25);

    for (let i = 0; i < times; i++) await bot.send({ text: "/daily shake" });

    expect(bot.telegram.lastText).toBe(text);
  });

  it("says when the daily items now cover the calorie target", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 500 100" });
    await save(bot, "shake", 500, 40);

    await bot.send({ text: "/daily shake" });

    expect(bot.telegram.lastText).toBe(`${MARKED} ${COVERED}`);
  });

  it.each([
    ["an unknown number", "7", "No saved meal number 7. Send /meals for the list."],
    ["an unknown name", "x", 'No saved meal called "x". Send /meals for the list.'],
    ["the number 0", "0", DAILY_USAGE],
    ["a name of 41 characters", "a".repeat(41), DAILY_USAGE],
    ["a name starting with a slash", "/shake", DAILY_USAGE],
  ])("answers %s and changes nothing", async (_label, arg, answer) => {
    const { send, telegram } = await withShake();

    await send({ text: `/daily ${arg}` });

    expect(telegram.lastText).toBe(answer);
    expect(await dailyFlags()).toEqual([{ name: "shake", daily: 0 }]);
  });

  it("does not log the meal, change the day's totals or call the estimator", async () => {
    const { send, telegram, estimator } = await withShake();
    await send({ text: "/today" });
    const today = telegram.lastText;
    const logged = await meals();
    const estimatorCalls = estimator.estimates.length;

    await send({ text: "/daily shake" });
    await send({ text: "/today" });

    expect(telegram.lastText).toBe(today);
    expect(await meals()).toEqual(logged);
    expect(estimator.estimates).toHaveLength(estimatorCalls);
    expect(estimator.interpretations).toEqual([]);
    expect(estimator.revisions).toEqual([]);
    expect(estimator.recipes).toEqual([]);
  });

  it("marks daily meals with (daily) in /meals and no others", async () => {
    const bot = await withShake();
    await save(bot, "yoghurt", 95, 10);
    await bot.send({ text: "/daily shake" });

    await bot.send({ text: "/meals" });

    expect(bot.telegram.lastText.split("\n").slice(0, 2)).toEqual([
      "1. shake: 130 kcal, 25 g protein (daily)",
      "2. yoghurt: 95 kcal, 10 g protein",
    ]);
  });

  it("keeps the (daily) marker in the list after /forget", async () => {
    const bot = await withShake();
    await save(bot, "yoghurt", 95, 10);
    await bot.send({ text: "/daily yoghurt" });

    await bot.send({ text: "/forget shake" });

    expect(bot.telegram.lastText).toBe(
      'Forgot "shake". Your saved meals are now:\n1. yoghurt: 95 kcal, 10 g protein (daily)',
    );
  });

  it("stays daily with the new numbers when the meal is saved again", async () => {
    const bot = await withShake();
    await bot.send({ text: "/daily shake" });

    await save(bot, "shake", 400, 45);
    await bot.send({ text: "/plan" });

    expect(await savedMeals()).toMatchObject([{ name: "shake", calories: 400, daily: 1 }]);
    expect(bot.telegram.lastText).toBe(
      planText(
        "3 main meals a day.",
        "Every day: shake (400 kcal, 45 g protein)",
        "Each main meal aims for 600 kcal and 35 g protein.",
      ),
    );
  });

  it("drops a forgotten daily meal from the plan", async () => {
    const { send, telegram } = await withShake();
    await send({ text: "/daily shake" });

    await send({ text: "/forget shake" });
    await send({ text: "/plan" });

    expect(telegram.lastText).toBe(planText("3 main meals a day.", NOTHING_DAILY, DEFAULT_AIM));
  });
});

describe("/recipe with a plan", () => {
  const COVERED_RECIPE =
    "Your daily meals already cover your calorie target, so portions aren't sized to it.";
  const NO_TARGETS_RECIPE =
    "No targets set, so portions aren't sized to them. /goal 1950 150 sets them.";
  const rice: Recipe = {
    is_recipe: true,
    title: "Rice",
    portions: 2,
    ingredients: [{ name: "Rice", grams: 200, measure: "", calories: 720, protein_g: 14 }],
    steps: ["Cook the rice."],
    note: "",
    user_set_portions: false,
  };

  async function cook(bot: ReturnType<typeof createBot>) {
    bot.estimator.willCook(rice);
    await bot.send({ text: "/recipe rice" });
  }

  it("aims at what is left after the daily meals", async () => {
    const bot = await withShake();
    await bot.send({ text: "/daily shake" });

    await cook(bot);

    expect(bot.estimator.recipes).toEqual([
      { request: "rice", aim: { calories: 690, protein_g: 42 } },
    ]);
    expect(bot.telegram.lastText.split("\n")[1]).toBe(
      "Makes 2 portions. Each: 360 kcal, 7 g protein (aim 690 kcal, 42 g protein)",
    );
  });

  it("divides by the number of main meals set with /plan", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 2200 150" });
    await bot.send({ text: "/plan 4" });

    await cook(bot);

    expect(bot.estimator.recipes).toEqual([
      { request: "rice", aim: { calories: 550, protein_g: 38 } },
    ]);
  });

  it("passes no aim and says why when the daily items cover the target", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 500 100" });
    await save(bot, "shake", 500, 40);
    await bot.send({ text: "/daily shake" });

    await cook(bot);

    expect(bot.estimator.recipes).toEqual([{ request: "rice", aim: null }]);
    expect(bot.telegram.lastText).toContain(`\n${COVERED_RECIPE}\n`);
    expect(bot.telegram.lastText).not.toContain("No targets set");
  });

  it("still says no targets are set when there are daily meals but no targets", async () => {
    const bot = createBot();
    await save(bot, "shake", 130, 25);
    await bot.send({ text: "/daily shake" });

    await cook(bot);

    expect(bot.estimator.recipes).toEqual([{ request: "rice", aim: null }]);
    expect(bot.telegram.lastText).toContain(`\n${NO_TARGETS_RECIPE}\n`);
  });
});

describe("plan commands from others", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram } = createBot();

    await send({ ...who, text: "/plan 4" });
    await send({ ...who, text: "/daily shake" });

    expect(telegram.sent).toEqual([]);
    expect(await mainMeals()).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });

  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("does not let %s change the owner's daily meals or plan", async (_label, who) => {
    const { send, telegram } = await withShake();
    await send({ text: "/plan 5" });
    const replies = telegram.sent.length;

    await send({ ...who, text: "/plan 4" });
    await send({ ...who, text: "/daily shake" });

    expect(telegram.sent).toHaveLength(replies);
    expect(await mainMeals()).toEqual([{ main_meals: 5 }]);
    expect(await dailyFlags()).toEqual([{ name: "shake", daily: 0 }]);
  });
});

describe("plan commands in the help text", () => {
  it.each(["/plan 3", "/daily oats"])("lists %s", async (usage) => {
    const { send, telegram } = createBot();

    await send({ text: "/help" });

    expect(telegram.lastText).toContain(`\n${usage} - `);
  });
});
