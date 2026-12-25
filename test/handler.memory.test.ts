import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { Body } from "../src/body";
import { EstimateError } from "../src/estimate";
import { at, createBot, NOTHING_STORED, OWNER, rowCounts, rows, STRANGER } from "./helpers";

const NOTHING_SET = [
  "Food: not set",
  "Place: not set",
  "Recipes: not set",
  "Body: not set",
  "",
  'Change one with /memory food, /memory place, /memory recipes or /memory body, followed by the text. Add "clear" to remove it.',
].join("\n");
const MEMORY_USAGE =
  "Usage: /memory food my plates are 27 cm. The sections are food, place, recipes and body.";
const TOO_LONG = "That is too long. Keep it under 800 characters.";
const UNREADABLE = "I couldn't read that into numbers just now. /targets will try again.";
const WEIGHT_USAGE = "Usage: /weight 74.2";
const NO_WEIGHT = "No weight logged. /weight 74.2 logs one.";
const NO_BODY = [
  "Tell me your height, weight, age, sex, how active you are, and whether you want to lose, maintain or gain weight.",
  "For example: 178 cm, 74 kg, 31, male, moderately active, losing weight",
  "Send it as your next message.",
].join("\n");
const READY = "Send /targets for suggested daily targets.";
const NEXT = "Send that as your next message.";
const RETRY = "I couldn't read that just now. Send it again.";
const FULL =
  "That would make your body note too long. Send /memory body with the whole note, in under 800 characters.";
const APPLE = {
  is_meal: true,
  description: "Apple",
  items: [{ name: "Apple", grams: 150, calories: 80, protein_g: 0 }],
  confidence: "high" as const,
  note: "",
  source: "",
};

const BODY_TEXT = "178 cm, 74 kg, 31, male, moderately active";
const body = (fields: Partial<Body> = {}): Body => ({
  height_cm: 178,
  weight_kg: 74,
  age: 31,
  sex: "male",
  activity: "moderate",
  goal: "lose",
  ...fields,
});

type Bot = ReturnType<typeof createBot>;

const memoryRows = () => rows("SELECT * FROM memory ORDER BY chat_id");
const weightRows = () => rows("SELECT * FROM weights ORDER BY local_date");

/** Send `/memory body`, with the estimator reading it as `read`. */
async function setBody(bot: Bot, read: Body | Error, text = BODY_TEXT) {
  bot.estimator.willReadBody(read);
  await bot.send({ text: `/memory body ${text}` });
}

/** Store a body note's JSON as it is, without a model call. */
async function storeBodyJson(json: string) {
  await env.DB.prepare("INSERT INTO memory (chat_id, body, body_json) VALUES (?, 'x', ?)")
    .bind(OWNER, json)
    .run();
}

const weigh = (bot: Bot, kg: string, iso = "2026-12-21T11:00:00Z") =>
  bot.send({ text: `/weight ${kg}`, date: at(iso) });

