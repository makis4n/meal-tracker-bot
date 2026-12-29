import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { saveMeal } from "../src/db";
import {
  at,
  createBot,
  estimateOf,
  links,
  meals,
  NOTHING_STORED,
  OWNER,
  rowCounts,
  rows,
  savedMeals,
  STRANGER,
} from "./helpers";

const GOAL_USAGE = "Usage: /goal 1950 150 (500-10,000 kcal, 10-500 g protein)";
const GOAL_RANGE = "Calories can be 500 to 10,000 and protein 10 to 500 g. Nothing was changed.";
const targets = () => rows("SELECT calories, protein_g FROM targets");

/** Values for a saved meal written straight to the database. */
const SEEDED = {
  description: "Seeded",
  calories: 100,
  protein_g: 5,
  carbs_g: null,
  fat_g: null,
  confidence: "medium" as const,
  note: "",
  items_json: "[]",
};

/** Log one meal on the given instant. Sent as a photo, which is always a new meal. */
async function log(
  bot: ReturnType<typeof createBot>,
  name: string,
  calories: number,
  protein: number,
  iso = "2026-12-21T11:00:00Z",
) {
  bot.estimator.willReturn(estimateOf(name, calories, protein));
  await bot.send({ photo: [{ file_id: name, width: 800, height: 600 }], date: at(iso) });
}

describe("/today", () => {
  it("says nothing is logged on an empty day", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/today" });

    expect(telegram.lastText).toBe("Nothing logged today.\n\nToday: 0 kcal · 0 g protein · 0 g carbs · 0 g fat");
  });

  it("lists only today's meals in the order eaten with their totals", async () => {
    const bot = createBot();
    await log(bot, "Yesterday's pizza", 900, 35, "2026-12-20T18:00:00Z");
    await log(bot, "Lunch", 600, 30.5, "2026-12-21T11:00:00Z");
    await log(bot, "Breakfast", 300, 15, "2026-12-21T07:00:00Z");

    await bot.send({ text: "/today" });

    expect(bot.telegram.lastText).toBe(
      "1. Breakfast: 300 kcal, 15 g protein\n2. Lunch: 600 kcal, 30.5 g protein\n\nToday: 900 kcal · 45.5 g protein",
    );
  });

  it("shows totals against the targets once set", async () => {
    const bot = createBot();
    await log(bot, "Lunch", 600, 30);
    await bot.send({ text: "/goal 2200 150" });

    await bot.send({ text: "/today" });

    expect(bot.telegram.lastText).toContain("Today: 600 / 2,200 kcal · 30 / 150 g protein");
  });

  it("accepts the /today@BotName form", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/today@SomeBot" });

    expect(telegram.lastText).toContain("Nothing logged today.");
  });
});

describe("/goal", () => {
  it("explains that no targets are set", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/goal" });

    expect(telegram.lastText).toBe(`No targets set. ${GOAL_USAGE}`);
  });

  it("sets targets, replaces them, and shows the current ones", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/goal 2000 120" });
    await send({ text: "/goal 2200 150" });
    expect(telegram.lastText).toBe("Daily targets set: 2,200 kcal, 150 g protein.");

    await send({ text: "/goal" });
    expect(telegram.lastText).toBe("Daily targets: 2,200 kcal, 150 g protein.");
    expect(await targets()).toEqual([{ calories: 2200, protein_g: 150 }]);
  });

  it.each([
    ["500 10", { calories: 500, protein_g: 10 }],
    ["10000 500", { calories: 10000, protein_g: 500 }],
  ])("accepts the boundary values %s", async (args, stored) => {
    const { send } = createBot();

    await send({ text: `/goal ${args}` });

    expect(await targets()).toEqual([stored]);
  });

  it.each([
    ["abc 150", GOAL_USAGE],
    ["2200 lots", GOAL_USAGE],
    ["2200.5 150", GOAL_USAGE],
    ["-2200 150", GOAL_USAGE],
    ["499 150", GOAL_RANGE],
    ["10001 150", GOAL_RANGE],
    ["2200 9", GOAL_RANGE],
    ["2200 501", GOAL_RANGE],
    ["499", GOAL_RANGE],
    ["2200 150 70", "Only calories and protein can have targets, for example /goal 2200 165."],
  ])("says what is wrong with '/goal %s' and keeps the old targets", async (args, answer) => {
    const { send, telegram } = createBot();
    await send({ text: "/goal 1800 100" });

    await send({ text: `/goal ${args}` });

    expect(telegram.lastText).toBe(answer);
    expect(await targets()).toEqual([{ calories: 1800, protein_g: 100 }]);
  });

  it("changes only the calories when given alone, and asks for protein when there is none", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/goal 2200" });
    expect(telegram.lastText).toBe("Add protein too, for example /goal 2200 150.");
    expect(await targets()).toEqual([]);

    await send({ text: "/goal 2,200 kcal 165 g" });
    await send({ text: "/goal 2100" });
    expect(await targets()).toEqual([{ calories: 2100, protein_g: 165 }]);
  });
});

