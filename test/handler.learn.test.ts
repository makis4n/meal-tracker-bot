import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { EstimateError } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import type { Suggestions } from "../src/suggest";
import { createBot, estimateOf, meals, notAMeal, OWNER, rowCounts, rows } from "./helpers";

const FACT = "Rice portions are about 250 g cooked.";
const remembered = (fact: string) =>
  `Remembered: ${fact}\n/memory shows or changes it.`;

const meal = estimateOf("Rice bowl", 500, 20);
const withFact = (remember = FACT) => ({ ...meal, remember });

const photo = [{ file_id: "p1", width: 800, height: 600 }];

const dish = (calories: number, fields: Partial<Recipe> = {}): Recipe => ({
  is_recipe: true,
  title: "Stew",
  portions: 1,
  ingredients: [{ name: `Mix ${calories}`, grams: 500, measure: "", calories, protein_g: 50 }],
  steps: ["Cook it."],
  note: "",
  user_set_portions: false,
  ...fields,
});

const RECIPE_FACT = "Never eats mushrooms.";

type Bot = ReturnType<typeof createBot>;

const texts = (bot: Bot) => bot.telegram.sent.map((m) => m.text);
const learnMessages = (bot: Bot) =>
  texts(bot).filter((t) => t.startsWith("Remembered:") || t.startsWith("I didn't add"));
const lastId = (bot: Bot) => bot.telegram.sent.at(-1)!.messageId;

async function note(column: "food" | "recipes"): Promise<string | null> {
  const [row] = await rows<Record<string, string | null>>(`SELECT ${column} AS note FROM memory`);
  return row?.note ?? null;
}

/** Log a meal with nothing to learn. Sent as a photo, which is always a new meal. */
async function logged(bot: Bot) {
  bot.estimator.willReturn(meal);
  await bot.send({ photo });
  return lastId(bot);
}

/** `/recipe stew`, answered with a recipe that has nothing to learn. */
async function cooked(bot: Bot) {
  bot.estimator.willCook(dish(600));
  await bot.send({ text: "/recipe stew" });
  return lastId(bot);
}

type Path = [label: string, run: (bot: Bot) => Promise<void>];

const mealPaths: Path[] = [
  [
    "a described meal",
    async (bot) => {
      bot.estimator.willReturn(withFact());
      await bot.send({ text: "a bowl of rice" });
    },
  ],
  [
    "a captioned photo",
    async (bot) => {
      bot.estimator.willReturn(withFact());
      await bot.send({ photo, caption: "my usual rice" });
    },
  ],
  [
    "a correction by reply",
    async (bot) => {
      const id = await logged(bot);
      bot.estimator.willReturn(withFact());
      await bot.send({ text: "the rice was 250 g", reply_to_message: bot.replyTo(id) });
    },
  ],
  [
    "a follow-up that corrects the previous meal",
    async (bot) => {
      await logged(bot);
      bot.estimator.willInterpret({ target: "previous_meal", estimate: withFact() });
      await bot.send({ text: "the rice was 250 g" });
    },
  ],
  [
    "a follow-up that is a new meal",
    async (bot) => {
      await logged(bot);
      bot.estimator.willInterpret({ target: "new_meal", estimate: withFact() });
      await bot.send({ text: "and another bowl of rice" });
    },
  ],
  [
    "/check with words",
    async (bot) => {
      bot.estimator.willReturn(withFact());
      await bot.send({ text: "/check a bowl of rice" });
    },
  ],
  [
    "/check on a captioned photo with words",
    async (bot) => {
      bot.estimator.willReturn(withFact());
      await bot.send({ photo, caption: "/check my usual rice" });
    },
  ],
];

describe("learning from meals", () => {
  it.each(mealPaths)("remembers the fact from %s, after answering", async (_label, run) => {
    const bot = createBot();

    await run(bot);

    expect(bot.telegram.sent.at(-2)?.replyTo).toBeDefined();
    expect(bot.telegram.sent.at(-1)).toMatchObject({
      chatId: OWNER,
      text: remembered(FACT),
      replyTo: undefined,
    });
    expect(learnMessages(bot)).toHaveLength(1);
    expect(await note("food")).toBe(FACT);
  });

  it.each([
    ["ends with a full stop", "Uses oat milk.", `Uses oat milk. ${FACT}`],
    ["ends with a question mark", "Uses oat milk?", `Uses oat milk? ${FACT}`],
    ["lacks closing punctuation", "Uses oat milk", `Uses oat milk. ${FACT}`],
  ])("appends to a note that %s", async (_label, before, after) => {
    const bot = createBot();
    await bot.send({ text: `/memory food ${before}` });
    bot.estimator.willReturn(withFact());

    await bot.send({ text: "rice" });

    expect(await note("food")).toBe(after);
  });
});