describe("/memory", () => {
  it("shows the four notes as not set, then how to change them", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/memory" });

    expect(telegram.sent.map((m) => m.text)).toEqual([NOTHING_SET]);
  });

  it("shows each stored note under its label", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory food big plates" });
    await bot.send({ text: "/memory place Stockholm" });
    await bot.send({ text: "/memory recipes no pork" });
    await setBody(bot, body());

    await bot.send({ text: "/memory" });

    expect(bot.telegram.lastText.split("\n").slice(0, 4)).toEqual([
      "Food: big plates",
      "Place: Stockholm",
      "Recipes: no pork",
      `Body: ${BODY_TEXT}`,
    ]);
  });

  it.each([
    ["food", "Food"],
    ["place", "Place"],
    ["recipes", "Recipes"],
  ])("stores the %s note and confirms it without a model call", async (section, label) => {
    const { send, telegram, estimator } = createBot();

    await send({ text: `/memory ${section} my plates are 27 cm` });

    expect(telegram.lastText).toBe(`Saved. ${label}: my plates are 27 cm`);
    expect(await memoryRows()).toMatchObject([
      { chat_id: OWNER, [section]: "my plates are 27 cm" },
    ]);
    expect(estimator.bodyReads).toEqual([]);
    expect(estimator.estimates).toEqual([]);
    expect(telegram.actions).toEqual([]);
  });

  it("takes the section word in any case and keeps the case of the text", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/memory FoOd Big Plates" });

    expect(telegram.lastText).toBe("Saved. Food: Big Plates");
  });

  it("keeps line breaks inside the text", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/memory food plates 27 cm\nbowls 6 dl\n\nlittle oil" });

    expect(telegram.lastText).toBe("Saved. Food: plates 27 cm\nbowls 6 dl\n\nlittle oil");
    expect(await memoryRows()).toMatchObject([{ food: "plates 27 cm\nbowls 6 dl\n\nlittle oil" }]);
  });

  it("leaves the other notes as they were when one is set", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory food a" });
    await bot.send({ text: "/memory place b" });
    await setBody(bot, body());

    await bot.send({ text: "/memory recipes c" });
    await bot.send({ text: "/memory food d" });

    expect(await memoryRows()).toEqual([
      {
        chat_id: OWNER,
        food: "d",
        place: "b",
        recipes: "c",
        body: BODY_TEXT,
        body_json: JSON.stringify(body()),
      },
    ]);
  });

  it.each([
    ["a stored note", "/memory food big plates", "Food: big plates"],
    ["an unset note", "/memory place x", "Food: not set"],
  ])("shows %s when only the section is given", async (_label, before, shown) => {
    const { send, telegram } = createBot();
    await send({ text: before });

    await send({ text: "/memory food" });

    expect(telegram.lastText).toBe(shown);
  });

  it.each([
    ["food", "Food", "clear"],
    ["place", "Place", "CLEAR"],
    ["recipes", "Recipes", "Clear"],
  ])("removes the %s note on %s %s", async (section, label, word) => {
    const { send, telegram } = createBot();
    await send({ text: `/memory ${section} something` });

    await send({ text: `/memory ${section} ${word}` });

    expect(telegram.lastText).toBe(`Cleared. ${label}: not set`);
    expect(await memoryRows()).toMatchObject([{ [section]: null }]);
  });

  it('removes the note on "clear." as typed by a phone keyboard', async () => {
    const { send, telegram } = createBot();
    await send({ text: "/memory food big plates" });

    await send({ text: "/memory food clear." });

    expect(telegram.lastText).toBe("Cleared. Food: not set");
  });

  it("stores a note of exactly 800 characters", async () => {
    const { send, telegram } = createBot();
    const note = "x".repeat(800);

    await send({ text: `/memory food ${note}` });

    expect(telegram.lastText).toBe(`Saved. Food: ${note}`);
    expect(await memoryRows()).toMatchObject([{ food: note }]);
  });

  it.each(["food", "body"])("refuses a %s note of 801 characters and changes nothing", async (section) => {
    const { send, telegram, estimator } = createBot();
    await send({ text: "/memory food old" });
    const before = await memoryRows();

    await send({ text: `/memory ${section} ${"x".repeat(801)}` });

    expect(telegram.lastText).toBe(TOO_LONG);
    expect(await memoryRows()).toEqual(before);
    expect(estimator.bodyReads).toEqual([]);
  });

  it("answers an unknown section with the usage and stores nothing", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/memory hobbies x" });

    expect(telegram.lastText).toBe(MEMORY_USAGE);
    expect(await rowCounts()).toMatchObject({ memory: 0 });
  });
});