describe("/undo with a number from /today", () => {
  const USAGE = "Usage: /undo undoes the last correction, or removes the last meal. /undo 2 removes meal 2 in /today, /undo 1 jan 2 meal 2 in /day 1 jan.";

  /** Breakfast, lunch and dinner today, logged in that order. */
  async function threeMeals() {
    const bot = createBot();
    await log(bot, "Breakfast", 300, 15, "2026-12-21T07:00:00Z");
    await log(bot, "Lunch", 600, 30, "2026-12-21T11:00:00Z");
    await log(bot, "Dinner", 800, 45, "2026-12-21T17:00:00Z");
    return bot;
  }
  const evening = at("2026-12-21T19:00:00Z");

  it("removes that meal with its message links and shows the list again, renumbered", async () => {
    const bot = await threeMeals();
    const [breakfast, , dinner] = await meals();

    await bot.send({ text: "/undo 2", date: evening });

    expect(await meals()).toEqual([breakfast, dinner]);
    expect(new Set((await links()).map((l) => l.meal_id))).toEqual(
      new Set([breakfast!.id, dinner!.id]),
    );
    expect(bot.telegram.lastText).toBe(
      [
        "Removed: Lunch (600 kcal, 30 g protein).",
        "",
        "1. Breakfast: 300 kcal, 15 g protein",
        "2. Dinner: 800 kcal, 45 g protein",
        "",
        "Today: 1,100 kcal · 60 g protein",
      ].join("\n"),
    );
  });

  it("goes by the order shown in /today, not the order meals were logged in", async () => {
    const bot = createBot();
    await log(bot, "Dinner", 800, 45, "2026-12-21T17:00:00Z");
    // Logged afterwards, but eaten earlier, so /today lists it first.
    await log(bot, "Breakfast", 300, 15, "2026-12-21T07:00:00Z");

    await bot.send({ text: "/undo 1", date: evening });

    expect(await meals()).toMatchObject([{ description: "Dinner" }]);
  });

  it("says so for the only meal of the day, leaving an empty list", async () => {
    const bot = createBot();
    await log(bot, "Lunch", 600, 30);

    await bot.send({ text: "/undo 1" });

    expect(bot.telegram.lastText).toBe(
      "Removed: Lunch (600 kcal, 30 g protein).\n\nNothing logged today.\n\nToday: 0 kcal · 0 g protein · 0 g carbs · 0 g fat",
    );
    expect(await meals()).toEqual([]);
  });

  it("refuses a number that is not in today's list and removes nothing", async () => {
    const bot = await threeMeals();

    await bot.send({ text: "/undo 4", date: evening });

    expect(bot.telegram.lastText).toBe("No meal number 4 today. Send /today for the list.");
    expect(await meals()).toHaveLength(3);
  });

  it("does not reach a meal from another day", async () => {
    const bot = createBot();
    await log(bot, "Yesterday's dinner", 700, 40, "2026-12-20T18:00:00Z");

    await bot.send({ text: "/undo 1" });

    expect(bot.telegram.lastText).toBe("No meal number 1 today. Send /today for the list.");
    expect(await meals()).toHaveLength(1);
  });

  it.each(["0", "two", "1.5", "-1", "1 2", "12345"])(
    "answers /undo %s with the usage line and removes nothing",
    async (arg) => {
      const bot = await threeMeals();

      await bot.send({ text: `/undo ${arg}`, date: evening });

      expect(bot.telegram.lastText).toBe(USAGE);
      expect(await meals()).toHaveLength(3);
    },
  );

  it("still removes the last logged meal when sent without a number", async () => {
    const bot = await threeMeals();

    await bot.send({ text: "/undo", date: evening });

    expect((await meals()).map((m) => m.description)).toEqual(["Breakfast", "Lunch"]);
  });
});

