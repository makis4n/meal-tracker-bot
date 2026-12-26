import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { insertMeal, setSummaryTime } from "../src/db";
import { createEstimator } from "../src/estimate";
import type { TelegramMessage } from "../src/telegram";
import { handleUpdate } from "../src/handler";
import { at, createBot, estimateOf, meals, NOON, OWNER, rows, STRANGER, withRemember } from "./helpers";
import { stubFetch } from "./network";

type Bot = ReturnType<typeof createBot>;
const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const photo = [{ file_id: "p", width: 800, height: 600 }];
const pizza = (days_ago?: number) => ({
  ...estimateOf("Pizza", 1100, 45),
  ...(days_ago === undefined ? {} : { days_ago }),
});
const dates = async () => (await meals()).map((m) => m.local_date);

describe("a meal of another day", () => {
  it("is logged for the day that was named, and counted there", async () => {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Lunch", 500, 30), pizza(1));
    await bot.send({ photo, date: NOON - DAY });

    await bot.send({ text: "forgot to log yesterday: pizza" });

    expect(bot.estimator.sentAts.at(-1)).toBe("Monday 21 December 2026 at 12:00");
    expect(await dates()).toEqual(["2026-12-20", "2026-12-20"]);
    const lines = bot.telegram.lastText.split("\n");
    expect(lines[0]).toBe("Logged for Sun 20 Dec.");
    expect(lines).toContain("Sun 20 Dec: 1,600 kcal · 75 g protein");
  });

  it.each([
    ["no day", undefined, "2026-12-21"],
    ["today", 0, "2026-12-21"],
    ["three days ago", 3, "2026-12-18"],
  ])("goes by the message when it names %s", async (_label, daysAgo, date) => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(daysAgo));

    await bot.send({ text: "pizza" });

    expect(await dates()).toEqual([date]);
    expect(bot.telegram.lastText.startsWith("Logged for")).toBe(date !== "2026-12-21");
  });

  it("counts yesterday from the calendar just after midnight", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(1), pizza());
    const halfPastMidnight = at("2026-12-20T23:30:00Z");

    await bot.send({ text: "pizza yesterday", date: halfPastMidnight });
    await bot.send({ photo, date: halfPastMidnight });

    expect(await dates()).toEqual(["2026-12-20", "2026-12-20"]);
  });

  it("can be moved there by a reply, and /undo moves it back", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(), pizza(1));
    await bot.send({ photo });

    await bot.send({ text: "that was yesterday", reply_to_message: bot.replyTo(1000), date: NOON + 60 });

    expect(await dates()).toEqual(["2026-12-20"]);
    expect(bot.telegram.lastText).toContain("Sun 20 Dec: 1,100 kcal");
    expect(bot.telegram.lastText).not.toContain("Logged for");

    await bot.send({ text: "/undo", date: NOON + 120 });
    expect(await dates()).toEqual(["2026-12-21"]);
  });

  it("can be moved to today when it was sent today", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(1), pizza(0));
    await bot.send({ text: "leftover pizza from yesterday" });

    await bot.send({ text: "no, I ate it today", reply_to_message: bot.replyTo(1000) });

    expect(await dates()).toEqual(["2026-12-21"]);
  });

  it("takes its day from the caption of a later photo of an album", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(), pizza(1));

    await bot.send({ photo, media_group_id: "g" });
    await bot.send({ photo, media_group_id: "g", caption: "yesterday's pizza" });

    expect(await dates()).toEqual(["2026-12-20"]);
    expect(bot.telegram.lastText).toContain("Sun 20 Dec: 1,100 kcal");
  });

  it("is named to the model when the next message may add to it", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(1));
    await bot.send({ text: "yesterday: pizza" });
    bot.estimator.willInterpret({
      target: "new_meal",
      estimate: { ...estimateOf("Two beers", 300, 2), days_ago: 1 },
    });

    await bot.send({ text: "and two beers", date: NOON + 60 });

    expect(bot.estimator.interpretations).toMatchObject([{ day: "Sun 20 Dec" }]);
    expect(await dates()).toEqual(["2026-12-20", "2026-12-20"]);
  });

  it("stays on its day through a correction that says today", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(), pizza(0));
    await bot.send({ photo, date: NOON - DAY });

    await bot.send({ text: "half of it", reply_to_message: bot.replyTo(1000) });

    expect(await dates()).toEqual(["2026-12-20"]);
  });
});

