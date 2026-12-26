import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { EstimateError } from "../src/estimate";
import type { Suggestions } from "../src/suggest";
import {
  at,
  createBot,
  estimateOf,
  meals,
  NOTHING_STORED,
  OWNER,
  rowCounts,
  rows,
  STRANGER,
} from "./helpers";

const USAGE = "Usage: /suggest mcdonalds";
const SEARCH_OFF = "Web search is off, so I can't look up menus.";
const FAILED = "Couldn't look that up. Try again, or check the name.";
const NO_MENU = "I couldn't find a menu for that. Try the full name, or add the city.";

const menu: Suggestions = {
  found: true,
  restaurant: "Bastard Burgers",
  options: [
    {
      name: "Single cheeseburger, no fries",
      calories: 520,
      protein_g: 28,
      carbs_g: 40,
      fat_g: 27,
      carbs_fat_estimated: false,
      estimated: false,
      reason: "Lean for a burger",
    },
    {
      name: "Chicken salad",
      calories: 450,
      protein_g: 38,
      carbs_g: 20,
      fat_g: 24,
      carbs_fat_estimated: true,
      estimated: true,
      reason: "Most protein for the calories.",
    },
  ],
  note: "",
};

/** Log one meal. Sent as a photo, which is always a new meal. */
async function log(bot: ReturnType<typeof createBot>, calories: number, protein: number) {
  bot.estimator.willReturn(estimateOf("Lunch", calories, protein));
  await bot.send({ photo: [{ file_id: "lunch", width: 800, height: 600 }] });
}

/** The budget /suggest passes on for a bot in its current state. */
async function budgetFor(bot: ReturnType<typeof createBot>) {
  bot.estimator.willSuggest(menu);
  await bot.send({ text: "/suggest bastard burgers" });
  return bot.estimator.suggestions.at(-1)!.budget;
}

describe("/suggest", () => {
  it.each(["/suggest bastard burgers", "/suggest@SomeBot bastard burgers"])(
    "looks up the restaurant named in %j once",
    async (text) => {
      const { send, estimator } = createBot();
      estimator.willSuggest(menu);

      await send({ text });

      expect(estimator.suggestions).toEqual([{ restaurant: "bastard burgers", budget: null }]);
    },
  );

  it("sends the typing indicator", async () => {
    const { send, estimator, telegram } = createBot();
    estimator.willSuggest(menu);

    await send({ text: "/suggest bastard burgers" });

    expect(telegram.actions).toEqual([OWNER]);
  });

  it("answers the bare command with the usage line without looking anything up", async () => {
    const { send, estimator, telegram } = createBot();

    await send({ text: "/suggest" });

    expect(telegram.sent.map((m) => m.text)).toEqual([USAGE]);
    expect(estimator.suggestions).toEqual([]);
  });

  it("replies to the owner's message with the options for the budget", async () => {
    const { send, estimator, telegram } = createBot();
    await send({ text: "/goal 1950 150" });
    estimator.willSuggest(menu);

    await send({ text: "/suggest bastard burgers" });

    expect(telegram.sent.at(-1)).toMatchObject({ chatId: OWNER, replyTo: 2 });
    expect(telegram.lastText).toBe(
      [
        "Bastard Burgers, for about 650 kcal and 50 g protein:",
        "1. Single cheeseburger, no fries: 520 kcal, 28 g protein, 40 g carbs, 27 g fat. Lean for a burger.",
        "2. Chicken salad: ~450 kcal, ~38 g protein, ~20 g carbs, ~24 g fat. Most protein for the calories.",
        "",
        "~ means estimated.",
        "Send an option's number to log it.",
      ].join("\n"),
    );
  });
});