describe("/undo", () => {
  it("removes the latest meal with its message links and shows the new total", async () => {
    const bot = createBot();
    await log(bot, "Breakfast", 300, 15);
    await log(bot, "Lunch", 600, 30);
    const [breakfast] = await meals();

    await bot.send({ text: "/undo" });

    expect(await meals()).toEqual([breakfast]);
    expect((await links()).map((l) => l.meal_id)).toEqual([breakfast?.id, breakfast?.id]);
    expect(bot.telegram.lastText).toBe(
      "Removed: Lunch (600 kcal, 30 g protein).\n\nToday: 300 kcal · 15 g protein",
    );
  });

  it("totals the removed meal's own day when that was not today", async () => {
    const bot = createBot();
    await log(bot, "Dinner", 700, 40, "2026-12-20T18:00:00Z");

    await bot.send({ text: "/undo" });

    expect(bot.telegram.lastText).toContain("Sun 20 Dec: 0 kcal · 0 g protein · 0 g carbs · 0 g fat");
  });

  it("says there is nothing to undo", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/undo" });

    expect(telegram.lastText).toBe("Nothing to undo.");
  });
});

describe("/week", () => {
  it("shows the seven days ending today and averages the logged ones before today", async () => {
    const bot = createBot();
    await log(bot, "Too old", 5000, 200, "2026-12-14T11:00:00Z");
    await log(bot, "First day", 1000, 50, "2026-12-15T11:00:00Z");
    await log(bot, "Today breakfast", 800, 40);
    await log(bot, "Today lunch", 1200, 61);

    await bot.send({ text: "/week" });

    expect(bot.telegram.lastText).toBe(
      [
        "Tue 15 Dec: 1,000 kcal, 50 g protein",
        "Wed 16 Dec: –",
        "Thu 17 Dec: –",
        "Fri 18 Dec: –",
        "Sat 19 Dec: –",
        "Sun 20 Dec: –",
        "Mon 21 Dec: 2,000 kcal, 101 g protein",
        "",
        "Average over 1 day, not counting today: 1,000 kcal, 50 g protein",
      ].join("\n"),
    );
  });
});

describe("/summary", () => {
  const USAGE =
    "Usage: /summary 2300 sets the time. /summary turns it off or on.";
  const settings = () =>
    rows("SELECT summary_minutes, summary_enabled, last_summary_date FROM chat_settings");

  it.each([
    ["20:30", 1230, "20:30"],
    ["2030", 1230, "20:30"],
    ["730", 450, "07:30"],
    ["7", 420, "07:00"],
    ["2359", 1439, "23:59"],
  ])("sets a later time today from %s", async (input, minutes, shown) => {
    const { send, telegram } = createBot();

    await send({ text: `/summary ${input}`, date: at("2026-12-21T04:00:00Z") });

    expect(telegram.lastText).toBe(`Daily summary set to ${shown}.`);
    expect(await settings()).toEqual([
      { summary_minutes: minutes, summary_enabled: 1, last_summary_date: null },
    ]);
  });

  it("starts tomorrow when the chosen time has already passed today", async () => {
    const { send, telegram } = createBot();

    // Sent at 12:00 Stockholm time.
    await send({ text: "/summary 1130" });

    expect(telegram.lastText).toBe("Daily summary set to 11:30, starting tomorrow.");
    expect(await settings()).toMatchObject([
      { summary_minutes: 690, last_summary_date: "2026-12-21" },
    ]);
  });

  it("turns the summary off when sent alone, since it is on by default", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary off. Send /summary to turn it back on.");
    expect(await settings()).toMatchObject([{ summary_enabled: 0 }]);
  });

  it("turns it back on when sent again, at the default time", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/summary" });

    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary on, at 21:00 (Europe/Stockholm time).");
    expect(await settings()).toMatchObject([{ summary_enabled: 1 }]);
  });

  it("keeps the chosen time across off and on", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/summary 2030" });

    await send({ text: "/summary" });
    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary on, at 20:30 (Europe/Stockholm time).");
    expect(await settings()).toMatchObject([{ summary_minutes: 1230, summary_enabled: 1 }]);
  });

  it("turns the summary back on when a time is set while it is off", async () => {
    const { send } = createBot();
    await send({ text: "/summary" });

    await send({ text: "/summary 2030" });

    expect(await settings()).toMatchObject([{ summary_minutes: 1230, summary_enabled: 1 }]);
  });

  it.each(["2400", "24:00", "2060", "8pm", "20.30", "-1", "12345", "off", "on", "2030 extra"])(
    "rejects %s with the usage line and stores nothing",
    async (input) => {
      const { send, telegram } = createBot();

      await send({ text: `/summary ${input}` });

      expect(telegram.lastText).toBe(USAGE);
      expect(await settings()).toEqual([]);
    },
  );
});

