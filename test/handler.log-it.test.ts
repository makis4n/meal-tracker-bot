import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { insertAside } from "../src/db";
import { EstimateError, type MealEstimate } from "../src/estimate";
import type { Suggestions } from "../src/suggest";
import {
  at,
  createBot,
  estimateOf,
  links,
  meals,
  NOON,
  notAMeal,
  OWNER,
  rowCounts,
  rows,
  STRANGER,
} from "./helpers";

const CHECK_HINT =
  'Send "log it" to log that meal, say what to change in it, or /check another.';
const OPTION_HINT = "To log one of these, send its number.";
const WHICH = "Which one? Send its number.";
const ALREADY = "That one is already logged.";
const NOTHING = "Nothing to log. Describe what you ate, or /check a meal first.";
const NO_MEAL_TO_CORRECT =
  "That isn't a logged meal. To log something new, send it without replying.";

const photo = [{ file_id: "p1", width: 800, height: 600 }];

const checked: MealEstimate = {
  is_meal: true,
  description: "Chicken and rice",
  items: [
    { name: "Chicken", grams: 150, calories: 247.4, protein_g: 46.26 },
    { name: "Rice", grams: 200, calories: 260.4, protein_g: 5.33 },
  ],
  confidence: "high",
  note: "Oil is a guess.",
  source: "",
};

const option = (name: string, calories: number, protein_g: number, estimated = false) => ({
  name,
  calories,
  protein_g,
  carbs_g: 30,
  fat_g: 20.5,
  carbs_fat_estimated: estimated,
  estimated,
  reason: "Lean.",
});

const menu: Suggestions = {
  found: true,
  restaurant: "Bastard Burgers",
  options: [
    option("Cheeseburger", 520, 28),
    option("Chicken salad", 450, 38, true),
    option("Wrap", 400, 25),
  ],
  note: "",
};

type Bot = ReturnType<typeof createBot>;

/** The id of the bot's latest message. */
const lastId = (bot: Bot) => bot.telegram.sent.at(-1)!.messageId;

/** Run a /check, returning the id of the answer. */
async function check(bot: Bot, estimate: MealEstimate = checked, text = "chicken and rice") {
  bot.estimator.willReturn(estimate);
  await bot.send({ text: `/check ${text}` });
  return lastId(bot);
}

/** Run a /suggest, returning the id of the answer. */
async function suggest(bot: Bot, result: Suggestions = menu) {
  bot.estimator.willSuggest(result);
  await bot.send({ text: "/suggest bastard burgers" });
  return lastId(bot);
}

/** How often each kind of model call was made, and the typing indicator sent. */
const calls = (bot: Bot) => ({
  estimates: bot.estimator.estimates.length,
  interpretations: bot.estimator.interpretations.length,
  revisions: bot.estimator.revisions.length,
  routings: bot.estimator.routings.length,
  suggestions: bot.estimator.suggestions.length,
  recipes: bot.estimator.recipes.length,
  typing: bot.telegram.actions.length,
});

const descriptions = async () => (await meals()).map((m) => m.description);