describe("the /suggest budget", () => {
  async function withTargets() {
    const bot = createBot();
    await bot.send({ text: "/goal 1950 150" });
    return bot;
  }

  it("is the aim for one of three meals when nothing is logged", async () => {
    expect(await budgetFor(await withTargets())).toEqual({ calories: 650, protein_g: 50 });
  });

  it("lowers the calories to what is left today when that is less", async () => {
    const bot = await withTargets();
    await log(bot, 1500, 60);

    expect(await budgetFor(bot)).toEqual({ calories: 450, protein_g: 50 });
  });

  it("is a light meal, with the reason, once the target is passed", async () => {
    const bot = await withTargets();
    await log(bot, 2100, 60);

    expect(await budgetFor(bot)).toEqual({ calories: 300, protein_g: 50 });
    expect(bot.telegram.lastText.split("\n").slice(0, 2)).toEqual([
      "You are 150 kcal over today's target, so these are light.",
      "Bastard Burgers, for about 300 kcal and 50 g protein:",
    ]);
  });

  it("does not claim the target is passed when it only keeps room for a daily meal", async () => {
    const bot = await withTargets();
    await log(bot, 400, 40);
    await bot.send({ text: "/save shake" });
    await bot.send({ text: "/daily shake" });
    bot.estimator.willReturn(estimateOf("Feast", 1650, 80));
    const tomorrow = at("2026-12-22T18:00:00Z");
    await bot.send({ photo: [{ file_id: "f", width: 800, height: 600 }], date: tomorrow });
    bot.estimator.willSuggest(menu);

    await bot.send({ text: "/suggest bastard burgers", date: tomorrow });

    expect(bot.telegram.lastText.split("\n")[0]).toBe(
      "You have 300 kcal left today, and your daily meals still take 400, so these are light.",
    );
  });

  it.each([
    ["protein", "Lunch"],
    ["egg", "Veggie burger"],
    ["oats", "Goats cheese salad"],
    ["tea", "Steak and chips"],
  ])("does not take a daily meal called %s for had because of a corrected %s", async (name, eaten) => {
    const bot = await withTargets();
    await log(bot, 400, 40);
    // Renamed, so that only the saved name could match.
    await bot.send({ text: `/save ${name}` });
    await env.DB.prepare("UPDATE saved_meals SET description = 'Morning thing'").run();
    await bot.send({ text: `/daily ${name}` });
    const tomorrow = at("2026-12-22T17:00:00Z");
    bot.estimator.willReturn(estimateOf(eaten, 600, 30), estimateOf(eaten, 500, 30));
    await bot.send({ photo: [{ file_id: "x", width: 800, height: 600 }], date: tomorrow });
    await bot.send({
      text: "less",
      reply_to_message: bot.replyTo(bot.telegram.sent.at(-1)!.messageId),
      date: tomorrow,
    });
    bot.estimator.willSuggest(menu);

    await bot.send({ text: "/suggest bastard burgers", date: tomorrow });

    // 1,950 - 500 - 400 kept for the daily meal.
    expect(bot.estimator.suggestions.at(-1)!.budget).toEqual({ calories: 1050, protein_g: 80 });
  });

  it("counts a daily meal that was corrected after logging as had", async () => {
    const bot = await withTargets();
    await log(bot, 400, 40);
    await bot.send({ text: "/save shake" });
    await bot.send({ text: "/daily shake" });
    const tomorrow = at("2026-12-22T17:00:00Z");
    await bot.send({ text: "shake", date: tomorrow });
    bot.estimator.willReturn(estimateOf("With milk", 500, 45));
    await bot.send({
      text: "with milk",
      reply_to_message: bot.replyTo(bot.telegram.sent.at(-1)!.messageId),
      date: tomorrow,
    });
    bot.estimator.willSuggest(menu);

    await bot.send({ text: "/suggest bastard burgers", date: tomorrow });

    expect(bot.estimator.suggestions.at(-1)!.budget).toEqual({ calories: 1450, protein_g: 105 });
  });

  it("is all that is left in the evening, less a daily meal not had yet", async () => {
    const bot = await withTargets();
    await log(bot, 150, 30);
    await bot.send({ text: "/save shake" });
    await bot.send({ text: "/daily shake" });
    const evening = at("2026-12-21T16:00:00Z");
    bot.estimator.willSuggest(menu, menu);

    await bot.send({ text: "/suggest bastard burgers", date: evening });
    expect(bot.estimator.suggestions.at(-1)!.budget).toEqual({ calories: 1800, protein_g: 120 });

    // The next day the shake is still to come.
    await bot.send({ text: "/suggest bastard burgers", date: evening + 24 * 60 * 60 });
    expect(bot.estimator.suggestions.at(-1)!.budget).toEqual({ calories: 1800, protein_g: 120 });
  });

  it("follows /plan and the daily saved meals", async () => {
    const bot = await withTargets();
    await log(bot, 150, 30);
    await bot.send({ text: "/save shake" });
    await bot.send({ text: "/daily shake" });
    await bot.send({ text: "/plan 4" });

    // (1,950 - 150) / 4 and (150 - 30) / 4
    expect(await budgetFor(bot)).toEqual({ calories: 450, protein_g: 30 });
  });
});