describe("/save", () => {
  const USAGE =
    "Usage: /save breakfast saves the last meal or recipe, or the one you reply to. Names are up to 40 characters, not just a number.";

  /** Two logged meals: oats (messages 1 and 1000), then a newer lunch. */
  async function withTwoMeals() {
    const bot = createBot();
    await log(bot, "Oats", 350, 12);
    await log(bot, "Lunch", 600, 30);
    return bot;
  }

  it("saves a copy of the latest meal and confirms it with its values", async () => {
    const bot = createBot();
    await log(bot, "Breakfast", 300, 15);
    await log(bot, "Porridge with whey", 1250, 32.46);

    await bot.send({ text: "/save oats" });

    expect(bot.telegram.lastText).toBe(
      'Saved "oats" as number 1: Porridge with whey, 1,250 kcal, 32.5 g protein. Send 1 or "oats" to log it again.',
    );
    const latest = (await meals())[1]!;
    expect(await savedMeals()).toMatchObject([
      {
        name: "oats",
        description: "Porridge with whey",
        calories: 1250,
        protein_g: 32.5,
        confidence: latest.confidence,
        note: latest.note,
        items_json: latest.items_json,
      },
    ]);
  });

  it.each([
    ["the bot's estimate", 1000],
    ["the owner's original message", 1],
  ])("saves an older meal from a reply to %s", async (_label, target) => {
    const { send, replyTo } = await withTwoMeals();

    await send({ text: "/save oats", reply_to_message: replyTo(target) });

    expect(await savedMeals()).toMatchObject([{ description: "Oats", calories: 350 }]);
  });

  it("saves nothing from a reply to a message without a meal", async () => {
    const { send, replyTo, telegram } = await withTwoMeals();

    await send({ text: "/save oats", reply_to_message: replyTo(5555) });

    expect(telegram.lastText).toBe("That isn't a logged meal or a recipe.");
    expect(await savedMeals()).toEqual([]);
  });

  it("says there is nothing to save before any meal is logged", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/save oats" });

    expect(telegram.lastText).toBe("Nothing to save yet.");
    expect(await savedMeals()).toEqual([]);
  });

  it("replaces the saved meal of the same name, whatever its case", async () => {
    const bot = createBot();
    await log(bot, "Oats", 350, 12);
    await bot.send({ text: "/save oats" });
    await log(bot, "Oats with banana", 450, 14);

    await bot.send({ text: "/save OATS" });

    expect(bot.telegram.lastText).toBe(
      'Replaced "oats" as number 1: Oats with banana, 450 kcal, 14 g protein. Send 1 or "oats" to log it again.',
    );
    expect(await savedMeals()).toMatchObject([
      { name: "oats", description: "Oats with banana", calories: 450, protein_g: 14 },
    ]);
  });

  it("numbers saved meals in save order, not name order, and says the number", async () => {
    const { send, telegram } = await withTwoMeals();

    await send({ text: "/save soup" });
    await send({ text: "/save oats" });

    expect(telegram.lastText).toBe(
      'Saved "oats" as number 2: Lunch, 600 kcal, 30 g protein. Send 2 or "oats" to log it again.',
    );
    expect(await savedMeals()).toMatchObject([
      { name: "oats", number: 2 },
      { name: "soup", number: 1 },
    ]);
  });

  it("keeps every number when an existing saved meal is replaced", async () => {
    const { send, telegram } = await withTwoMeals();
    await send({ text: "/save oats" });
    await send({ text: "/save soup" });

    await send({ text: "/save oats" });

    expect(telegram.lastText).toMatch(/^Replaced "oats" as number 1:/);
    expect(await savedMeals()).toMatchObject([
      { name: "oats", number: 1 },
      { name: "soup", number: 2 },
    ]);
  });

  it("reuses the number of a forgotten meal when it was the highest", async () => {
    const { send } = await withTwoMeals();
    await send({ text: "/save oats" });
    await send({ text: "/save soup" });
    await send({ text: "/forget soup" });

    await send({ text: "/save bread" });

    expect(await savedMeals()).toMatchObject([
      { name: "bread", number: 2 },
      { name: "oats", number: 1 },
    ]);
  });

  it("accepts a name that only contains digits among other words", async () => {
    const { send } = await withTwoMeals();

    await send({ text: "/save oats 2" });

    expect(await savedMeals()).toMatchObject([{ name: "oats 2", number: 1 }]);
  });

  it("normalises the case and spacing of a multi-word name", async () => {
    const { send } = await withTwoMeals();

    await send({ text: "/save  Chicken   Rice " });

    expect(await savedMeals()).toMatchObject([{ name: "chicken rice" }]);
  });

  it("accepts a name of exactly 40 characters", async () => {
    const { send } = await withTwoMeals();

    await send({ text: `/save ${"a".repeat(40)}` });

    expect(await savedMeals()).toMatchObject([{ name: "a".repeat(40) }]);
  });

  it.each([
    ["no name", "/save"],
    ["a name of 41 characters", `/save ${"a".repeat(41)}`],
    ["a name starting with a slash", "/save /oats"],
    ["a name that is only digits", "/save 2"],
  ])("answers %s with the usage line and saves nothing", async (_label, text) => {
    const { send, telegram } = await withTwoMeals();

    await send({ text });

    expect(telegram.lastText).toBe(USAGE);
    expect(await savedMeals()).toEqual([]);
  });

  it("keeps the saved values when the original meal is corrected later", async () => {
    const { send, replyTo, estimator } = await withTwoMeals();
    await send({ text: "/save oats", reply_to_message: replyTo(1000) });
    const before = await savedMeals();
    estimator.willReturn(estimateOf("Large oats", 700, 24));

    await send({ text: "it was a large bowl", reply_to_message: replyTo(1000) });

    expect((await meals())[0]).toMatchObject({ description: "Large oats" });
    expect(await savedMeals()).toEqual(before);
  });
});

