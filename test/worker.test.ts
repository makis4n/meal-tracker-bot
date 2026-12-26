import { createExecutionContext, createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import {
  addMember,
  claimUpdate,
  countJoinAttempt,
  insertAside,
  insertMeal,
  setSummaryEnabled,
  setSummaryTime,
} from "../src/db";
import worker from "../src/index";
import { at, NOTHING_STORED, OWNER, rowCounts, rows, STRANGER } from "./helpers";
import { stubFetch } from "./network";

const SECRET = "test-webhook-secret";
const SEND_URL = "https://api.telegram.org/bottest-bot-token/sendMessage";

const stubSend = () =>
  stubFetch((url) =>
    url === SEND_URL ? Response.json({ ok: true, result: { message_id: 1 } }) : undefined,
  );

const update = (userId: number, text: string) =>
  JSON.stringify({
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: userId },
      chat: { id: userId, type: "private" },
      date: at("2026-12-21T11:00:00Z"),
      text,
    },
  });

function webhook(body: string, secret?: string) {
  return exports.default.fetch("https://bot.test/telegram/webhook", {
    method: "POST",
    headers: secret === undefined ? {} : { "X-Telegram-Bot-Api-Secret-Token": secret },
    body,
  });
}

describe("routes", () => {
  it("answers the health check", async () => {
    const response = await exports.default.fetch("https://bot.test/");

    expect(response.status).toBe(200);
  });

  it.each([
    ["GET", "/nope"],
    ["GET", "/telegram/webhook"],
    ["POST", "/"],
  ])("returns 404 for %s %s", async (method, path) => {
    const response = await exports.default.fetch(`https://bot.test${path}`, { method });

    expect(response.status).toBe(404);
  });
});

describe("webhook", () => {
  it.each([
    ["missing", undefined],
    ["wrong", "wrong-secret"],
  ])("returns 401 and does nothing when the secret is %s", async (_label, secret) => {
    const response = await webhook(update(OWNER, "/goal 2000 150"), secret);

    expect(response.status).toBe(401);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });

  it("returns 401 when the Worker has no webhook secret configured", async () => {
    const request = new Request<unknown, IncomingRequestCfProperties>(
      "https://bot.test/telegram/webhook",
      { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "anything" }, body: "{}" },
    );

    const response = await worker.fetch(
      request,
      { ...env, TELEGRAM_WEBHOOK_SECRET: "" },
      createExecutionContext(),
    );

    expect(response.status).toBe(401);
  });

  it("returns 400 for invalid JSON", async () => {
    const response = await webhook("{not json", SECRET);

    expect(response.status).toBe(400);
  });

  it("returns 200 and calls nothing for a message from a stranger", async () => {
    const calls = stubFetch(() => undefined);

    const response = await webhook(update(STRANGER, "a burger"), SECRET);

    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });

  it("lets a stranger in with the ACCESS_PASSWORD secret", async () => {
    const calls = stubSend();
    const request = new Request<unknown, IncomingRequestCfProperties>(
      "https://bot.test/telegram/webhook",
      {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET },
        body: update(STRANGER, "open sesame"),
      },
    );

    await worker.fetch(
      request,
      { ...env, ACCESS_PASSWORD: "open sesame" },
      createExecutionContext(),
    );

    expect(await rows("SELECT user_id FROM members")).toEqual([{ user_id: STRANGER }]);
    expect(calls.map((call) => (call.body as { chat_id: number }).chat_id)).toEqual([
      OWNER,
      STRANGER,
    ]);
  });

  it("handles a command from the configured owner", async () => {
    const calls = stubSend();

    const response = await webhook(update(OWNER, "/today"), SECRET);

    expect(response.status).toBe(200);
    expect(calls).toMatchObject([{ url: SEND_URL, body: { chat_id: OWNER } }]);
  });

  it("returns 200 when handling fails, so Telegram does not retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubFetch(() => Response.json({ ok: false, error_code: 500, description: "down" }));

    const response = await webhook(update(OWNER, "/today"), SECRET);

    expect(response.status).toBe(200);
  });
});