describe("/suggest without a menu", () => {
  it.each<[string, Suggestions, string]>([
    ["nothing is found", { ...menu, found: false, options: [], note: "" }, NO_MENU],
    ["nothing is found, despite options", { ...menu, found: false }, NO_MENU],
    ["there are no options", { ...menu, options: [] }, NO_MENU],
    [
      "nothing is found and there is a note",
      { ...menu, found: false, options: [], note: "No such place." },
      `${NO_MENU} No such place.`,
    ],
  ])("says so when %s", async (_label, result, expected) => {
    const { send, estimator, telegram } = createBot();
    estimator.willSuggest(result);

    await send({ text: "/suggest nowhere" });

    expect(telegram.sent).toMatchObject([{ text: expected, replyTo: 1 }]);
  });

  it.each([
    ["web search is off", new EstimateError("search_off"), SEARCH_OFF],
    ["the search times out", new EstimateError("timeout"), FAILED],
    ["something else is thrown", new Error("boom"), FAILED],
  ])("says so when %s", async (_label, failure, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator, telegram } = createBot();
    estimator.willSuggest(failure);

    await expect(send({ text: "/suggest bastard burgers" })).resolves.toBeDefined();

    expect(telegram.sent).toMatchObject([{ text: expected, replyTo: 1 }]);
  });
});

describe("after a /suggest", () => {
  it.each<[string, Suggestions | Error]>([
    ["a menu", menu],
    ["no menu", { ...menu, found: false, options: [] }],
    ["a failure", new EstimateError("timeout")],
  ])("has logged nothing after %s, and logs the next message as usual", async (label, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, estimator } = createBot();
    estimator.willSuggest(result);
    await send({ text: "/suggest bastard burgers" });

    // Always one entry: the options when there is a menu, otherwise an empty marker.
    expect(await rowCounts()).toEqual({ ...NOTHING_STORED, processed_updates: 1, asides: 1 });
    expect((await rows<{ payload_json: string }>("SELECT payload_json FROM asides"))[0]!.payload_json === "null").toBe(
      label !== "a menu",
    );

    estimator.willReturn(estimateOf("Chicken salad", 450, 38));
    await send({ text: "chicken salad" });

    expect(estimator.estimates).toEqual([{ text: "chicken salad" }]);
    expect(estimator.interpretations).toEqual([]);
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("logs what was ordered as a new meal, not as a correction of an earlier one", async () => {
    const bot = createBot();
    await log(bot, 900, 40);
    bot.estimator.willSuggest(menu);
    await bot.send({ text: "/suggest bastard burgers" });
    bot.estimator.willReturn(estimateOf("Chicken salad", 450, 38));

    await bot.send({ text: "chicken salad" });

    expect(bot.estimator.interpretations).toEqual([]);
    expect((await meals()).map((m) => m.description)).toEqual(["Lunch", "Chicken salad"]);
  });

  it("offers messages to the last meal again an hour after the suggestion", async () => {
    const bot = createBot();
    await log(bot, 900, 40);
    bot.estimator.willSuggest(menu);
    await bot.send({ text: "/suggest bastard burgers", date: at("2026-12-21T11:10:00Z") });
    bot.estimator.willReturn(estimateOf("Snack", 300, 10));
    await bot.send({
      photo: [{ file_id: "snack", width: 800, height: 600 }],
      date: at("2026-12-21T12:05:00Z"),
    });
    bot.estimator.willInterpret({ target: "new_meal", estimate: estimateOf("Tea", 2, 0) });

    // 13:15 Stockholm time: over an hour after the suggestion, ten minutes after the snack.
    await bot.send({ text: "tea", date: at("2026-12-21T12:15:00Z") });

    expect(bot.estimator.interpretations).toHaveLength(1);
  });
});

describe("/suggest from others", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram, estimator } = createBot();

    await send({ ...who, text: "/suggest x" });

    expect(telegram.sent).toEqual([]);
    expect(telegram.actions).toEqual([]);
    expect(estimator.suggestions).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});
