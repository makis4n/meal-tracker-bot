import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { addMember, saveMeal } from "../src/db";
import { logFromShortcut } from "../src/handler";
import worker from "../src/index";
import { at, createBot, estimateOf, links, meals, NOON, OWNER, rows } from "./helpers";
import { stubFetch } from "./network";

const FRIEND = 777;
const SEND_URL = "https://api.telegram.org/bottest-bot-token/sendMessage";

const savedShake = (chatId = OWNER, name = "protein", calories = 120) =>
  saveMeal(
    env.DB,
    chatId,
    name,
    {
      description: "Whey shake",
      calories,
      protein_g: 24,
      carbs_g: 3,
      fat_g: 1,
      confidence: "high",
      note: "",
      items_json: "[]",
    },
    NOON,
  );

/** Send /key as the owner and read the key from the answer. */
async function newKey({ send, telegram } = createBot()): Promise<string> {
  await send({ text: "/key" });
  const key = /<code>([0-9a-f]{32})<\/code>/.exec(telegram.lastText)?.[1];
  if (!key) throw new Error(`No key in: ${telegram.lastText}`);
  return key;
}

const tap = (key: string | null, body: string = JSON.stringify({ meal: "Protein" })) =>
  exports.default.fetch("https://bot.test/log", {
    method: "POST",
    headers: key === null ? {} : { Authorization: key },
    body,
  });

/** Accept every Telegram message, and collect their texts and chats. */
function stubSend() {
  const calls = stubFetch((url) =>
    url === SEND_URL ? Response.json({ ok: true, result: { message_id: 50 } }) : undefined,
  );
  return () => calls.map((call) => call.body as { chat_id: number; text: string });
}

describe("/key", () => {
  it("gives the owner a key and stores only its hash", async () => {
    const key = await newKey();

    const stored = await rows<{ user_id: number; key_hash: string }>("SELECT * FROM log_keys");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.user_id).toBe(OWNER);
    expect(stored[0]?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(key);
  });

  it("replaces the key before it", async () => {
    await savedShake();
    const bot = createBot();
    const old = await newKey(bot);
    const current = await newKey(bot);
    stubSend();

    expect((await tap(old)).status).toBe(401);
    expect((await tap(current)).status).toBe(200);
    expect(await meals()).toHaveLength(1);
  });

  it("is unknown to a friend", async () => {
    await addMember(env.DB, FRIEND, "Anna", 0);
    const { send, telegram } = createBot();

    await send({ from: { id: FRIEND }, chat: { id: FRIEND, type: "private" }, text: "/key" });

    expect(telegram.lastText).toContain("Unknown command");
    expect(await rows("SELECT * FROM log_keys")).toEqual([]);
  });
});

describe("POST /log", () => {
  it("logs the owner's saved meal and answers in their chat, without asking Claude", async () => {
    await savedShake();
    await savedShake(FRIEND, "protein", 999);
    const key = await newKey();
    const sent = stubSend();

    const response = await tap(key);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("Logged.");
    expect(await meals()).toMatchObject([
      { chat_id: OWNER, description: "Whey shake", calories: 120, carbs_g: 3, user_text: "protein" },
    ]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ chat_id: OWNER });
    expect(sent()[0]).not.toHaveProperty("reply_parameters");
    expect(sent()[0]?.text).toContain("Whey shake: 120 kcal, 24 g protein, 3 g carbs, 1 g fat");
    // Replying to the answer corrects the meal.
    expect(await links()).toEqual([{ message_id: 50, meal_id: 1 }]);
  });

  it("also takes the key after the word Bearer", async () => {
    await savedShake();
    const key = await newKey();
    stubSend();

    expect((await tap(`Bearer ${key}`)).status).toBe(200);
  });

  it.each([
    ["no key", null],
    ["an empty key", ""],
    ["a wrong key", "0".repeat(32)],
  ])("refuses %s and does nothing", async (_label, key) => {
    await savedShake();
    await newKey();

    expect((await tap(key)).status).toBe(401);
    expect(await meals()).toEqual([]);
  });

  it("refuses everything while there is no key", async () => {
    await savedShake();

    expect((await tap("anything")).status).toBe(401);
  });

  it("refuses the stored hash as a key", async () => {
    await newKey();
    const [row] = await rows<{ key_hash: string }>("SELECT key_hash FROM log_keys");

    expect((await tap(row?.key_hash ?? "")).status).toBe(401);
  });

  it("refuses a key when no owner is configured", async () => {
    await savedShake();
    const key = await newKey();

    const response = await worker.fetch(
      new Request<unknown, IncomingRequestCfProperties>("https://bot.test/log", {
        method: "POST",
        headers: { Authorization: key },
        body: '{"meal":"protein"}',
      }),
      { ...env, ALLOWED_USER_ID: "" },
      createExecutionContext(),
    );

    expect(response.status).toBe(401);
  });

  it.each([
    ["an unknown name", '{"meal":"protien"}', 'Your shortcut sent "protien", which isn\'t a saved meal.'],
    ["a number", '{"meal":"1"}', "Your shortcut sent no meal name."],
    ["a command", '{"meal":"/undo"}', "Your shortcut sent no meal name."],
    ["no name", "{}", "Your shortcut sent no meal name."],
    ["a name that is not text", '{"meal":1}', "Your shortcut sent no meal name."],
    ["null", "null", "Your shortcut sent no meal name."],
    ["broken JSON", "{", "Your shortcut sent no meal name."],
  ])("says so in the chat and logs nothing for %s", async (_label, body, text) => {
    await savedShake();
    const key = await newKey();
    const sent = stubSend();

    const response = await tap(key, body);

    expect(response.status).toBe(404);
    expect(sent()).toEqual([{ chat_id: OWNER, text: `${text} /meals lists them.` }]);
    expect(await meals()).toEqual([]);
  });

  it("warns against tapping again when the answer cannot be sent, as the meal is stored", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await savedShake();
    const key = await newKey();
    stubFetch(() => Response.json({ ok: false, error_code: 500, description: "down" }));

    const response = await tap(key);

    expect(response.status).toBe(500);
    expect(await response.text()).toContain("Check /today");
    expect(await meals()).toHaveLength(1);
  });

  it("is not there for GET", async () => {
    expect((await exports.default.fetch("https://bot.test/log")).status).toBe(404);
  });
});

describe("a meal logged by a shortcut", () => {
  it("counts towards the day before until 04:00", async () => {
    await savedShake();
    const { deps } = createBot(() => Date.parse("2026-12-22T00:30:00Z"));

    expect(await logFromShortcut("protein", deps)).toBe(true);

    expect(await meals()).toMatchObject([
      { local_date: "2026-12-21", logged_at: at("2026-12-22T00:30:00Z") },
    ]);
  });

  it("can be corrected by a reply and removed with /undo", async () => {
    await savedShake();
    const { deps, estimator, replyTo, send, telegram } = createBot(() => NOON * 1000);
    await logFromShortcut("protein", deps);
    estimator.willReturn(estimateOf("Large shake", 240, 48));

    await send({ text: "double", reply_to_message: replyTo(telegram.sent[0]?.messageId ?? 0) });
    expect(await meals()).toMatchObject([{ description: "Large shake", calories: 240 }]);

    await send({ text: "/undo" });
    expect(await meals()).toMatchObject([{ description: "Whey shake", calories: 120 }]);
    await send({ text: "/undo" });
    expect(await meals()).toEqual([]);
  });
});