describe("/memory body", () => {
  it("stores the text and the numbers read from it, after one call with that text", async () => {
    const bot = createBot();

    await setBody(bot, body());

    expect(bot.estimator.bodyReads).toEqual([BODY_TEXT]);
    expect(bot.telegram.actions).toEqual([OWNER]);
    expect(bot.telegram.lastText).toBe(`Saved. Body: ${BODY_TEXT}\n${READY}`);
    expect(await memoryRows()).toMatchObject([
      { body: BODY_TEXT, body_json: JSON.stringify(body()) },
    ]);
  });

  it.each<[string, Partial<Body>, string]>([
    ["height", { height_cm: 0 }, "height"],
    ["weight", { weight_kg: 0 }, "weight"],
    ["height and age", { height_cm: 0, age: 0 }, "height, age"],
    [
      "everything",
      { height_cm: 0, weight_kg: 0, age: 0, sex: "unknown", activity: "unknown" },
      "height, weight, age, sex, activity level",
    ],
  ])("says what /targets still needs when the note lacks %s", async (_label, fields, list) => {
    const bot = createBot();

    await setBody(bot, body(fields), "something");

    expect(bot.telegram.lastText).toBe(
      `Saved. Body: something\nFor /targets I still need: ${list}. ${NEXT}`,
    );
  });

  it("counts a logged weight as having a weight", async () => {
    const bot = createBot();
    await weigh(bot, "74.2");

    await setBody(bot, body({ weight_kg: 0 }));

    expect(bot.telegram.lastText).toBe(`Saved. Body: ${BODY_TEXT}\n${READY}`);
  });

  it.each([
    ["an estimate error", new EstimateError("timeout")],
    ["an unexpected error", new Error("boom")],
  ])("keeps the text but no numbers when reading fails with %s", async (_label, error) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await setBody(bot, body(), "old note");

    await setBody(bot, error);

    expect(bot.telegram.lastText).toBe(`Saved. Body: ${BODY_TEXT}\n${UNREADABLE}`);
    // The numbers of the old note must not survive next to the new text.
    expect(await memoryRows()).toMatchObject([{ body: BODY_TEXT, body_json: null }]);
  });

  it("removes the text and the numbers on clear, without a model call", async () => {
    const bot = createBot();
    await setBody(bot, body());

    await bot.send({ text: "/memory body clear" });

    expect(bot.telegram.lastText).toBe("Cleared. Body: not set");
    expect(await memoryRows()).toMatchObject([{ body: null, body_json: null }]);
    expect(bot.estimator.bodyReads).toEqual([BODY_TEXT]);
  });

  it("replaces the whole note when set again, rather than adding to it", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0 }), "178 cm, male");

    await setBody(bot, body({ height_cm: 0 }), "31");

    expect(await memoryRows()).toMatchObject([
      { body: "31", body_json: JSON.stringify(body({ height_cm: 0 })) },
    ]);
  });
});

describe("/weight with a number", () => {
  it.each(["74.2", "74,2", "74.2kg", "74.2 kg", "74.2 KG"])(
    "logs %j and confirms it",
    async (typed) => {
      const bot = createBot();

      await weigh(bot, typed);

      expect(bot.telegram.lastText).toBe("Weight logged: 74.2 kg.");
      expect(await weightRows()).toEqual([
        { chat_id: OWNER, local_date: "2026-12-21", kg: 74.2 },
      ]);
    },
  );

  it("files the weight under the message's Stockholm date", async () => {
    const bot = createBot();

    await weigh(bot, "74.2", "2026-12-21T23:30:00Z");

    expect(await weightRows()).toMatchObject([{ local_date: "2026-12-22" }]);
  });

  it("replaces an entry made earlier the same day, without comparing with it", async () => {
    const bot = createBot();
    await weigh(bot, "75");

    await weigh(bot, "74.2", "2026-12-21T19:00:00Z");

    expect(bot.telegram.lastText).toBe("Weight logged: 74.2 kg.");
    expect(await weightRows()).toMatchObject([{ kg: 74.2 }]);
  });

  it("keeps one decimal, rounding a half up", async () => {
    const bot = createBot();

    await weigh(bot, "74.25");

    expect(bot.telegram.lastText).toBe("Weight logged: 74.3 kg.");
    expect(await weightRows()).toMatchObject([{ kg: 74.3 }]);
  });

  it.each([
    ["74.2", "74.8", "That is 0.6 kg down from 74.8 kg on Mon 14 Dec."],
    ["74.8", "74.2", "That is 0.6 kg up from 74.2 kg on Mon 14 Dec."],
    ["74.2", "74.2", "The same as on Mon 14 Dec."],
  ])("compares %s with an earlier %s", async (now, earlier, sentence) => {
    const bot = createBot();
    await weigh(bot, earlier, "2026-12-14T11:00:00Z");

    await weigh(bot, now);

    expect(bot.telegram.lastText).toBe(`Weight logged: ${now} kg. ${sentence}`);
  });

  it("compares with the latest earlier entry, not the oldest", async () => {
    const bot = createBot();
    await weigh(bot, "80", "2026-12-10T11:00:00Z");
    await weigh(bot, "75", "2026-12-18T11:00:00Z");

    await weigh(bot, "74");

    expect(bot.telegram.lastText).toBe(
      "Weight logged: 74 kg. That is 1 kg down from 75 kg on Fri 18 Dec.",
    );
  });

  it.each([
    [
      "13 days",
      "2026-12-08",
      "Weight logged: 74.2 kg. That is 0.6 kg down from 74.8 kg on Tue 8 Dec.",
    ],
    ["14 days", "2026-12-07", "Weight logged: 74.2 kg."],
  ])("handles an entry from %s before", async (_label, date, reply) => {
    const bot = createBot();
    await weigh(bot, "74.8", `${date}T11:00:00Z`);

    await weigh(bot, "74.2");

    expect(bot.telegram.lastText).toBe(reply);
  });

  it.each(["20", "400"])("accepts %s", async (typed) => {
    const bot = createBot();

    await weigh(bot, typed);

    expect(bot.telegram.lastText).toBe(`Weight logged: ${typed} kg.`);
  });

  it.each(["abc", "10", "500", "70 kg extra"])("answers %j with the usage", async (typed) => {
    const bot = createBot();

    await weigh(bot, typed);

    expect(bot.telegram.lastText).toBe(WEIGHT_USAGE);
    expect(await rowCounts()).toMatchObject({ weights: 0 });
  });
});