describe('"log it" after /check', () => {
  it("logs exactly what was checked, dated by the log message, without a model call", async () => {
    const bot = createBot();
    // 03:50 on the 22nd in Stockholm, which still counts as the 21st.
    bot.estimator.willReturn(checked);
    await bot.send({ text: "/check chicken and rice", date: at("2026-12-22T02:50:00Z") });
    const answer = lastId(bot);
    const before = calls(bot);
    // 04:10.
    const date = at("2026-12-22T03:10:00Z");

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(answer), date });

    const logged = await meals();
    expect(logged).toMatchObject([
      {
        chat_id: OWNER,
        local_date: "2026-12-22",
        logged_at: date,
        source: "text",
        user_text: "chicken and rice",
        description: "Chicken and rice",
        calories: 508,
        protein_g: 51.6,
        confidence: "high",
        note: "Oil is a guess.",
        source_url: null,
      },
    ]);
    expect(JSON.parse(logged[0]!.items_json)).toEqual(checked.items);
    expect(bot.telegram.sent.at(-1)).toMatchObject({ replyTo: 2 });
    expect(bot.telegram.lastText).toBe(
      [
        "Chicken and rice: 508 kcal, 51.6 g protein",
        "• Chicken, 150 g: 247 kcal, 46.3 g P",
        "• Rice, 200 g: 260 kcal, 5.3 g P",
        "Confidence: high. Oil is a guess.",
        "",
        "Today: 508 kcal · 51.6 g protein",
        "Reply to correct it.",
      ].join("\n"),
    );
    expect(await links()).toEqual([
      { message_id: 2, meal_id: logged[0]!.id },
      { message_id: lastId(bot), meal_id: logged[0]!.id },
    ]);
    expect(calls(bot)).toEqual(before);
  });

  it("keeps the page the checked figures came from", async () => {
    const bot = createBot();
    await check(bot, { ...checked, source: "https://example.com/menu" });

    await bot.send({ text: "log it" });

    expect(await meals()).toMatchObject([{ source_url: "https://example.com/menu" }]);
  });

  it("works as a reply to the /check message", async () => {
    const bot = createBot();
    await check(bot);

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(1) });

    expect(await descriptions()).toEqual(["Chicken and rice"]);
  });

  it("works as a plain message", async () => {
    const bot = createBot();
    await check(bot);
    const before = calls(bot);

    await bot.send({ text: "log it" });

    expect(await descriptions()).toEqual(["Chicken and rice"]);
    expect(calls(bot)).toEqual(before);
  });

  it.each(["log", "log it", "Log it.", "log this", "log that", "add it", "ate it", "I ate it!", '"log it"'])(
    "accepts %j",
    async (text) => {
      const bot = createBot();
      const answer = await check(bot);

      await bot.send({ text, reply_to_message: bot.replyTo(answer) });

      expect(await descriptions()).toEqual(["Chicken and rice"]);
    },
  );

  it.each(["log it please", "yes", "logs", "2", "no fries"])(
    "answers a reply of %j that changes nothing with the hint, and logs nothing",
    async (text) => {
      const bot = createBot();
      const answer = await check(bot);
      const before = { rows: await rowCounts() };
      bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });

      await bot.send({ text, reply_to_message: bot.replyTo(answer) });

      expect(bot.telegram.lastText).toBe(CHECK_HINT);
      expect(bot.estimator.interpretations).toMatchObject([{ text, checked: true }]);
      expect(await rowCounts()).toEqual({
        ...before.rows,
        processed_updates: before.rows.processed_updates! + 1,
      });
    },
  );

  it.each(["log it please", "yes", "logs"])(
    "treats a plain %j as an ordinary message",
    async (text) => {
      const bot = createBot();
      await check(bot);
      bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });

      await bot.send({ text });

      expect(bot.estimator.interpretations.at(-1)).toMatchObject({ text, checked: true });
      expect(await meals()).toEqual([]);
    },
  );

  it.each([
    ["a reply", true],
    ["a plain message", false],
  ])('says a second "log it" sent as %s is already logged', async (_label, asReply) => {
    const bot = createBot();
    const answer = await check(bot);
    await bot.send({ text: "log it" });
    const before = calls(bot);

    await bot.send({
      text: "log it",
      ...(asReply ? { reply_to_message: bot.replyTo(answer) } : {}),
    });

    expect(bot.telegram.lastText).toBe(ALREADY);
    expect(await meals()).toHaveLength(1);
    expect(calls(bot)).toEqual(before);
  });

  it("still says already logged after the logged meal is undone", async () => {
    const bot = createBot();
    await check(bot);
    await bot.send({ text: "log it" });
    await bot.send({ text: "/undo" });

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe(ALREADY);
    expect(await meals()).toEqual([]);
  });

  it("does not log a second copy when the confirmation fails to send", async () => {
    const bot = createBot();
    await check(bot);
    bot.telegram.sendError = new Error("down");
    await expect(bot.send({ text: "log it" })).rejects.toThrow("down");
    bot.telegram.sendError = null;

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe(ALREADY);
    expect(await meals()).toHaveLength(1);
  });

  it.each([
    ["no words", "/check", null],
    ["words", "/check with extra sauce", "with extra sauce"],
  ])("logs a checked photo with %s as a photo", async (_label, caption, userText) => {
    const bot = createBot();
    bot.estimator.willReturn(checked);
    await bot.send({ caption, photo });

    await bot.send({ text: "log it" });

    expect(await meals()).toMatchObject([{ source: "photo", user_text: userText }]);
  });

  it("clears the aside, so the next plain message is offered as a correction", async () => {
    const bot = createBot();
    await check(bot);
    await bot.send({ text: "log it" });
    bot.estimator.willInterpret({ target: "previous_meal", estimate: estimateOf("More", 600, 50) });

    await bot.send({ text: "it was a big one" });

    expect(bot.estimator.interpretations).toMatchObject([
      { text: "it was a big one", previous: { description: "Chicken and rice" } },
    ]);
  });

  it("leaves the logged meal correctable by replying to its reply", async () => {
    const bot = createBot();
    await check(bot);
    await bot.send({ text: "log it" });
    bot.estimator.willReturn(estimateOf("Less rice", 400, 48));

    await bot.send({ text: "less rice", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(bot.estimator.revisions).toMatchObject([
      {
        correction: "less rice",
        previous: {
          description: "Chicken and rice",
          items: checked.items,
          confidence: "high",
          note: "Oil is a guess.",
        },
      },
    ]);
    expect(await descriptions()).toEqual(["Less rice"]);
  });
});