describe("a reply to the Remembered message", () => {
  it("is answered as tied to no meal, and changes nothing", async () => {
    const bot = createBot();
    bot.estimator.willReturn(withFact());
    await bot.send({ text: "rice" });

    await bot.send({ text: "no, that's wrong", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(bot.telegram.lastText).toBe(
      "That isn't a logged meal. To log something new, send it without replying.",
    );
    expect(await note("food")).toBe(FACT);
  });
});

describe("what is not learned from", () => {
  const cases: Path[] = [
    [
      "a photo without a caption",
      async (bot) => {
        bot.estimator.willReturn(withFact());
        await bot.send({ photo });
      },
    ],
    [
      "a /check on a photo without words",
      async (bot) => {
        bot.estimator.willReturn(withFact());
        await bot.send({ photo, caption: "/check" });
      },
    ],
    [
      "a described message that is not a meal",
      async (bot) => {
        bot.estimator.willReturn({ ...notAMeal, remember: FACT });
        await bot.send({ text: "hello" });
      },
    ],
    [
      "a captioned photo that is not a meal",
      async (bot) => {
        bot.estimator.willReturn({ ...notAMeal, remember: FACT });
        await bot.send({ photo, caption: "my desk" });
      },
    ],
    [
      "a correction that cannot be applied",
      async (bot) => {
        const id = await logged(bot);
        bot.estimator.willReturn({ ...notAMeal, remember: FACT });
        await bot.send({ text: "hm", reply_to_message: bot.replyTo(id) });
      },
    ],
    [
      "a follow-up that is not a meal",
      async (bot) => {
        await logged(bot);
        bot.estimator.willInterpret({
          target: "new_meal",
          estimate: { ...notAMeal, remember: FACT },
        });
        await bot.send({ text: "thanks" });
      },
    ],
    [
      "a /check that is not a meal",
      async (bot) => {
        bot.estimator.willReturn({ ...notAMeal, remember: FACT });
        await bot.send({ text: "/check a chair" });
      },
    ],
    [
      "a failed call",
      async (bot) => {
        bot.estimator.willReturn(new EstimateError("timeout"));
        await bot.send({ text: "rice" });
      },
    ],
  ];

  it.each(cases)("learns nothing from %s", async (_label, run) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();

    await run(bot);

    expect(learnMessages(bot)).toEqual([]);
    expect(await rowCounts()).toMatchObject({ memory: 0 });
  });

  /** Learn the fact from a logged meal, save that meal, then clear the note. */
  async function savedThenForgotten(bot: Bot) {
    bot.estimator.willReturn(withFact());
    await bot.send({ text: "rice" });
    await bot.send({ text: "/save rice bowl" });
    await bot.send({ text: "/memory food clear" });
  }

  it.each(["rice bowl", "1"])("does not learn again when a saved meal is logged by %j", async (text) => {
    const bot = createBot();
    await savedThenForgotten(bot);

    await bot.send({ text });

    expect(await meals()).toHaveLength(2);
    expect(learnMessages(bot)).toHaveLength(1);
    expect(await note("food")).toBeNull();
  });

  it('does not learn again on "log it" after a check', async () => {
    const bot = createBot();
    bot.estimator.willReturn(withFact());
    await bot.send({ text: "/check rice" });
    await bot.send({ text: "/memory food clear" });

    await bot.send({ text: "log it" });

    expect(await meals()).toHaveLength(1);
    expect(learnMessages(bot)).toHaveLength(1);
    expect(await note("food")).toBeNull();
  });

  it("learns nothing when a suggested option is logged", async () => {
    const menu: Suggestions = {
      found: true,
      restaurant: "Diner",
      options: [{ name: "Salad", calories: 450, protein_g: 38, carbs_g: 20, fat_g: 24, carbs_fat_estimated: false, estimated: false, reason: "" }],
      note: "",
    };
    const bot = createBot();
    bot.estimator.willSuggest(menu);
    await bot.send({ text: "/suggest diner" });

    await bot.send({ text: "1" });

    expect(await meals()).toHaveLength(1);
    expect(learnMessages(bot)).toEqual([]);
    expect(await rowCounts()).toMatchObject({ memory: 0 });
  });
});

const recipePaths: [string, (bot: Bot) => Promise<void>][] = [
  [
    "a new recipe",
    async (bot) => {
      bot.estimator.willCook({ ...dish(600), remember: RECIPE_FACT });
      await bot.send({ text: "/recipe stew, I never eat mushrooms" });
    },
  ],
  [
    "a change with a short answer",
    async (bot) => {
      const id = await cooked(bot);
      bot.estimator.willRevise({
        recipe: dish(550),
        summary: "Left them out.",
        alternatives: [],
        full: false,
        remember: RECIPE_FACT,
      });
      await bot.send({ text: "I never eat mushrooms", reply_to_message: bot.replyTo(id) });
    },
  ],
  [
    "a change with a full answer",
    async (bot) => {
      const id = await cooked(bot);
      bot.estimator.willRevise({
        recipe: dish(550),
        summary: "",
        alternatives: [],
        full: true,
        remember: RECIPE_FACT,
      });
      await bot.send({ text: "I never eat mushrooms", reply_to_message: bot.replyTo(id) });
    },
  ],
];

describe("learning from recipes", () => {
  it.each(recipePaths)("remembers the preference from %s, after answering", async (_label, run) => {
    const bot = createBot();

    await run(bot);

    expect(bot.telegram.sent.at(-2)?.replyTo).toBeDefined();
    expect(bot.telegram.sent.at(-1)).toMatchObject({
      text: remembered(RECIPE_FACT),
      replyTo: undefined,
    });
    expect(await note("recipes")).toBe(RECIPE_FACT);
    expect(await note("food")).toBeNull();
  });

  it("learns from the first answer when the adjustment replaced its recipe", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 3000 150" });
    bot.estimator.willCook({ ...dish(1300), remember: RECIPE_FACT });
    bot.estimator.willAdjust(dish(1000));

    await bot.send({ text: "/recipe stew" });

    expect(texts(bot).at(-2)).toContain("Mix 1000");
    expect(texts(bot).at(-1)).toBe(remembered(RECIPE_FACT));
    expect(await note("recipes")).toBe(RECIPE_FACT);
    expect(bot.estimator.recipeAdjustments[0]?.recipe).toEqual(dish(1300));
  });

  it.each([
    ["is not a recipe", { ...dish(600, { is_recipe: false }), remember: RECIPE_FACT }],
    ["failed", new EstimateError("timeout")],
  ])("learns nothing when a new recipe answer %s", async (_label, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willCook(answer);

    await bot.send({ text: "/recipe stew" });

    expect(learnMessages(bot)).toEqual([]);
    expect(await rowCounts()).toMatchObject({ memory: 0 });
  });

  it.each([
    [
      "is not a recipe",
      {
        recipe: dish(600, { is_recipe: false }),
        summary: "",
        alternatives: [],
        full: false,
        remember: RECIPE_FACT,
      },
    ],
    ["failed", new EstimateError("timeout")],
  ])("learns nothing when a change answer %s", async (_label, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    const id = await cooked(bot);
    bot.estimator.willRevise(answer);

    await bot.send({ text: "hm", reply_to_message: bot.replyTo(id) });

    expect(learnMessages(bot)).toEqual([]);
    expect(await rowCounts()).toMatchObject({ memory: 0 });
  });
});