describe("/meals", () => {
  const HINT = "Send a number or name to log one. /edit 1 shows or changes number 1, /forget 1 deletes it.";

  it("explains how to save one when there are none", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/meals" });

    expect(telegram.lastText).toBe(
      "No saved meals yet. /save breakfast saves your last meal.",
    );
  });

  it("lists the saved meals with their numbers and values", async () => {
    const bot = createBot();
    await log(bot, "Porridge", 1250, 32.5);
    await bot.send({ text: "/save oats" });
    await log(bot, "Omelette", 400, 28);
    await bot.send({ text: "/save eggs" });

    await bot.send({ text: "/meals" });

    expect(bot.telegram.lastText).toBe(
      [
        "1. oats: 1,250 kcal, 32.5 g protein",
        "2. eggs: 400 kcal, 28 g protein",
        "",
        HINT,
      ].join("\n"),
    );
  });

  it("lists the saved meals in number order, not name order", async () => {
    const bot = createBot();
    await log(bot, "Snack", 100, 5);
    await bot.send({ text: "/save soup" });
    await bot.send({ text: "/save bread" });
    await bot.send({ text: "/save apple" });

    await bot.send({ text: "/meals" });

    expect(bot.telegram.lastText.split("\n").map((line) => line.split(":")[0])).toEqual([
      "1. soup",
      "2. bread",
      "3. apple",
      "",
      HINT,
    ]);
  });

  it("closes the gap when a meal is forgotten, so the list stays 1, 2, 3", async () => {
    const bot = createBot();
    await log(bot, "Snack", 100, 5);
    for (const name of ["soup", "bread", "apple", "rice", "tea"]) {
      await bot.send({ text: `/save ${name}` });
    }

    await bot.send({ text: "/forget bread" });

    expect(bot.telegram.lastText).toBe(
      [
        'Forgot "bread". Your saved meals are now:',
        "1. soup: 100 kcal, 5 g protein",
        "2. apple: 100 kcal, 5 g protein",
        "3. rice: 100 kcal, 5 g protein",
        "4. tea: 100 kcal, 5 g protein",
      ].join("\n"),
    );
    await bot.send({ text: "/meals" });
    expect(bot.telegram.lastText.split("\n").slice(0, 4)).toEqual([
      "1. soup: 100 kcal, 5 g protein",
      "2. apple: 100 kcal, 5 g protein",
      "3. rice: 100 kcal, 5 g protein",
      "4. tea: 100 kcal, 5 g protein",
    ]);
  });

  it("logs the meal that moved into a number after a forget", async () => {
    const bot = createBot();
    await log(bot, "Soup", 100, 5);
    await bot.send({ text: "/save soup" });
    await log(bot, "Bread", 250, 8);
    await bot.send({ text: "/save bread" });
    await log(bot, "Apple", 80, 0);
    await bot.send({ text: "/save apple" });
    await bot.send({ text: "/forget 2" });

    await bot.send({ text: "2", date: at("2026-12-22T11:00:00Z") });

    expect((await meals()).at(-1)).toMatchObject({ description: "Apple", user_text: "2" });
  });

  it("gives the next saved meal the next number after a forget", async () => {
    const bot = createBot();
    await log(bot, "Snack", 100, 5);
    for (const name of ["soup", "bread", "apple"]) await bot.send({ text: `/save ${name}` });
    await bot.send({ text: "/forget soup" });

    await bot.send({ text: "/save rice" });

    // savedMeals() is sorted by name.
    expect(await savedMeals()).toMatchObject([
      { name: "apple", number: 2 },
      { name: "bread", number: 1 },
      { name: "rice", number: 3 },
    ]);
  });
});