describe('"log it" with nothing to log', () => {
  it("says so when nothing was checked, without offering it as a correction", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Lunch", 900, 40));
    await bot.send({ photo });
    const before = calls(bot);

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe(NOTHING);
    expect(calls(bot)).toEqual(before);
    expect(await meals()).toHaveLength(1);
  });

  it.each([
    ["found no meal", notAMeal],
    ["failed", new EstimateError("timeout")],
  ])("says so after a check that %s", async (_label, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willReturn(result);
    await bot.send({ text: "/check the weather" });
    const before = calls(bot);

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe(NOTHING);
    expect(calls(bot)).toEqual(before);
    // One entry with nothing in it, so that "log it" cannot reach back to an earlier command.
    expect(await rows("SELECT payload_json FROM asides")).toEqual([{ payload_json: "null" }]);
  });

  it("accepts a plain message exactly an hour after the check", async () => {
    const bot = createBot();
    await check(bot);

    await bot.send({ text: "log it", date: NOON + 3600 });

    expect(await meals()).toHaveLength(1);
  });

  it("refuses a plain message more than an hour after the check", async () => {
    const bot = createBot();
    await check(bot);
    const before = calls(bot);

    await bot.send({ text: "log it", date: NOON + 3601 });

    expect(bot.telegram.lastText).toBe(NOTHING);
    expect(await meals()).toEqual([]);
    expect(calls(bot)).toEqual(before);
  });

  it("still accepts a reply to the check days later", async () => {
    const bot = createBot();
    const answer = await check(bot);

    await bot.send({
      text: "log it",
      reply_to_message: bot.replyTo(answer),
      date: at("2026-12-23T11:00:00Z"),
    });

    expect(await meals()).toMatchObject([{ local_date: "2026-12-23" }]);
  });
});