/** Describe a meal whose answer carries `fact`, with the food note set to `before`. */
async function learnWith(fact: string, before?: string) {
  const bot = createBot();
  if (before !== undefined) await bot.send({ text: `/memory food ${before}` });
  bot.estimator.willReturn(withFact(fact));
  await bot.send({ text: "rice" });
  return bot;
}

describe("facts that are not added", () => {
  it.each([
    ["is empty", "", undefined],
    ["is only whitespace", " \n\t ", undefined],
    ["is longer than 160 characters", "x".repeat(161), undefined],
    ["is already in the note", FACT, FACT],
    ["differs from the note only in case", FACT.toUpperCase(), FACT],
    ["differs only by a missing full stop", FACT.slice(0, -1), FACT],
    ["has a full stop the note lacks", FACT, FACT.slice(0, -1)],
  ])("adds and says nothing when the fact %s", async (_label, fact, before) => {
    const bot = await learnWith(fact, before);

    expect(learnMessages(bot)).toEqual([]);
    expect(await note("food")).toBe(before ?? null);
    expect(await meals()).toHaveLength(1);
  });

  it("adds a fact of exactly 160 characters", async () => {
    const fact = "x".repeat(160);

    await learnWith(fact);

    expect(await note("food")).toBe(fact);
  });

  it("stores and shows a padded, multi-line fact as one line", async () => {
    const bot = await learnWith("  Rice portions\n\nare   about 250 g cooked.\n ");

    expect(bot.telegram.lastText).toBe(remembered(FACT));
    expect(await note("food")).toBe(FACT);
  });
});