describe("/weight alone", () => {
  it("shows the latest weight and its date", async () => {
    const bot = createBot();
    await weigh(bot, "74.8", "2026-12-14T11:00:00Z");
    await weigh(bot, "74.2", "2026-12-18T11:00:00Z");

    await bot.send({ text: "/weight" });

    expect(bot.telegram.lastText).toBe("Latest weight: 74.2 kg (Fri 18 Dec).");
  });

  it("says so when none is logged", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/weight" });

    expect(telegram.lastText).toBe(NO_WEIGHT);
  });
});

describe("/targets", () => {
  it("asks for details when there is no body note", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/targets" });

    expect(telegram.lastText).toBe(NO_BODY);
  });

  it.each([
    ["not JSON", "not json"],
    ["not a body", '{"height_cm":178}'],
  ])("reads the note again when the stored numbers are %s", async (_label, json) => {
    const bot = createBot();
    await storeBodyJson(json);
    bot.estimator.willReadBody(body());

    await bot.send({ text: "/targets" });

    expect(bot.estimator.bodyReads).toEqual(["x"]);
    expect(bot.telegram.lastText).toContain("/goal");
    expect(await rows("SELECT body, body_json FROM memory")).toEqual([
      { body: "x", body_json: JSON.stringify(body()) },
    ]);
  });

  it("says so, and does not wait, when the note still cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await setBody(bot, new EstimateError("timeout"));
    bot.estimator.willReadBody(new EstimateError("timeout"));

    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toBe(`Body: ${BODY_TEXT}\n${UNREADABLE}`);
    expect(await rows("SELECT awaiting_body_at FROM chat_settings")).not.toContainEqual({
      awaiting_body_at: expect.any(Number),
    });
  });

  it("names what is missing from an incomplete body note", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0, sex: "unknown" }));

    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toBe(
      `For /targets I still need: age, sex. ${NEXT}`,
    );
  });

  it("suggests targets from the body note and the logged weight", async () => {
    const bot = createBot();
    await setBody(bot, body());
    await weigh(bot, "74.2");

    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toBe(
      [
        "Suggested for losing weight: 2,100 kcal and 150 g protein a day.",
        "Maintenance is about 2,650 kcal, from 74.2 kg, 178 cm, age 31, moderately active.",
        "Send /goal 2100 150 to use them. This is a starting estimate from standard formulas, not medical advice.",
      ].join("\n"),
    );
  });

  it("works from a logged weight when the body note has none", async () => {
    const bot = createBot();
    await setBody(bot, body({ weight_kg: 0 }));
    await weigh(bot, "74.2");

    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toContain("from 74.2 kg, 178 cm");
  });

  it("uses the latest logged weight, not the first", async () => {
    const bot = createBot();
    await setBody(bot, body());
    await weigh(bot, "90", "2026-12-14T11:00:00Z");
    await weigh(bot, "74.2");

    await bot.send({ text: "/targets" });

    expect(bot.telegram.lastText).toContain("from 74.2 kg");
  });

  it("changes no targets and calls no model", async () => {
    const bot = createBot();
    await bot.send({ text: "/goal 1950 120" });
    await setBody(bot, body());

    await bot.send({ text: "/targets" });

    expect(await rows("SELECT calories, protein_g FROM targets")).toEqual([
      { calories: 1950, protein_g: 120 },
    ]);
    expect(bot.estimator.bodyReads).toEqual([BODY_TEXT]);
    expect(bot.estimator.estimates).toEqual([]);
  });

  it("prints a /goal command that /goal accepts", async () => {
    const bot = createBot();
    await setBody(bot, body());
    await bot.send({ text: "/targets" });
    const command = /\/goal \d+ \d+/.exec(bot.telegram.lastText)![0];

    await bot.send({ text: command });

    expect(bot.telegram.lastText).toBe("Daily targets set: 2,100 kcal, 150 g protein.");
  });
});