describe("/forget", () => {
  async function withSavedOats() {
    const bot = createBot();
    await log(bot, "Oats", 350, 12);
    await bot.send({ text: "/save oats" });
    return bot;
  }

  it("removes the saved meal, matching the name in any case", async () => {
    const { send, telegram } = await withSavedOats();

    await send({ text: "/forget Oats" });

    expect(telegram.lastText).toBe('Forgot "oats". You have no saved meals left.');
    expect(await savedMeals()).toEqual([]);
    expect(await meals()).toHaveLength(1);
  });

  it("sends the forgotten name to the estimator again", async () => {
    const { send, estimator } = await withSavedOats();
    await send({ text: "/forget oats" });
    estimator.willReturn(estimateOf("Oatmeal", 300, 10));

    await send({ text: "oats", date: at("2026-12-21T14:00:00Z") });

    expect(estimator.estimates.at(-1)).toEqual({ text: "oats" });
  });

  it("says so for an unknown name and keeps the others", async () => {
    const { send, telegram } = await withSavedOats();

    await send({ text: "/forget eggs" });

    expect(telegram.lastText).toBe('No saved meal called "eggs". Send /meals for the list.');
    expect(await savedMeals()).toMatchObject([{ name: "oats" }]);
  });

  it("answers a missing name with the usage line", async () => {
    const { send, telegram } = await withSavedOats();

    await send({ text: "/forget" });

    expect(telegram.lastText).toBe("Usage: /forget breakfast, or its number in /meals");
    expect(await savedMeals()).toHaveLength(1);
  });
});