describe("choosing a suggested option", () => {
  it.each([
    ["a published figure", 1, "Cheeseburger", 520, 28, "high", "From Bastard Burgers."],
    ["an estimate", 2, "Chicken salad", 450, 38, "low", "From Bastard Burgers. Estimated figures."],
  ])(
    "logs %s without a weight or a model call",
    async (_label, number, name, calories, protein_g, confidence, note) => {
      const bot = createBot();
      const answer = await suggest(bot);
      const before = calls(bot);
      const date = at("2026-12-22T11:00:00Z");

      await bot.send({ text: `${number}`, reply_to_message: bot.replyTo(answer), date });

      const logged = await meals();
      expect(logged).toMatchObject([
        {
          description: name,
          calories,
          protein_g,
          carbs_g: 30,
          fat_g: 20.5,
          confidence,
          note,
          source: "text",
          user_text: `${number}`,
          local_date: "2026-12-22",
          logged_at: date,
        },
      ]);
      expect(JSON.parse(logged[0]!.items_json)).toEqual([
        { name, grams: 0, calories, protein_g, carbs_g: 30, fat_g: 20.5 },
      ]);
      expect(bot.telegram.sent.at(-1)).toMatchObject({ replyTo: 2 });
      expect(bot.telegram.lastText).toBe(
        [
          `${name}: ${calories} kcal, ${protein_g} g protein, 30 g carbs, 20.5 g fat`,
          `• ${name}: ${calories} kcal, ${protein_g} g P, 30 g C, 20.5 g F`,
          `Confidence: ${confidence}. ${note}`,
          "",
          `Today: ${calories} kcal · ${protein_g} g protein · 30 g carbs · 20.5 g fat`,
          "Reply to correct it.",
        ].join("\n"),
      );
      expect(await links()).toEqual([
        { message_id: 2, meal_id: logged[0]!.id },
        { message_id: lastId(bot), meal_id: logged[0]!.id },
      ]);
      expect(calls(bot)).toEqual(before);
    },
  );

  it("works as a reply to the /suggest message", async () => {
    const bot = createBot();
    await suggest(bot);

    await bot.send({ text: "2", reply_to_message: bot.replyTo(1) });

    expect(await descriptions()).toEqual(["Chicken salad"]);
  });

  it.each(["2", "log 2", "Log option 2", "option 2."])("accepts a reply of %j", async (text) => {
    const bot = createBot();
    const answer = await suggest(bot);

    await bot.send({ text, reply_to_message: bot.replyTo(answer) });

    expect(await descriptions()).toEqual(["Chicken salad"]);
  });

  it.each(["log 2", "log option 2", "option 2"])("accepts a plain %j", async (text) => {
    const bot = createBot();
    await suggest(bot);
    const before = calls(bot);

    await bot.send({ text });

    expect(await meals()).toMatchObject([{ description: "Chicken salad", user_text: text }]);
    expect(calls(bot)).toEqual(before);
  });

  it("takes a plain bare number as an option right after the suggestions", async () => {
    const bot = createBot();
    await suggest(bot);
    const before = calls(bot);

    await bot.send({ text: "2" });

    expect(await meals()).toMatchObject([{ description: "Chicken salad", user_text: "2" }]);
    expect(calls(bot)).toEqual(before);
  });

  /** Two saved meals, numbered 1 (shake) and 2 (oats), then the suggestions. */
  async function savedThenSuggested() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Shake", 150, 30), estimateOf("Oats", 300, 10));
    await bot.send({ photo });
    await bot.send({ text: "/save shake" });
    await bot.send({ photo });
    await bot.send({ text: "/save oats" });
    await suggest(bot);
    return bot;
  }

  it("prefers the option to a saved meal with the same number right after the suggestions", async () => {
    const bot = await savedThenSuggested();

    await bot.send({ text: "2" });

    expect(await descriptions()).toEqual(["Shake", "Oats", "Chicken salad"]);
  });

  it("goes back to saved meals once an option is logged", async () => {
    const bot = await savedThenSuggested();
    await bot.send({ text: "2" });

    await bot.send({ text: "2" });

    expect(await descriptions()).toEqual(["Shake", "Oats", "Chicken salad", "Oats"]);
  });

  it("takes a plain bare number as a saved meal an hour after the suggestions", async () => {
    const bot = await savedThenSuggested();

    await bot.send({ text: "2", date: NOON + 3601 });

    expect(await descriptions()).toEqual(["Shake", "Oats", "Oats"]);
  });

  it("takes a plain bare number as a saved meal after a check, which has no options", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Shake", 150, 30));
    await bot.send({ photo });
    await bot.send({ text: "/save shake" });
    await check(bot);

    await bot.send({ text: "1" });

    expect(await descriptions()).toEqual(["Shake", "Shake"]);
  });

  it("says so for a plain number that is not one of the options", async () => {
    const bot = createBot();
    await suggest(bot);

    await bot.send({ text: "5" });

    expect(bot.telegram.lastText).toBe("There is no option 5. Send a number from 1 to 3.");
    expect(await meals()).toEqual([]);
  });

  it.each(["5", "log 5"])("refuses %j when three options were shown", async (text) => {
    const bot = createBot();
    const answer = await suggest(bot);

    await bot.send({ text, reply_to_message: bot.replyTo(answer) });

    expect(bot.telegram.lastText).toBe("There is no option 5. Send a number from 1 to 3.");
    expect(await meals()).toEqual([]);
  });

  it("refuses a plain number outside the list", async () => {
    const bot = createBot();
    await suggest(bot);

    await bot.send({ text: "log 5" });

    expect(bot.telegram.lastText).toBe("There is no option 5. Send a number from 1 to 3.");
    expect(await meals()).toEqual([]);
  });

  it("names the only option when there is one", async () => {
    const bot = createBot();
    const answer = await suggest(bot, { ...menu, options: menu.options.slice(0, 1) });

    await bot.send({ text: "2", reply_to_message: bot.replyTo(answer) });

    expect(bot.telegram.lastText).toBe("There is no option 2. The only option is 1.");
    expect(await meals()).toEqual([]);
  });

  it("refuses an option that was returned but not shown", async () => {
    const bot = createBot();
    const six = [1, 2, 3, 4, 5, 6].map((n) => option(`Dish ${n}`, 400, 20));
    const answer = await suggest(bot, { ...menu, options: six });

    await bot.send({ text: "5", reply_to_message: bot.replyTo(answer) });

    expect(bot.telegram.lastText).toBe("There is no option 5. Send a number from 1 to 4.");
    expect(await meals()).toEqual([]);
  });

  it.each(["0", "10", "the salad", "2 please"])(
    "answers a reply of %j with the hint",
    async (text) => {
      const bot = createBot();
      const answer = await suggest(bot);
      const before = calls(bot);

      await bot.send({ text, reply_to_message: bot.replyTo(answer) });

      expect(bot.telegram.lastText).toBe(OPTION_HINT);
      expect(await meals()).toEqual([]);
      expect(calls(bot)).toEqual(before);
    },
  );

  it.each([
    ["a reply", true],
    ["a plain message", false],
  ])('asks which one when "log it" is sent as %s', async (_label, asReply) => {
    const bot = createBot();
    const answer = await suggest(bot);
    const before = calls(bot);

    await bot.send({
      text: "log it",
      ...(asReply ? { reply_to_message: bot.replyTo(answer) } : {}),
    });

    expect(bot.telegram.lastText).toBe(WHICH);
    expect(await meals()).toEqual([]);
    expect(calls(bot)).toEqual(before);
  });

  it("logs an option again each time it is chosen", async () => {
    const bot = createBot();
    const answer = await suggest(bot);

    await bot.send({ text: "2", reply_to_message: bot.replyTo(answer) });
    await bot.send({ text: "log 2" });

    expect(await descriptions()).toEqual(["Chicken salad", "Chicken salad"]);
  });

  it.each<[string, Suggestions | Error]>([
    ["found no menu", { ...menu, found: false, options: [] }],
    ["failed", new EstimateError("timeout")],
  ])("has nothing to choose from after a suggestion that %s", async (_label, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willSuggest(result);
    await bot.send({ text: "/suggest nowhere" });
    bot.estimator.willReturn(notAMeal);

    await bot.send({ text: "log 1" });

    expect(bot.estimator.estimates).toEqual([{ text: "log 1" }]);
    // One entry with nothing in it, so that "log it" cannot reach back to an earlier command.
    expect(await rows("SELECT payload_json FROM asides")).toEqual([{ payload_json: "null" }]);

    await bot.send({ text: "1", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(bot.telegram.lastText).toBe(NO_MEAL_TO_CORRECT);
    expect(await meals()).toEqual([]);
  });
});

