import {
  getChatSettings,
  getLogKeyHash,
  getTargets,
  listMembers,
  markSummaryHandled,
  mealsForDate,
  pruneAsides,
  pruneAlbums,
  pruneJoinAttempts,
  pruneProcessedUpdates,
  totalsForDate,
} from "./db";
import type { AppEnv } from "./env";
import { createEstimator } from "./estimate";
import { formatDaySummary } from "./format";
import { handleUpdate, logFromShortcut, type Deps } from "./handler";
import { hashKey, secretsMatch } from "./secret";
import { createTelegramApi, type TelegramUpdate } from "./telegram";
import { localDate, localMinutes, mealDate } from "./time";

const RETENTION_SECONDS = 7 * 24 * 60 * 60;
const FALLBACK_SUMMARY_HOUR = 22;
// A summary whose minute was missed is still sent this long after its time. Beyond that
// (a long outage, or the first run after a deploy) the day is skipped, not sent late.
const SUMMARY_CATCH_UP_MINUTES = 15;

/** Summary time for chats that have not chosen one, in minutes after local midnight. */
function defaultSummaryMinutes(env: AppEnv): number {
  const hour = Number(env.SUMMARY_HOUR);
  return (Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : FALLBACK_SUMMARY_HOUR) * 60;
}

/** The owner's user id, or null if the secret is missing or not a positive integer. */
function ownerId(env: AppEnv): number | null {
  const id = Number(env.ALLOWED_USER_ID);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function hasValidSecret(request: Request, secret: string): Promise<boolean> {
  const header = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!header || !secret) return false;
  return secretsMatch(header, secret);
}

function createDeps(env: AppEnv): Deps {
  const allowedUserId = ownerId(env);
  if (allowedUserId === null) {
    console.warn("ALLOWED_USER_ID is not set to a positive integer; the owner has no access");
  }
  return {
    db: env.DB,
    telegram: createTelegramApi(env.TELEGRAM_BOT_TOKEN),
    estimator: createEstimator({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.CLAUDE_MODEL,
      effort: env.CLAUDE_EFFORT,
      // Widened from the generated literal type, so that "off" can be compared with it.
      webSearch: String(env.WEB_SEARCH) !== "off",
      timeZone: env.TIMEZONE,
    }),
    // 0 matches no Telegram user.
    config: {
      allowedUserId: allowedUserId ?? 0,
      accessPassword: env.ACCESS_PASSWORD ?? "",
      timeZone: env.TIMEZONE,
      defaultSummaryMinutes: defaultSummaryMinutes(env),
    },
  };
}

/** Whether a request carries the owner's key from /key. */
async function hasOwnerKey(request: Request, env: AppEnv): Promise<boolean> {
  const owner = ownerId(env);
  // In a header, because Cloudflare's logs keep the address but hide this header's value.
  const key = request.headers.get("Authorization")?.replace(/^Bearer /i, "").trim();
  if (owner === null || !key) return false;
  const hash = await getLogKeyHash(env.DB, owner);
  return hash !== null && secretsMatch(await hashKey(key), hash);
}

/** Log a saved meal for a shortcut, which sends its name as JSON: {"meal": "protein"}. */
async function handleShortcut(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!(await hasOwnerKey(request, env))) {
    return new Response("Wrong key. Send /key to the bot for a new one.", { status: 401 });
  }
  const body: unknown = await request.json().catch(() => null);
  const meal = body !== null && typeof body === "object" && "meal" in body ? body.meal : null;

  const work = logFromShortcut(typeof meal === "string" ? meal : "", createDeps(env)).then(
    (logged) =>
      logged
        ? new Response("Logged.")
        : new Response("No saved meal has that name.", { status: 404 }),
    (error: unknown) => {
      console.error("Logging from a shortcut failed", error);
      // It may have failed after the meal was stored, and a second tap would count it twice.
      return new Response("Something went wrong. Check /today before you try again.", {
        status: 500,
      });
    },
  );
  // Finishes the work even if the phone hangs up.
  ctx.waitUntil(work);
  return work;
}

async function handleWebhook(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!(await hasValidSecret(request, env.TELEGRAM_WEBHOOK_SECRET))) {
    return new Response("unauthorized", { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = await request.json<TelegramUpdate>();
  } catch {
    return new Response("bad request", { status: 400 });
  }

  const work = handleUpdate(update, createDeps(env)).catch((error: unknown) => {
    console.error("Update handling failed", error);
  });
  // waitUntil work is cancelled 30 s after the response, too short for some Claude calls,
  // so also await it. waitUntil covers Telegram giving up and disconnecting.
  ctx.waitUntil(work);
  await work;
  return new Response("ok");
}

/** Send everyone who uses the bot the summary that is due. One failure does not stop the rest. */
async function sendDailySummaries(env: AppEnv, now: Date): Promise<void> {
  const owner = ownerId(env);
  const members = (await listMembers(env.DB)).map((member) => member.user_id);
  // A set, in case the owner once joined with the password.
  for (const userId of new Set(owner === null ? members : [owner, ...members])) {
    try {
      await sendDailySummary(env, userId, now); // a private chat id equals the user id
    } catch (error) {
      console.error("Sending a daily summary failed", error);
    }
  }
}

async function sendDailySummary(env: AppEnv, chatId: number, now: Date): Promise<void> {
  const settings = await getChatSettings(env.DB, chatId);
  if (settings?.summary_enabled === 0) return;
  const seconds = Math.floor(now.getTime() / 1000);
  const today = localDate(seconds, env.TIMEZONE);
  if (settings?.last_summary_date === today) return;
  const late =
    localMinutes(now, env.TIMEZONE) - (settings?.summary_minutes ?? defaultSummaryMinutes(env));
  if (late < 0) return;

  // Marked before sending, so a failing send cannot repeat on every run.
  await markSummaryHandled(env.DB, chatId, today);
  if (late > SUMMARY_CATCH_UP_MINUTES) return;

  // A summary set for after midnight is about the day that has just ended. The day goes by its
  // set time: the run that sends it may come a few minutes later.
  const day = mealDate(seconds - late * 60, env.TIMEZONE);
  const meals = await mealsForDate(env.DB, chatId, day);
  if (meals.length === 0) return;

  const summary = formatDaySummary(
    meals,
    await totalsForDate(env.DB, chatId, day),
    await getTargets(env.DB, chatId),
  );
  await createTelegramApi(env.TELEGRAM_BOT_TOKEN).sendMessage(chatId, summary);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/") return new Response("ok");
    if (request.method === "POST" && pathname === "/telegram/webhook") {
      return handleWebhook(request, env, ctx);
    }
    if (request.method === "POST" && pathname === "/log") {
      return handleShortcut(request, env, ctx);
    }
    return new Response("not found", { status: 404 });
  },

  async scheduled(controller, env) {
    // Runs every 5 minutes. The summary goes out on the first run at or after its time.
    const now = new Date(controller.scheduledTime);
    if (now.getUTCMinutes() === 0) {
      const olderThan = Math.floor(now.getTime() / 1000) - RETENTION_SECONDS;
      await pruneProcessedUpdates(env.DB, olderThan);
      await pruneAsides(env.DB, olderThan);
      await pruneJoinAttempts(env.DB, olderThan);
      await pruneAlbums(env.DB, olderThan);
    }
    await sendDailySummaries(env, now);
  },
} satisfies ExportedHandler<AppEnv>;