describe("/yesterday", () => {
  async function withTwoDays() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Eggs", 300, 20), pizza(), estimateOf("Lunch", 500, 30));
    await bot.send({ photo, date: NOON - DAY });
    await bot.send({ photo, date: NOON - DAY + HOUR });
    await bot.send({ photo });
    return bot;
  }

  it("lists the meals and totals of the day before", async () => {
    const bot = await withTwoDays();

    await bot.send({ text: "/yesterday" });

    expect(bot.telegram.lastText).toBe(
      [
        "1. Eggs: 300 kcal, 20 g protein",
        "2. Pizza: 1,100 kcal, 45 g protein",
        "",
        "Yesterday: 1,400 kcal · 65 g protein",
        "/undo yesterday 1 removes number 1.",
        'Forgot something? Send it with the day: "yesterday: pizza".',
      ].join("\n"),
    );
  });

  it("says so when nothing was logged", async () => {
    const bot = createBot();

    await bot.send({ text: "/yesterday" });

    expect(bot.telegram.lastText).toBe(
      'Nothing logged yesterday.\n\nYesterday: 0 kcal · 0 g protein · 0 g carbs · 0 g fat\nForgot something? Send it with the day: "yesterday: pizza".',
    );
  });

  it("gives no tip after midnight, when yesterday in a message is another day", async () => {
    const bot = createBot();

    await bot.send({ text: "/yesterday", date: at("2026-12-22T00:30:00Z") });

    expect(bot.telegram.lastText).toContain("Nothing logged yesterday.");
    expect(bot.telegram.lastText).not.toContain("Forgot something?");
  });

  it("has its meals removed by /undo yesterday and a number", async () => {
    const bot = await withTwoDays();

    await bot.send({ text: "/undo yesterday 1" });

    expect(bot.telegram.lastText).toContain("Removed: Eggs");
    expect(bot.telegram.lastText).toContain("1. Pizza: 1,100 kcal, 45 g protein");
    expect((await meals()).map((m) => m.description)).toEqual(["Pizza", "Lunch"]);

    await bot.send({ text: "/undo yesterday 5" });
    expect(bot.telegram.lastText).toBe("No meal number 5 yesterday. Send /yesterday for the list.");
    await bot.send({ text: "/undo yesterday" });
    expect(bot.telegram.lastText).toMatch(/^Usage: \/undo/);
    expect(await meals()).toHaveLength(2);
  });
});

describe("the weight trend", () => {
  async function weighFor(bot: Bot, days: number) {
    for (let i = days - 1; i >= 0; i--) {
      await bot.send({ text: `/weight ${81 + i * 0.1}`, date: NOON - i * DAY });
    }
  }
  const TREND = "Weight, 7-day average: 81.3 kg, down 0.7 kg from the week before.";

  it("follows a weigh-in, the latest weight and the week", async () => {
    const bot = createBot();
    await weighFor(bot, 14);
    expect(bot.telegram.lastText).toBe(`Weight logged: 81 kg, down 0.1 kg since Sun 20 Dec.\n${TREND}`);

    await bot.send({ text: "/weight" });
    expect(bot.telegram.lastText).toBe(`Latest weight: 81 kg (Mon 21 Dec).\n${TREND}`);

    await bot.send({ text: "/week" });
    expect(bot.telegram.lastText.endsWith(`\n\n${TREND}`)).toBe(true);
  });

  it("counts a weigh-in just after midnight in /week too", async () => {
    const bot = createBot();
    for (const iso of ["2026-12-19T07:00:00Z", "2026-12-20T07:00:00Z", "2026-12-21T23:30:00Z"]) {
      await bot.send({ text: "/weight 82", date: at(iso) });
    }

    await bot.send({ text: "/week", date: at("2026-12-21T23:31:00Z") });

    expect(bot.telegram.lastText).toContain("Weight, 7-day average: 82 kg.");
  });

  it("is exported with the meals, or alone", async () => {
    const bot = createBot();
    await weighFor(bot, 2);

    await bot.send({ text: "/export" });
    expect(bot.telegram.documents).toMatchObject([
      {
        name: "weights-2026-12-20-to-2026-12-21.csv",
        content: "\uFEFFDate,Weight (g)\r\n2026-12-20,81100\r\n2026-12-21,81000\r\n",
      },
    ]);

    bot.estimator.willReturn(pizza());
    await bot.send({ photo });
    bot.telegram.documents = [];
    await bot.send({ text: "/export 1" });
    expect(bot.telegram.documents.map((d) => d.name.split("-")[0])).toEqual(["meals", "days", "weights"]);
  });
});