describe("with more than one check or suggestion", () => {
  const burger = estimateOf("Burger", 650, 45);
  const salad = estimateOf("Salad", 300, 20);

  it('logs the latest check for a plain "log it"', async () => {
    const bot = createBot();
    await check(bot, burger);
    await check(bot, salad);

    await bot.send({ text: "log it" });

    expect(await descriptions()).toEqual(["Salad"]);
  });

  it('asks which one for "log it" when a suggestion came after the check', async () => {
    const bot = createBot();
    await check(bot, burger);
    await suggest(bot);

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe(WHICH);
    expect(await meals()).toEqual([]);
  });

  it("treats a plain number choice as ordinary text when a check came after the suggestion", async () => {
    const bot = createBot();
    await suggest(bot);
    await check(bot, burger);
    bot.estimator.willInterpret({ target: "new_meal", estimate: notAMeal });

    await bot.send({ text: "log 2" });

    expect(bot.estimator.interpretations.at(-1)).toMatchObject({ text: "log 2", checked: true });
    expect(await meals()).toEqual([]);

    await bot.send({ text: "log it" });

    expect(await descriptions()).toEqual(["Burger"]);
  });

  it("logs the check that was replied to, not the latest one", async () => {
    const bot = createBot();
    const first = await check(bot, burger);
    await check(bot, salad);

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(first) });

    expect(await descriptions()).toEqual(["Burger"]);
  });

  it("takes the option from the suggestion that was replied to", async () => {
    const bot = createBot();
    const answer = await suggest(bot);
    await check(bot, burger);

    await bot.send({ text: "1", reply_to_message: bot.replyTo(answer) });

    expect(await descriptions()).toEqual(["Cheeseburger"]);
  });
});

const payload = JSON.stringify({ estimate: checked, source: "text", user_text: "x" });