describe("a full note", () => {
  const FACT_15 = "Uses olive oil.";
  // With the space, a note of 784 characters takes the fact to exactly 800.
  const roomFor = `${"x".repeat(783)}.`;
  const tooLong = `${"x".repeat(784)}.`;

  it("takes a fact that brings it to exactly 800 characters", async () => {
    await learnWith(FACT_15, roomFor);

    expect(await note("food")).toBe(`${roomFor} ${FACT_15}`);
  });

  it("is left unchanged, and the owner is told, when the food fact would pass 800", async () => {
    const bot = await learnWith(FACT_15, tooLong);

    expect(bot.telegram.lastText).toBe(
      `I didn't add "${FACT_15}" because your food note is full. Shorten it with /memory food.`,
    );
    expect(await note("food")).toBe(tooLong);
  });

  it("is left unchanged, and the owner is told, when the recipe fact would pass 800", async () => {
    const bot = createBot();
    await bot.send({ text: `/memory recipes ${"x".repeat(800)}` });
    bot.estimator.willCook({ ...dish(600), remember: RECIPE_FACT });

    await bot.send({ text: "/recipe stew" });

    expect(bot.telegram.lastText).toBe(
      `I didn't add "${RECIPE_FACT}" because your recipe note is full. Shorten it with /memory recipes.`,
    );
    expect(await note("recipes")).toBe("x".repeat(800));
  });
});

describe("a failure while remembering", () => {
  it("leaves the meal logged when the message cannot be sent, with the fact stored", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    const send = bot.telegram.sendMessage.bind(bot.telegram);
    vi.spyOn(bot.telegram, "sendMessage").mockImplementation(async (chatId, text, opts) => {
      if (text.startsWith("Remembered:")) throw new Error("Telegram down");
      return send(chatId, text, opts);
    });
    bot.estimator.willReturn(withFact());

    await expect(bot.send({ text: "rice" })).resolves.toBeDefined();

    expect(await meals()).toHaveLength(1);
    expect(texts(bot)).toHaveLength(1);
    expect(await note("food")).toBe(FACT);
    expect(error).toHaveBeenCalledWith("Remembering a fact failed", expect.any(Error));
  });

  it("leaves the meal logged and says nothing when the note cannot be written", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare(
      "CREATE TRIGGER no_memory BEFORE INSERT ON memory BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ).run();
    const bot = createBot();
    bot.estimator.willReturn(withFact());

    await expect(bot.send({ text: "rice" })).resolves.toBeDefined();

    expect(await meals()).toHaveLength(1);
    expect(texts(bot)).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("Remembering a fact failed", expect.any(Error));
  });
});

describe("what learning leaves alone", () => {
  it("stores no remember with a meal", async () => {
    await learnWith(FACT);

    expect(JSON.stringify(await meals())).not.toContain("remember");
    expect(JSON.stringify(await meals())).not.toContain(FACT);
  });

  it("stores no remember with a check", async () => {
    const bot = createBot();
    bot.estimator.willReturn(withFact());

    await bot.send({ text: "/check rice" });

    const [aside] = await rows<{ payload_json: string }>("SELECT payload_json FROM asides");
    expect(JSON.parse(aside!.payload_json).estimate).toEqual(meal);
    expect(aside!.payload_json).not.toContain("remember");
  });

  it.each(recipePaths)("stores no remember with %s", async (_label, run) => {
    const bot = createBot();

    await run(bot);

    const stored = await rows<{ recipe_json: string }>("SELECT recipe_json FROM recipes");
    expect(stored.length).toBeGreaterThan(0);
    for (const { recipe_json } of stored) expect(recipe_json).not.toContain("remember");
  });

  it("changes neither the body note, the place nor the weights", async () => {
    const bot = createBot();
    bot.estimator.willReadBody({
      height_cm: 178,
      weight_kg: 74,
      age: 31,
      sex: "male",
      activity: "moderate",
      goal: "lose",
    });
    await bot.send({ text: "/memory body 178 cm, 74 kg" });
    await bot.send({ text: "/memory place Stockholm" });
    await bot.send({ text: "/weight 74.2" });
    const kept = () => rows("SELECT place, body, body_json FROM memory");
    const before = { memory: await kept(), weights: await rows("SELECT * FROM weights") };
    bot.estimator.willReturn(withFact("I weigh 80 kg."));
    bot.estimator.willCook({ ...dish(600), remember: RECIPE_FACT });

    await bot.send({ text: "rice" });
    await bot.send({ text: "/recipe stew" });

    expect(learnMessages(bot)).toHaveLength(2);
    expect({ memory: await kept(), weights: await rows("SELECT * FROM weights") }).toEqual(before);
  });
});