describe("messages the bot cannot read", () => {
  it.each(["voice", "audio", "video", "video_note"])("are answered: %s", async (kind) => {
    const bot = createBot();

    await bot.send({ [kind]: { file_id: "f" } });

    expect(bot.telegram.lastText).toBe(
      "I can't listen to or watch that. Type what you ate, or send a photo.",
    );
    expect(await meals()).toEqual([]);
  });
});

describe("an edited message", () => {
  const edit = (bot: Bot, fields: Partial<TelegramMessage>, from = OWNER) =>
    handleUpdate(
      {
        update_id: 9000 + Math.floor(Math.random() * 1000),
        edited_message: {
          message_id: 1,
          from: { id: from },
          chat: { id: from, type: "private" },
          date: NOON,
          edit_date: NOON + 300,
          ...fields,
        },
      },
      bot.deps,
    );

  async function withSkyr() {
    const bot = createBot();
    bot.estimator.willReturn(estimateOf("Skyr", 130, 22));
    await bot.send({ text: "200 g skyr" });
    return bot;
  }

  it("corrects the meal it was about, undone by /undo", async () => {
    const bot = await withSkyr();
    bot.estimator.willReturn(estimateOf("Skyr", 195, 33));

    await edit(bot, { text: "300 g skyr" });

    expect(bot.estimator.revisions).toMatchObject([
      {
        correction:
          'I edited my message about this meal. It said: "200 g skyr". It now says: "300 g skyr"',
      },
    ]);
    expect(await meals()).toMatchObject([{ calories: 195, corrected_at: NOON + 300 }]);
    await bot.send({ text: "/undo", date: NOON + 400 });
    expect(await meals()).toMatchObject([{ calories: 130 }]);
  });

  it("follows an edit back to the first text, and ignores the same edit twice", async () => {
    const bot = await withSkyr();
    bot.estimator.willReturn(estimateOf("Skyr", 195, 33), estimateOf("Skyr", 130, 22));

    await edit(bot, { text: "300 g skyr" });
    await edit(bot, { text: "300 g skyr" });
    expect(bot.estimator.revisions).toHaveLength(1);
    await edit(bot, { text: "200 g skyr" });

    expect(bot.estimator.revisions).toHaveLength(2);
    expect(await meals()).toMatchObject([{ calories: 130 }]);
  });

  it("goes by the text of a correction when that is what was edited", async () => {
    const bot = await withSkyr();
    bot.estimator.willReturn(estimateOf("Skyr, banana", 235, 23));
    await bot.send({ text: "add a banana", reply_to_message: bot.replyTo(1000) });

    await edit(bot, { text: "add a banana", message_id: 2 });

    expect(bot.estimator.revisions).toHaveLength(1);
  });

  it("counts yesterday from the day it was sent, not from the edit", async () => {
    const bot = createBot();
    bot.estimator.willReturn(pizza(1), pizza(1));
    await bot.send({ text: "yesterday: pizza" });

    await edit(bot, { text: "yesterday: large pizza", edit_date: NOON + DAY });

    expect(bot.estimator.sentAts).toEqual(Array(2).fill("Monday 21 December 2026 at 12:00"));
    expect(await dates()).toEqual(["2026-12-20"]);
  });

  it("does not call the day it was sent today when it is edited later", async () => {
    const bot = await withSkyr();
    bot.estimator.willReturn(estimateOf("Skyr", 195, 33));

    await edit(bot, { text: "300 g skyr", edit_date: NOON + DAY });

    expect(bot.telegram.lastText).toContain("Mon 21 Dec: 195 kcal");
  });

  it("is not followed for a correction whose earlier text is unknown", async () => {
    const bot = await withSkyr();
    bot.estimator.willReturn(estimateOf("Skyr, banana", 235, 23));
    await bot.send({ text: "add a banana", reply_to_message: bot.replyTo(1000) });
    await env.DB.prepare("UPDATE meal_messages SET text = NULL").run();

    await edit(bot, { text: "add a banana", message_id: 2 });

    expect(bot.telegram.lastText).toMatch(/^I can't follow edits to that message/);
    expect(bot.estimator.revisions).toHaveLength(1);
  });

  it("does nothing when the text is the same", async () => {
    const bot = await withSkyr();
    const sent = bot.telegram.sent.length;

    await edit(bot, { text: "200 g skyr " });

    expect(bot.telegram.sent).toHaveLength(sent);
    expect(bot.estimator.revisions).toEqual([]);
  });

  it.each(["/goal 2200 165", "hello"])("is not followed when no meal came of it: %s", async (text) => {
    const bot = createBot();

    await edit(bot, { text, message_id: 50 });

    expect(bot.telegram.lastText).toBe("I can't follow edits to that message. Send it again as a new one.");
    expect(await rows("SELECT * FROM targets")).toEqual([]);
  });

  it("is ignored from a stranger, as a password try too", async () => {
    const bot = createBot();
    bot.deps.config.accessPassword = "open sesame";

    await edit(bot, { text: "open sesame" }, STRANGER);
    await edit(bot, { text: "/id" }, STRANGER);

    expect(bot.telegram.sent).toEqual([]);
    expect(await rows("SELECT * FROM members")).toEqual([]);
    expect(await rows("SELECT * FROM join_attempts")).toEqual([]);
  });
});

describe("getting started", () => {
  const HINT = "New here? Send /targets first to get your daily targets.";

  it("points to /targets on /start until there are targets, and never on /help", async () => {
    const bot = createBot();

    await bot.send({ text: "/start" });
    expect(bot.telegram.lastText.split("\n")[0]).toBe(HINT);
    await bot.send({ text: "/help" });
    expect(bot.telegram.lastText).not.toContain(HINT);

    await bot.send({ text: "/goal 2200 165" });
    await bot.send({ text: "/start" });
    expect(bot.telegram.lastText).not.toContain(HINT);
  });

  it("asks for a goal that the body note does not state, and takes it alone as the answer", async () => {
    const bot = createBot();
    const body = {
      height_cm: 180,
      weight_kg: 82,
      age: 29,
      sex: "male" as const,
      activity: "moderate" as const,
    };
    bot.estimator.willReadBody({ ...body, goal: "unknown" }, { ...body, goal: "lose" });

    await bot.send({ text: "/memory body 180 cm, 82 kg, 29, male, lift 4x a week" });
    expect(bot.telegram.lastText).toContain("I still need: goal (lose, maintain or gain weight).");
    await bot.send({ text: "get lean" });
    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toContain("Suggested for losing weight: 2,250 kcal");
  });

  it.each([
    ["the weight was logged instead", { weight_kg: 0 }, "goal (lose"],
    ["the age is asked for too", { age: 0 }, "age, goal (lose"],
  ])("takes a goal alone as an answer when %s", async (_label, fields, asked) => {
    const bot = createBot();
    const body = {
      height_cm: 180,
      weight_kg: 82,
      age: 29,
      sex: "male" as const,
      activity: "moderate" as const,
      ...fields,
    };
    await bot.send({ text: "/weight 82" });
    bot.estimator.willReadBody({ ...body, goal: "unknown" }, { ...body, goal: "lose" });
    await bot.send({ text: "/memory body 180 cm, male, lift 4x a week" });
    expect(bot.telegram.lastText).toContain(`I still need: ${asked}`);

    await bot.send({ text: "lose weight" });

    expect(bot.telegram.lastText).toMatch(/^Saved\. Body: .+; lose weight\n/);
    expect(await rows("SELECT body_json FROM memory")).toEqual([
      { body_json: JSON.stringify({ ...body, goal: "lose" }) },
    ]);
  });
});

describe("what the model is told and asked about days", () => {
  const ask = async (days_ago: number, run: (e: ReturnType<typeof createEstimator>) => Promise<unknown>, value?: object) => {
    const calls = stubFetch((url) =>
      url.startsWith("https://api.anthropic.com/v1/messages")
        ? Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "test-model",
            content: [
              {
                type: "text",
                text: JSON.stringify(value ?? withRemember({ ...estimateOf("Pizza", 1100, 45, 120, 48), days_ago })),
              },
            ],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : undefined,
    );
    const estimator = createEstimator({ apiKey: "test", model: "test-model", effort: "high", webSearch: false, timeZone: "Europe/Stockholm" });
    const result = await run(estimator);
    const { messages } = calls[0]!.body as { messages: { content: { text: string }[] }[] };
    return { result, text: messages[0]!.content.at(-1)!.text };
  };
  const NOTES = { food: "", place: "", recipes: "" };

  it("says when the message was sent, last", async () => {
    const { text } = await ask(-1, (e) =>
      e.withMemory(NOTES, "Friday 18 December 2026 at 09:00").estimate({ text: "pizza" }),
    );

    expect(text).toBe(
      "What the user wrote about this meal: pizza\n\nThis message was sent on: Friday 18 December 2026 at 09:00",
    );
  });

  it.each([
    [0, 0],
    [1, 1],
    [30, 30],
    [-1, undefined],
    [31, undefined],
    [1.5, undefined],
  ])("reads days_ago %d as %s", async (given, kept) => {
    const { result } = await ask(given, (e) => e.estimate({ text: "pizza" }));

    expect((result as { days_ago?: number }).days_ago).toBe(kept);
  });

  it("says that a checked meal was not logged", async () => {
    const previous = estimateOf("Burger", 650, 45);
    const { text } = await ask(
      -1,
      (e) => e.interpret({ text: "no fries", previous, minutesAgo: 2, checked: true }),
      withRemember({ target: "new_meal", estimate: { ...estimateOf("Burger", 450, 40, 40, 20) } }),
    );

    expect(text).toContain("The user looked up the numbers of this meal, without logging it, 2 minutes ago:");
    expect(text).toContain('set target to "ate_checked"');
    expect(text).not.toContain("That meal was eaten on");
  });
});

describe("a summary after midnight", () => {
  it.each([
    ["00:30", 30, "2026-12-21T23:30:00Z"],
    // The first run after it comes when the next day has started.
    ["03:57", 237, "2026-12-22T03:00:00Z"],
  ])("at %s is about the day that has just ended", async (_label, minutes, run) => {
    const calls = stubFetch((url) =>
      url.endsWith("/sendMessage") ? Response.json({ ok: true, result: { message_id: 1 } }) : undefined,
    );
    await insertMeal(env.DB, {
      chat_id: OWNER,
      local_date: "2026-12-21",
      logged_at: NOON,
      source: "text",
      description: "Lunch",
      calories: 600,
      protein_g: 30,
      carbs_g: null,
      fat_g: null,
      confidence: "medium",
      note: "",
      items_json: "[]",
      user_text: null,
      source_url: null,
    });
    await setSummaryTime(env.DB, OWNER, minutes, null);
    const ctx = createExecutionContext();

    await worker.scheduled(createScheduledController({ scheduledTime: new Date(run) }), env);
    await waitOnExecutionContext(ctx);

    expect(calls.map((call) => (call.body as { text: string }).text)).toEqual([
      "1. Lunch: 600 kcal, 30 g protein\n\nToday: 600 kcal · 30 g protein",
    ]);
  });
});