describe("/forget by number", () => {
  /** "oats" as number 1 and "soup" as number 2. */
  async function withTwoSaved() {
    const bot = createBot();
    await log(bot, "Snack", 100, 5);
    await bot.send({ text: "/save oats" });
    await bot.send({ text: "/save soup" });
    return bot;
  }

  it("removes the meal with that number and names it", async () => {
    const { send, telegram } = await withTwoSaved();

    await send({ text: "/forget 2" });

    expect(telegram.lastText).toBe(
      'Forgot "soup". Your saved meals are now:\n1. oats: 100 kcal, 5 g protein',
    );
    expect(await savedMeals()).toMatchObject([{ name: "oats", number: 1 }]);
  });

  it("says so for an unused number and deletes nothing", async () => {
    const { send, telegram } = await withTwoSaved();

    await send({ text: "/forget 7" });

    expect(telegram.lastText).toBe("No saved meal number 7. Send /meals for the list.");
    expect(await savedMeals()).toHaveLength(2);
  });
});

describe("saved meal numbers in another chat", () => {
  const OTHER_CHAT = 555;

  /** Another chat already holds numbers 1 and 2. */
  async function withOtherChat() {
    await saveMeal(env.DB, OTHER_CHAT, "theirs", SEEDED, 0);
    await saveMeal(env.DB, OTHER_CHAT, "also theirs", SEEDED, 0);
    return createBot();
  }

  it("do not affect the number of the owner's first saved meal", async () => {
    const bot = await withOtherChat();
    await log(bot, "Oats", 350, 12);

    await bot.send({ text: "/save oats" });

    expect(bot.telegram.lastText).toMatch(/^Saved "oats" as number 1:/);
  });

  it("cannot be used to log the other chat's meal", async () => {
    const { send, estimator } = await withOtherChat();
    estimator.willReturn(estimateOf("Two of something", 200, 10));

    await send({ text: "2" });

    expect(estimator.estimates).toEqual([{ text: "2" }]);
    expect(await meals()).toMatchObject([{ description: "Two of something" }]);
  });

  it("cannot be used to forget the other chat's meal", async () => {
    const { send, telegram } = await withOtherChat();

    await send({ text: "/forget 2" });

    expect(telegram.lastText).toBe("No saved meal number 2. Send /meals for the list.");
    expect(await savedMeals()).toHaveLength(2);
  });
});

describe("saved meal commands from others", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
    ["a message with no sender", { from: undefined }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram } = createBot();

    await send({ ...who, text: "/save x" });
    await send({ ...who, text: "/meals" });
    await send({ ...who, text: "/forget x" });

    expect(telegram.sent).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});

describe("other commands", () => {
  it.each(["/help", "/start"])("answers %s with the help text", async (command) => {
    const { send, telegram } = createBot();

    await send({ text: command });

    expect(telegram.lastText).toContain("/undo - undo the last correction or meal");
  });

  it.each([
    "/undo",
    "/today",
    "/week",
    "/save breakfast",
    "/meals",
    "/forget breakfast",
    "/goal 1950 150",
    "/summary 2300",
    "/summary",
  ])("lists %s in the help text", async (usage) => {
    const { send, telegram } = createBot();

    await send({ text: "/help" });

    expect(telegram.lastText).toContain(`\n${usage} - `);
  });

  it("sends the help in HTML mode with nothing but bold headings as markup", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/help" });

    expect(telegram.sent.at(-1)?.html).toBe(true);
    // Any other angle bracket or ampersand would be read as markup and rejected by Telegram.
    expect(telegram.lastText.replace(/<\/?b>/g, "")).not.toMatch(/[<>&]/);
    expect(telegram.lastText.match(/<b>/g)).toHaveLength(telegram.lastText.match(/<\/b>/g)!.length);
  });

  it("sends every other reply as plain text", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/today" });
    await send({ text: "/meals" });
    await send({ text: "/goal" });

    expect(telegram.sent.map((message) => message.html)).toEqual([undefined, undefined, undefined]);
  });

  it.each(["/dance", "/"])("answers %j as an unknown command without estimating", async (text) => {
    const { send, telegram, estimator } = createBot();

    await send({ text });

    expect(telegram.lastText).toBe("Unknown command. Send /help for the list.");
    expect(estimator.estimates).toEqual([]);
  });
});