describe("scheduled", () => {
  async function run(iso: string, overrides: Partial<typeof env> = {}) {
    const controller = createScheduledController({ scheduledTime: new Date(iso) });
    await worker.scheduled(controller, { ...env, ...overrides });
  }

  const logMeal = (local_date: string, chat_id = OWNER) =>
    insertMeal(env.DB, {
      chat_id,
      local_date,
      logged_at: at(`${local_date}T11:00:00Z`),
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

  it.each([
    ["winter", "2026-12-21T20:00:00Z", "2026-12-21"],
    ["summer", "2027-06-21T19:00:00Z", "2027-06-21"],
  ])("sends the owner one summary at 21:00 Stockholm time in %s", async (_label, iso, date) => {
    await logMeal(date);
    const calls = stubSend();

    await run(iso);

    expect(calls).toEqual([
      {
        url: SEND_URL,
        body: {
          chat_id: OWNER,
          text: "1. Lunch: 600 kcal, 30 g protein\n\nToday: 600 kcal · 30 g protein",
        },
      },
    ]);
  });

  it.each(["2026-12-21T19:00:00Z", "2026-12-21T21:00:00Z"])(
    "sends nothing at another local hour (%s)",
    async (iso) => {
      await logMeal("2026-12-21");
      const calls = stubSend();

      await run(iso);

      expect(calls).toEqual([]);
    },
  );

  const recipients = (calls: { body: unknown }[]) =>
    calls.map((call) => (call.body as { chat_id: number }).chat_id);

  it("sends each user their own summary at their own time", async () => {
    await addMember(env.DB, 777, "Anna", 0);
    await logMeal("2026-12-21");
    await logMeal("2026-12-21", 777);
    await setSummaryTime(env.DB, 777, 20 * 60, null);
    const calls = stubSend();

    await run("2026-12-21T19:00:00Z");
    expect(recipients(calls)).toEqual([777]);
    await run("2026-12-21T20:00:00Z");
    expect(recipients(calls)).toEqual([777, OWNER]);
  });

  it("sends nothing to someone who is not a user any more", async () => {
    await logMeal("2026-12-21", 777);
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");

    expect(calls).toEqual([]);
  });

  it("still sends the others theirs when one user cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await addMember(env.DB, 777, "Anna", 0);
    await logMeal("2026-12-21");
    await logMeal("2026-12-21", 777);
    let first = true;
    const calls = stubFetch(() => {
      const ok = !first;
      first = false;
      return ok
        ? Response.json({ ok: true, result: { message_id: 1 } })
        : Response.json({ ok: false, error_code: 403, description: "blocked by the user" });
    });

    await run("2026-12-21T20:00:00Z");

    expect(recipients(calls)).toEqual([OWNER, 777]);
  });

  it("prunes old password tries on the hour", async () => {
    const now = at("2026-12-21T12:00:00Z");
    await countJoinAttempt(env.DB, 1, now - 8 * 24 * 60 * 60, 3600);
    await countJoinAttempt(env.DB, 2, now - 60, 3600);

    await run("2026-12-21T12:00:00Z");

    expect(await rows("SELECT user_id FROM join_attempts")).toEqual([{ user_id: 2 }]);
  });

  it("sends at the time the owner chose, not at the default", async () => {
    await logMeal("2026-12-21");
    await setSummaryTime(env.DB, OWNER, 19 * 60 + 30, null);
    const calls = stubSend();

    await run("2026-12-21T18:29:00Z");
    expect(calls).toEqual([]);
    await run("2026-12-21T18:30:00Z");
    expect(calls).toHaveLength(1);
    // 21:00, the default, no longer applies.
    await run("2026-12-21T20:00:00Z");
    expect(calls).toHaveLength(1);
  });

  it("sends one summary a day however often it runs", async () => {
    await logMeal("2026-12-21");
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");
    await run("2026-12-21T20:01:00Z");
    await run("2026-12-21T20:02:00Z");

    expect(calls).toHaveLength(1);
  });

  it("sends a time between two runs on the next run, a few minutes late", async () => {
    await logMeal("2026-12-21");
    await setSummaryTime(env.DB, OWNER, 20 * 60 + 47, null);
    const calls = stubSend();

    // Runs every 5 minutes: 20:45 is too early, 20:50 is the first run at or after 20:47.
    await run("2026-12-21T19:45:00Z");
    expect(calls).toEqual([]);
    await run("2026-12-21T19:50:00Z");
    expect(calls).toHaveLength(1);
    await run("2026-12-21T19:55:00Z");
    expect(calls).toHaveLength(1);
  });

  it("still sends when the exact minute was missed by a little", async () => {
    await logMeal("2026-12-21");
    const calls = stubSend();

    await run("2026-12-21T20:15:00Z");

    expect(calls).toHaveLength(1);
  });

  it("skips the day when the time was missed by more than the catch-up window", async () => {
    await logMeal("2026-12-21");
    const calls = stubSend();

    await run("2026-12-21T20:16:00Z");

    expect(calls).toEqual([]);
    expect(await rows("SELECT last_summary_date FROM chat_settings")).toEqual([
      { last_summary_date: "2026-12-21" },
    ]);
  });

  it("does not send late when a meal is logged after a summary time that had none", async () => {
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");
    await logMeal("2026-12-21");
    await run("2026-12-21T20:05:00Z");

    expect(calls).toEqual([]);
  });

  it("sends nothing while the summary is turned off", async () => {
    await logMeal("2026-12-21");
    await setSummaryEnabled(env.DB, OWNER, false);
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");

    expect(calls).toEqual([]);
  });

  it("sends again the next day", async () => {
    await logMeal("2026-12-21");
    await logMeal("2026-12-22");
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");
    await run("2026-12-22T20:00:00Z");

    expect(calls).toHaveLength(2);
  });

  it("prunes processed updates only on the hour", async () => {
    const now = at("2026-12-21T12:07:00Z");
    await claimUpdate(env.DB, 1, now - 8 * 24 * 60 * 60);

    await run("2026-12-21T12:07:00Z");

    expect(await rows("SELECT update_id FROM processed_updates")).toEqual([{ update_id: 1 }]);
  });

  it("sends nothing when only an earlier day has meals", async () => {
    await logMeal("2026-12-20");
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z");

    expect(calls).toEqual([]);
  });

  it("sends nothing while the owner id is not configured", async () => {
    await logMeal("2026-12-21");
    const calls = stubSend();

    await run("2026-12-21T20:00:00Z", { ALLOWED_USER_ID: "" });

    expect(calls).toEqual([]);
  });

  it("prunes processed updates older than seven days and keeps the rest", async () => {
    const now = at("2026-12-21T12:00:00Z");
    const week = 7 * 24 * 60 * 60;
    await claimUpdate(env.DB, 1, now - week - 1);
    await claimUpdate(env.DB, 2, now - week);
    await claimUpdate(env.DB, 3, now - 60);

    await run("2026-12-21T12:00:00Z");

    expect(await rows("SELECT update_id FROM processed_updates ORDER BY update_id")).toEqual([
      { update_id: 2 },
      { update_id: 3 },
    ]);
  });

  const aside = (messageId: number, createdAt: number) =>
    insertAside(env.DB, {
      chat_id: OWNER,
      request_message_id: messageId,
      reply_message_id: messageId + 100,
      created_at: createdAt,
      kind: "check",
      payload_json: "{}",
    });

  const keptAsides = () => rows("SELECT request_message_id FROM asides ORDER BY id");

  it("prunes asides older than seven days and keeps the rest", async () => {
    const now = at("2026-12-21T12:00:00Z");
    const week = 7 * 24 * 60 * 60;
    await aside(1, now - week - 1);
    await aside(2, now - week);
    await aside(3, now - 60);

    await run("2026-12-21T12:00:00Z");

    expect(await keptAsides()).toEqual([{ request_message_id: 2 }, { request_message_id: 3 }]);
  });

  it("prunes asides only on the hour", async () => {
    await aside(1, at("2026-12-13T12:07:00Z"));

    await run("2026-12-21T12:07:00Z");

    expect(await keptAsides()).toEqual([{ request_message_id: 1 }]);
  });
});