describe("memory commands from others", () => {
  it.each([
    ["another user", { from: { id: STRANGER }, chat: { id: STRANGER, type: "private" } }],
    ["the owner in a group chat", { chat: { id: -100, type: "group" } }],
  ])("silently ignores %s", async (_label, who) => {
    const { send, telegram, estimator } = createBot();

    for (const text of [
      "/memory",
      "/memory food x",
      "/memory body 178 cm",
      "/weight 74.2",
      "/weight",
      "/targets",
    ]) {
      await send({ ...who, text });
    }

    expect(telegram.sent).toEqual([]);
    expect(telegram.actions).toEqual([]);
    expect(estimator.bodyReads).toEqual([]);
    expect(estimator.memories).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});

describe("being asked for body details", () => {
  const nothing = body({
    height_cm: 0,
    weight_kg: 0,
    age: 0,
    sex: "unknown",
    activity: "unknown",
    goal: "unknown",
  });
  const NOON = at("2026-12-21T11:00:00Z");
  const bodyNote = async () =>
    (await rows<{ body: string | null }>("SELECT body FROM memory"))[0]?.body ?? null;

  it.each(["/memory body", "/targets"])("%s asks for everything when nothing is set", async (text) => {
    const bot = createBot();

    await bot.send({ text });

    expect(bot.telegram.lastText).toBe(NO_BODY);
    expect(bot.estimator.bodyReads).toEqual([]);
  });

  it("takes the next plain message as the answer", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReadBody(body());

    await bot.send({ text: BODY_TEXT });

    expect(bot.estimator.bodyReads).toEqual([BODY_TEXT]);
    expect(await bodyNote()).toBe(BODY_TEXT);
    expect(bot.telegram.lastText).toBe(`Saved. Body: ${BODY_TEXT}\n${READY}`);
    // It was an answer, not a meal.
    expect(bot.estimator.estimates).toEqual([]);
    expect(await rowCounts()).toMatchObject({ meals: 0 });
  });

  it("asks only for what is missing, and adds the answer to the note", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0, sex: "unknown" }), "178 cm, 74 kg, moderately active");
    expect(bot.telegram.lastText).toBe(
      `Saved. Body: 178 cm, 74 kg, moderately active\nFor /targets I still need: age, sex. ${NEXT}`,
    );
    bot.estimator.willReadBody(body());

    await bot.send({ text: "31, male" });

    expect(bot.estimator.bodyReads.at(-1)).toBe("178 cm, 74 kg, moderately active; 31, male");
    expect(await bodyNote()).toBe("178 cm, 74 kg, moderately active; 31, male");
    expect(bot.telegram.lastText).toBe(
      `Saved. Body: 178 cm, 74 kg, moderately active; 31, male\n${READY}`,
    );
  });

  it("keeps asking until nothing is missing", async () => {
    const bot = createBot();
    await bot.send({ text: "/targets" });
    bot.estimator.willReadBody(body({ age: 0 }), body());

    await bot.send({ text: "178 cm, 74 kg, male, moderately active" });
    expect(bot.telegram.lastText).toContain(`For /targets I still need: age. ${NEXT}`);
    await bot.send({ text: "31" });

    expect(bot.telegram.lastText).toContain(READY);
    expect(bot.estimator.estimates).toEqual([]);
  });

  it("shows the note and asks for the rest when /memory body is sent with something missing", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0 }), "178 cm, 74 kg, male, moderately active");
    await bot.send({ text: "/today" });

    await bot.send({ text: "/memory body" });

    expect(bot.telegram.lastText).toBe(
      `Body: 178 cm, 74 kg, male, moderately active\nFor /targets I still need: age. ${NEXT}`,
    );
  });

  it("only shows the note when nothing is missing", async () => {
    const bot = createBot();
    await setBody(bot, body());

    await bot.send({ text: "/memory body" });
    expect(bot.telegram.lastText).toBe(`Body: ${BODY_TEXT}`);
    bot.estimator.willReturn({
      is_meal: true,
      description: "Apple",
      items: [{ name: "Apple", grams: 150, calories: 80, protein_g: 0 }],
      confidence: "high",
      note: "",
      source: "",
    });
    await bot.send({ text: "an apple" });

    // Not waiting for an answer, so the next message is a meal as usual.
    expect(bot.estimator.bodyReads).toHaveLength(1);
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("treats a next message that adds no body detail as an ordinary message", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReadBody(nothing);
    bot.estimator.willReturn({
      is_meal: true,
      description: "Apple",
      items: [{ name: "Apple", grams: 150, calories: 80, protein_g: 0 }],
      confidence: "high",
      note: "",
      source: "",
    });

    await bot.send({ text: "an apple" });

    expect(await bodyNote()).toBeNull();
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it.each<[string, Record<string, unknown>]>([
    ["a command", { text: "/today" }],
    ["a photo", { photo: [{ file_id: "p", width: 800, height: 600 }] }],
  ])("stops waiting after %s", async (_label, next) => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReturn({
      is_meal: true,
      description: "Soup",
      items: [{ name: "Soup", grams: 300, calories: 200, protein_g: 8 }],
      confidence: "medium",
      note: "",
      source: "",
    });
    await bot.send(next);
    const bread = {
      is_meal: true,
      description: "Bread",
      items: [{ name: "Bread", grams: 50, calories: 130, protein_g: 4 }],
      confidence: "medium" as const,
      note: "",
      source: "",
    };
    // After the photo the text is a possible correction of it; after the command, a new meal.
    bot.estimator.willReturn(bread);
    bot.estimator.willInterpret({ target: "new_meal", estimate: bread });

    // Well inside the ten minutes, so only the cleared waiting keeps it from being an answer.
    await bot.send({ text: "178 cm", date: NOON + 60 });

    expect(bot.estimator.bodyReads).toEqual([]);
    // Handled as a meal instead.
    expect(bot.telegram.lastText).toContain("kcal");
  });

  it("stops waiting after ten minutes", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReturn({
      is_meal: false,
      description: "",
      items: [],
      confidence: "low",
      note: "",
      source: "",
    });

    await bot.send({ text: BODY_TEXT, date: NOON + 601 });

    expect(bot.estimator.bodyReads).toEqual([]);
    expect(await bodyNote()).toBeNull();
  });

  it("still accepts the answer at exactly ten minutes", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReadBody(body());

    await bot.send({ text: BODY_TEXT, date: NOON + 600 });

    expect(await bodyNote()).toBe(BODY_TEXT);
  });

  it("says so and keeps waiting when the answer cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReadBody(new EstimateError("timeout"), body());

    await bot.send({ text: BODY_TEXT });

    expect(bot.telegram.lastText).toBe(RETRY);
    expect(await bodyNote()).toBeNull();
    // Not passed on as a meal.
    expect(bot.estimator.estimates).toEqual([]);
    expect(bot.estimator.interpretations).toEqual([]);

    await bot.send({ text: BODY_TEXT, date: NOON + 30 });

    expect(await bodyNote()).toBe(BODY_TEXT);
    expect(bot.telegram.lastText).toBe(`Saved. Body: ${BODY_TEXT}\n${READY}`);
  });

  it("does not log a saved meal when a bare number cannot be read as the answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    bot.estimator.willReturn(APPLE);
    await bot.send({ text: "an apple" });
    await bot.send({ text: "/save apple", date: NOON + 1 });
    await setBody(bot, body({ age: 0 }), "178 cm, 74 kg, male, moderately active");
    bot.estimator.willReadBody(new EstimateError("rate_limit"));

    // The saved meal is number 1, and so is the answer.
    await bot.send({ text: "1", date: NOON + 2 });

    expect(bot.telegram.lastText).toBe(RETRY);
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("does not take a meal as an answer when a failed read left the note without numbers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await setBody(bot, new EstimateError("timeout"));
    // /targets reads the stored note again, and it is complete, so nothing is asked.
    bot.estimator.willReadBody(body());
    await bot.send({ text: "/targets" });
    expect(bot.telegram.lastText).toContain("/goal");
    bot.estimator.willReturn(APPLE);

    await bot.send({ text: "an apple", date: NOON + 60 });

    expect(await bodyNote()).toBe(BODY_TEXT);
    expect(bot.estimator.bodyReads).toHaveLength(2);
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("does not take a meal as an answer when the old note is read slightly differently", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0 }), "5 ft 10, 74 kg, male, moderately active");
    // The same note read again, with the height converted a little differently.
    bot.estimator.willReadBody(body({ age: 0, height_cm: 177.8 }));
    bot.estimator.willReturn(APPLE);

    await bot.send({ text: "an apple" });

    expect(await bodyNote()).toBe("5 ft 10, 74 kg, male, moderately active");
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("does not take a meal that mentions a weight goal as the answer", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0, goal: "unknown" }), "178 cm, 74 kg, male, moderately active");
    bot.estimator.willReadBody(body({ age: 0, goal: "gain" }));
    bot.estimator.willReturn(APPLE);

    await bot.send({ text: "protein shake, trying to gain" });

    expect(await bodyNote()).toBe("178 cm, 74 kg, male, moderately active");
    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("keeps a goal given along with the detail that was asked for", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0, goal: "unknown" }), "178 cm, 74 kg, male, moderately active");
    bot.estimator.willReadBody(body({ goal: "lose" }));

    await bot.send({ text: "31, and I want to lose weight" });

    expect(await rows("SELECT body_json FROM memory")).toEqual([
      { body_json: JSON.stringify(body({ goal: "lose" })) },
    ]);
    expect(bot.telegram.lastText).toContain(READY);
  });

  it("takes a goal alone as an answer when everything was asked for", async () => {
    const bot = createBot();
    await bot.send({ text: "/memory body" });
    bot.estimator.willReadBody({
      height_cm: 0,
      weight_kg: 0,
      age: 0,
      sex: "unknown",
      activity: "unknown",
      goal: "lose",
    });

    await bot.send({ text: "I want to lose weight" });

    expect(await bodyNote()).toBe("I want to lose weight");
  });

  it("says the note would be too long, without treating the answer as a meal", async () => {
    const bot = createBot();
    const long = `178 cm, 74 kg, male, moderately active. ${"x".repeat(750)}`;
    await setBody(bot, body({ age: 0 }), long);
    bot.estimator.willReadBody(body());

    await bot.send({ text: "I am 31 years old" });

    expect(bot.telegram.lastText).toBe(FULL);
    expect(await bodyNote()).toBe(long);
    expect(bot.estimator.estimates).toEqual([]);
  });

  it("still handles a meal as a meal when the note is nearly full", async () => {
    const bot = createBot();
    const long = `178 cm, 74 kg, male, moderately active. ${"x".repeat(750)}`;
    await setBody(bot, body({ age: 0 }), long);
    bot.estimator.willReadBody(body({ age: 0 }));
    bot.estimator.willReturn(APPLE);

    await bot.send({ text: "an apple" });

    expect(await rowCounts()).toMatchObject({ meals: 1 });
  });

  it("reads the note again for /memory body when a failed read left it without numbers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bot = createBot();
    await setBody(bot, new EstimateError("timeout"), "178 cm, 74 kg, male, moderately active");
    bot.estimator.willReadBody(body({ age: 0 }));

    await bot.send({ text: "/memory body" });

    expect(bot.telegram.lastText).toBe(
      `Body: 178 cm, 74 kg, male, moderately active\nFor /targets I still need: age. ${NEXT}`,
    );
    bot.estimator.willReadBody(body());
    await bot.send({ text: "31", date: NOON + 30 });
    expect(bot.telegram.lastText).toContain(READY);
  });

  it("does not take a saved meal's number as an ordinary message while it is waiting", async () => {
    const bot = createBot();
    await bot.send({ text: "/targets" });
    bot.estimator.willReadBody(body({ height_cm: 0, weight_kg: 0, sex: "unknown", activity: "unknown" }));

    await bot.send({ text: "31" });

    expect(bot.estimator.bodyReads).toEqual(["31"]);
    expect(await bodyNote()).toBe("31");
  });

  it("replaces the note when it is set outright, even while waiting", async () => {
    const bot = createBot();
    await setBody(bot, body({ age: 0 }), "178 cm, 74 kg, male, moderately active");
    bot.estimator.willReadBody(body());

    await bot.send({ text: `/memory body ${BODY_TEXT}` });

    expect(await bodyNote()).toBe(BODY_TEXT);
  });
});