/** Store a check directly, answered by message 500 to request 499. */
const seed = (chatId: number, payloadJson = payload) =>
  insertAside(env.DB, {
    chat_id: chatId,
    request_message_id: 499,
    reply_message_id: 500,
    created_at: NOON,
    kind: "check",
    payload_json: payloadJson,
  });

describe("asides that cannot be used", () => {
  it.each([
    ["a reply to it", true, NOTHING],
    ["a plain message", false, NOTHING],
  ])("ignores another chat's check for %s", async (_label, asReply, expected) => {
    const bot = createBot();
    await seed(STRANGER);

    await bot.send({ text: "log it", ...(asReply ? { reply_to_message: bot.replyTo(500) } : {}) });

    expect(bot.telegram.lastText).toBe(expected);
    expect(await meals()).toEqual([]);
  });

  it.each([
    ["is not JSON", "not json"],
    ["has the wrong shape", '{"estimate":1}'],
  ])("treats a payload that %s as no aside", async (_label, json) => {
    const bot = createBot();
    await seed(OWNER, json);

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(500) });
    await bot.send({ text: "log it" });

    expect(bot.telegram.sent.map((m) => m.text)).toEqual([NOTHING, NOTHING]);
    expect(await meals()).toEqual([]);
  });
});

describe('"log it" from others', () => {
  const stranger = { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } };
  const group = { chat: { id: -100, type: "group" } };

  it.each([
    ["another user", stranger],
    ["the owner in a group chat", group],
  ])("silently ignores %s", async (_label, who) => {
    const bot = createBot();
    // Something that would be logged if the sender were let through.
    await seed(who.chat.id);
    const before = await rowCounts();

    await bot.send({ ...who, text: "log it" });
    await bot.send({ ...who, text: "log 2" });
    await bot.send({
      ...who,
      text: "log it",
      reply_to_message: { message_id: 500, chat: who.chat, date: NOON },
    });

    expect(bot.telegram.sent).toEqual([]);
    expect(await rowCounts()).toEqual(before);
  });
});

// Surprising behaviour, left for the owner to decide. Each test states what one would expect.
describe("dead ends and wrong targets", () => {
  it('accepts a number sent as a reply to "Which one?"', async () => {
    const bot = createBot();
    await suggest(bot);
    await bot.send({ text: "log it" });

    await bot.send({ text: "2", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(await descriptions()).toEqual(["Chicken salad"]);
  });

  it("does not log an earlier check after a later check failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await check(bot);
    bot.estimator.willReturn(new EstimateError("timeout"));
    await bot.send({ text: "/check burger" });

    await bot.send({ text: "log it" });

    expect(await meals()).toEqual([]);
    expect(bot.telegram.lastText).toBe(
      "Nothing to log. Describe what you ate, or /check a meal first.",
    );
  });

  it("does not log an earlier check after a later suggestion found no menu", async () => {
    const bot = createBot();
    await check(bot);
    bot.estimator.willSuggest({ found: false, restaurant: "", options: [], note: "" });
    await bot.send({ text: "/suggest nowhere" });

    await bot.send({ text: "log it" });

    expect(await meals()).toEqual([]);
  });

  it("still knows a check is logged after other meals were logged since", async () => {
    const bot = createBot();
    await check(bot);
    await bot.send({ text: "log it" });
    bot.estimator.willReturn(estimateOf("Apple", 80, 0));
    await bot.send({ photo: [{ file_id: "apple", width: 800, height: 600 }] });

    await bot.send({ text: "log it" });

    expect(bot.telegram.lastText).toBe("That one is already logged.");
    expect(await meals()).toHaveLength(2);
  });

  it('does not send "log it" to the model as a correction of the logged meal', async () => {
    const bot = createBot();
    await check(bot);
    await bot.send({ text: "log it" });
    bot.estimator.willReturn(checked);

    await bot.send({ text: "log it", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(bot.estimator.revisions).toEqual([]);
    expect(bot.telegram.lastText).toBe("That one is already logged.");
    expect(await meals()).toHaveLength(1);
  });

  it.each([
    ["the out-of-range answer", "9"],
    ["the reply-with-a-number hint", "maybe"],
  ])("accepts a number sent as a reply to %s", async (_label, first) => {
    const bot = createBot();
    const suggestionsId = await suggest(bot);
    await bot.send({ text: first, reply_to_message: bot.replyTo(suggestionsId) });

    await bot.send({ text: "1", reply_to_message: bot.replyTo(lastId(bot)) });

    expect(await meals()).toHaveLength(1);
  });
});
