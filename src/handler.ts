import { normaliseMealName, parseCommand, parseMealNumber } from "./commands";
import * as store from "./db";
import { EstimateError, type Estimator, type MealEstimate } from "./estimate";
import {
  formatDailyMeals,
  formatDailyReply,
  formatDateLabel,
  formatDaySummary,
  formatEstimateReply,
  formatForgotReply,
  formatPlan,
  formatRecipeReply,
  formatSavedMeals,
  formatSavedReply,
  formatTotalsLine,
  formatWeek,
  helpText,
} from "./format";
import {
  AIM_TOLERANCE,
  aimError,
  mealAim,
  portionRecipe,
  RecipeSchema,
  type MealAim,
  type PortionAim,
  type Recipe,
  type AfterRecipeKind,
} from "./recipe";
import type { TelegramApi, TelegramMessage, TelegramUpdate } from "./telegram";
import { addDays, formatClock, localDate, localMinutes, parseClock } from "./time";

export interface Deps {
  db: D1Database;
  telegram: TelegramApi;
  estimator: Estimator;
  config: {
    allowedUserId: number;
    timeZone: string;
    /** Summary time, in minutes after local midnight, for a chat that has not chosen one. */
    defaultSummaryMinutes: number;
  };
  /** Clock in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const NOT_A_MEAL = "I couldn't find a meal in that. Send a photo, or describe what you ate.";
const NOT_A_MEAL_AFTER_RECIPE =
  "I couldn't find a meal or a change to the recipe in that. Say what to change, or describe what you ate.";
const COMMAND_IN_CAPTION =
  "Commands don't work as a photo caption. Send the command as a text message, or send the photo with a normal caption.";
const ESTIMATE_FAILED =
  "Couldn't estimate that one. Try again, or add a caption with what it is.";
const CORRECTION_FAILED = "Couldn't apply that correction. Reply again to retry.";
const NO_MEAL_TO_CORRECT =
  "That message isn't tied to a logged meal. To log something new, send it without replying.";
const UNREADABLE_FILE = "I can't read that file. Send it as a photo instead.";
// Telegram re-encodes photos as JPEG, but a file arrives as it is, and Claude reads only these.
const DOCUMENT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
// A message sent this soon after a meal may be a correction of it, even without a reply.
const FOLLOW_UP_WINDOW_SECONDS = 60 * 60;
const SUMMARY_USAGE =
  "Usage: /summary 2030 sets the time (24-hour clock). /summary alone turns it off or on.";
const GOAL_USAGE = "Usage: /goal <kcal 500-10000> <protein 10-500>";
const SAVE_USAGE =
  "Usage: /save <name> (up to 40 characters, not just a number), as a reply to an estimate or a recipe, or right after one.";
const FORGET_USAGE = "Usage: /forget <number or name>";
const RECIPE_USAGE =
  'Usage: /recipe kimchi fried rice 840g chicken breast. Add "4 portions" or "600 kcal each" to choose the portion size.';
const RECIPE_FAILED = "Couldn't make that recipe. Try again, or word it differently.";
const NOT_A_RECIPE =
  "I couldn't turn that into a recipe. Name a dish, and optionally the ingredients you have.";
const CHANGE_FAILED = "Couldn't change that recipe. Try again, or word it differently.";
const CHANGE_NOT_APPLIED =
  "I couldn't apply that to the recipe. Say what to change, for example: make it 6 portions.";
const TOO_OLD_TO_CHANGE =
  "That recipe is too old to change. Send /recipe again with what you want.";
// The webhook must answer in bounded time, so a slow first recipe call gets no second one.
const ADJUST_ONLY_WITHIN_MS = 30_000;
const PLAN_USAGE =
  "Usage: /plan 3 sets how many main meals you eat a day (1 to 8). /plan alone shows your plan.";
const DAILY_USAGE =
  "Usage: /daily shake, or its number, marks or unmarks a saved meal you have every day.";
// Main meals in a day for a chat that has not set a number with /plan.
const DEFAULT_MAIN_MEALS = 3;

/**
 * Handle one Telegram update.
 *
 * @param update The webhook payload.
 * @param deps Database, Telegram client, estimator and config.
 * @throws If the database or sending a message fails. Estimator and download
 *   failures are reported to the chat instead.
 */
export async function handleUpdate(update: TelegramUpdate, deps: Deps): Promise<void> {
  const message = update.message;
  if (!message) return;
  const chatId = message.chat.id;
  const command = message.text?.startsWith("/") ? parseCommand(message.text) : null;

  // Open to anyone so the owner can find the value for ALLOWED_USER_ID.
  if (command?.name === "id" && message.from) {
    await deps.telegram.sendMessage(chatId, `Your Telegram user ID is ${message.from.id}.`);
    return;
  }

  if (message.from?.id !== deps.config.allowedUserId || message.chat.type !== "private") return;
  if (!(await store.claimUpdate(deps.db, update.update_id, Math.floor(Date.now() / 1000)))) return;

  if (message.text?.startsWith("/")) {
    await handleCommand(command, message, deps);
  } else if (message.caption?.trimStart().startsWith("/")) {
    // A captioned photo is otherwise logged as eaten, which is wrong for, say, "/recipe ...".
    await reply(message, COMMAND_IN_CAPTION, deps);
  } else if (message.photo?.length) {
    const largest = message.photo.reduce((a, b) =>
      b.width * b.height > a.width * a.height ? b : a,
    );
    await logPhoto(largest.file_id, message, deps);
  } else if (message.document?.mime_type?.startsWith("image/")) {
    const { file_id, file_size, mime_type } = message.document;
    const readable =
      mime_type !== undefined &&
      DOCUMENT_IMAGE_TYPES.includes(mime_type) &&
      file_size !== undefined &&
      file_size <= MAX_DOCUMENT_BYTES;
    if (readable) await logPhoto(file_id, message, deps);
    else await reply(message, UNREADABLE_FILE, deps);
  } else if (message.text) {
    if (!message.reply_to_message) {
      // Before the follow-up check, so a saved name sent right after a meal is not a correction.
      const name = normaliseMealName(message.text);
      let saved = name === null ? null : await store.getSavedMeal(deps.db, chatId, name);
      // Only existing numbers are special: a correction such as a weight still reaches the model.
      const number = parseMealNumber(message.text);
      if (!saved && number !== null) {
        saved = await store.getSavedMealByNumber(deps.db, chatId, number);
      }
      if (saved) {
        await logSaved(saved, message.text, message, deps);
        return;
      }
      const recent = await store.getLatestMeal(deps.db, chatId);
      const age = recent ? message.date - recent.logged_at : -1;
      // After a recipe, a message such as "make it 6 portions" is about the recipe. Offering it
      // as a correction of the meal before the recipe could overwrite that meal.
      const recipe = await store.getLatestRecipe(deps.db, chatId);
      const recipeAge = recipe ? message.date - recipe.created_at : -1;
      const afterRecipe =
        recipe !== null &&
        recipeAge >= 0 &&
        recipeAge <= FOLLOW_UP_WINDOW_SECONDS &&
        (!recent || recipe.created_at >= recent.logged_at);
      if (recipe && afterRecipe) {
        await routeAfterRecipe(recipe, message.text, message, deps);
      } else if (recent && age >= 0 && age <= FOLLOW_UP_WINDOW_SECONDS) {
        await logFollowUp(recent, message.text, message, deps);
      } else {
        await logText(message.text, message, deps);
      }
      return;
    }
    const mealId = await store.findMealByMessage(
      deps.db,
      chatId,
      message.reply_to_message.message_id,
    );
    const meal = mealId === null ? null : await store.getMeal(deps.db, mealId);
    // A reply is meant as a correction. Logging it as a new meal when its target is gone
    // (undone, or never a meal) would add a meal the owner did not eat.
    if (meal) {
      await correctMeal(meal, message.text, message, deps);
    } else {
      const recipe = await store.findRecipeByMessage(
        deps.db,
        chatId,
        message.reply_to_message.message_id,
      );
      if (recipe) await changeRecipe(recipe, message.text, message, deps);
      else await reply(message, NO_MEAL_TO_CORRECT, deps);
    }
  }
}

async function handleCommand(
  command: ReturnType<typeof parseCommand>,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const { db, telegram, config } = deps;
  const chatId = message.chat.id;
  const today = localDate(message.date, config.timeZone);
  const send = (text: string) => telegram.sendMessage(chatId, text);

  switch (command?.name) {
    case "start":
    case "help":
      await telegram.sendMessage(chatId, helpText(), { html: true });
      return;
    case "today":
      await send(
        formatDaySummary(
          await store.mealsForDate(db, chatId, today),
          await store.totalsForDate(db, chatId, today),
          await store.getTargets(db, chatId),
        ),
      );
      return;
    case "week": {
      const from = addDays(today, -6);
      const rows = await store.totalsByDate(db, chatId, from, today);
      const byDate = new Map(rows.map((row) => [row.local_date, row]));
      const days = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(from, i);
        return { date, totals: byDate.get(date) ?? null };
      });
      await send(formatWeek(days));
      return;
    }
    case "undo": {
      const removed = await store.deleteLatestMeal(db, chatId);
      if (!removed) {
        await send("Nothing to undo.");
        return;
      }
      const totals = await store.totalsForDate(db, chatId, removed.local_date);
      const targets = await store.getTargets(db, chatId);
      await send(
        `Removed: ${removed.description} (${Math.round(removed.calories)} kcal, ${removed.protein_g} g protein).\n\n` +
          formatTotalsLine(dayLabel(removed.local_date, today), totals, targets),
      );
      return;
    }
    case "save": {
      const name = normaliseMealName(command.args.join(" "));
      if (name === null) {
        await send(SAVE_USAGE);
        return;
      }
      let meal: store.MealRow | null;
      let recipe: store.RecipeRow | null = null;
      if (message.reply_to_message) {
        const targetId = message.reply_to_message.message_id;
        const mealId = await store.findMealByMessage(db, chatId, targetId);
        meal = mealId === null ? null : await store.getMeal(db, mealId);
        if (!meal) recipe = await store.findRecipeByMessage(db, chatId, targetId);
        if (!meal && !recipe) {
          await send("That message isn't tied to a logged meal or a recipe.");
          return;
        }
      } else {
        meal = await store.getLatestMeal(db, chatId);
        const latest = await store.getLatestRecipe(db, chatId);
        if (latest && (!meal || latest.created_at >= meal.logged_at)) recipe = latest;
      }
      const source = recipe ? recipeValues(recipe) : meal;
      if (!source) {
        await send("Nothing logged yet to save.");
        return;
      }
      const { replaced, number } = await store.saveMeal(db, chatId, name, source, message.date);
      await send(formatSavedReply(name, source, replaced, number));
      return;
    }
    case "meals":
      await send(formatSavedMeals(await store.listSavedMeals(db, chatId)));
      return;
    case "forget": {
      const arg = command.args.join(" ");
      const number = parseMealNumber(arg);
      let name: string | null;
      if (number === null) {
        name = normaliseMealName(arg);
      } else {
        const saved = await store.getSavedMealByNumber(db, chatId, number);
        if (!saved) {
          await send(`No saved meal number ${number}. Send /meals for the list.`);
          return;
        }
        name = saved.name;
      }
      if (name === null) {
        await send(FORGET_USAGE);
        return;
      }
      await send(
        (await store.deleteSavedMeal(db, chatId, name))
          ? formatForgotReply(name, await store.listSavedMeals(db, chatId))
          : `No saved meal called "${name}". Send /meals for the list.`,
      );
      return;
    }
    case "plan": {
      const [arg, ...rest] = command.args;
      if (arg !== undefined) {
        const mainMeals = rest.length === 0 && /^\d+$/.test(arg) ? Number(arg) : NaN;
        // Written as a positive range check so that NaN fails it.
        if (!(mainMeals >= 1 && mainMeals <= 8)) {
          await send(PLAN_USAGE);
          return;
        }
        await store.setMainMeals(db, chatId, mainMeals);
      }
      const plan = await loadPlan(db, chatId);
      await send(formatPlan(plan.mainMeals, plan.daily, plan.result));
      return;
    }
    case "daily": {
      const arg = command.args.join(" ");
      if (!arg) {
        await send(formatDailyMeals(await store.listDailyMeals(db, chatId)));
        return;
      }
      const number = parseMealNumber(arg);
      let saved: store.SavedMealRow | null;
      if (number === null) {
        const name = normaliseMealName(arg);
        if (name === null) {
          await send(DAILY_USAGE);
          return;
        }
        saved = await store.getSavedMeal(db, chatId, name);
        if (!saved) {
          await send(`No saved meal called "${name}". Send /meals for the list.`);
          return;
        }
      } else {
        saved = await store.getSavedMealByNumber(db, chatId, number);
        if (!saved) {
          await send(`No saved meal number ${number}. Send /meals for the list.`);
          return;
        }
      }
      const daily = saved.daily === 0;
      await store.setSavedMealDaily(db, chatId, saved.name, daily);
      const { result } = await loadPlan(db, chatId);
      await send(formatDailyReply(saved.name, daily, result));
      return;
    }
    case "recipe": {
      // Taken from the message text rather than the arguments, to keep its line breaks.
      const request = (message.text ?? "").trim().replace(/^\S+\s*/, "");
      if (!request) {
        await send(RECIPE_USAGE);
        return;
      }
      await makeRecipe(request, message, deps);
      return;
    }
    case "goal": {
      if (command.args.length === 0) {
        const targets = await store.getTargets(db, chatId);
        await send(
          targets?.calories != null && targets.protein_g != null
            ? `Daily targets: ${targets.calories.toLocaleString("en-US")} kcal, ${targets.protein_g} g protein.`
            : `No targets set. ${GOAL_USAGE}`,
        );
        return;
      }
      const [calories, protein, ...rest] = command.args.map((arg) =>
        /^\d+$/.test(arg) ? Number(arg) : NaN,
      );
      // Written as positive range checks so that NaN and undefined fail them.
      const valid =
        rest.length === 0 &&
        calories !== undefined &&
        calories >= 500 &&
        calories <= 10000 &&
        protein !== undefined &&
        protein >= 10 &&
        protein <= 500;
      if (!valid) {
        await send(GOAL_USAGE);
        return;
      }
      await store.setTargets(db, chatId, calories, protein);
      await send(
        `Daily targets set: ${calories.toLocaleString("en-US")} kcal, ${protein} g protein.`,
      );
      return;
    }
    case "summary": {
      const settings = await store.getChatSettings(db, chatId);
      const current = settings?.summary_minutes ?? config.defaultSummaryMinutes;
      const [arg, ...rest] = command.args;
      if (arg === undefined) {
        // The bare command is a toggle; the reply always states the resulting state.
        const turnOn = settings?.summary_enabled === 0;
        await store.setSummaryEnabled(db, chatId, turnOn);
        await send(
          turnOn
            ? `Daily summary on, at ${formatClock(current)} (${config.timeZone} time).`
            : "Daily summary off. Send /summary to turn it back on.",
        );
        return;
      }
      const minutes = rest.length === 0 ? parseClock(arg) : null;
      if (minutes === null) {
        await send(SUMMARY_USAGE);
        return;
      }
      // One summary a day: if today's time has already been handled, or the new time has
      // already passed, the new time first applies tomorrow.
      const nowMinutes = localMinutes(new Date(message.date * 1000), config.timeZone);
      const sendsToday = settings?.last_summary_date !== today && minutes > nowMinutes;
      await store.setSummaryTime(
        db,
        chatId,
        minutes,
        sendsToday ? (settings?.last_summary_date ?? null) : today,
      );
      await send(
        `Daily summary set to ${formatClock(minutes)}${sendsToday ? "" : ", starting tomorrow"}.`,
      );
      return;
    }
    default:
      await send("Unknown command. Send /help for the list.");
  }
}

async function logPhoto(fileId: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const estimate = await tryEstimate(message, deps, async () => {
    const { bytes, mediaType } = await deps.telegram.downloadFile(fileId);
    const base64 = Buffer.from(bytes).toString("base64");
    return deps.estimator.estimate({ image: { base64, mediaType }, text: message.caption });
  });
  if (estimate) await logMeal(estimate, "photo", message.caption ?? null, message, deps);
}

async function logText(
  text: string,
  message: TelegramMessage,
  deps: Deps,
  afterRecipe = false,
): Promise<void> {
  const estimate = await tryEstimate(message, deps, () => deps.estimator.estimate({ text }));
  if (!estimate) return;
  await logMeal(
    estimate,
    "text",
    text,
    message,
    deps,
    afterRecipe ? NOT_A_MEAL_AFTER_RECIPE : NOT_A_MEAL,
  );
}

/** Log a saved meal again. Its stored values are used as they are, without the model. */
async function logSaved(
  saved: store.SavedMealRow,
  userText: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const date = localDate(message.date, deps.config.timeZone);
  const values: store.MealUpdate = {
    description: saved.description,
    calories: saved.calories,
    protein_g: saved.protein_g,
    confidence: saved.confidence,
    note: saved.note,
    items_json: saved.items_json,
  };
  const mealId = await store.insertMeal(deps.db, {
    ...values,
    chat_id: message.chat.id,
    local_date: date,
    logged_at: message.date,
    // The meals table allows only 'photo' and 'text'.
    source: "text",
    user_text: userText,
  });
  await replyWithEstimate(mealId, store.rowToEstimate(saved), values, date, message, deps);
}

/**
 * Handle text sent shortly after a meal without replying to it. People type a correction as
 * a plain message, and logging that as a new meal counts the food twice, so the model decides
 * whether the text corrects the recent meal or describes another one.
 */
async function logFollowUp(
  recent: store.MealRow,
  text: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const result = await tryEstimate(message, deps, () =>
    deps.estimator.interpret({
      text,
      previous: store.rowToEstimate(recent),
      minutesAgo: Math.round((message.date - recent.logged_at) / 60),
    }),
  );
  if (!result) return;
  if (result.estimate.is_meal && result.target === "previous_meal") {
    await applyCorrection(recent, result.estimate, message, deps);
  } else {
    await logMeal(result.estimate, "text", text, message, deps);
  }
}

/** The chat's number of main meals, its daily meals, and what each main meal should come to. */
async function loadPlan(
  db: D1Database,
  chatId: number,
): Promise<{ mainMeals: number; daily: store.SavedMealRow[]; result: MealAim }> {
  const mainMeals = (await store.getChatSettings(db, chatId))?.main_meals ?? DEFAULT_MAIN_MEALS;
  const daily = await store.listDailyMeals(db, chatId);
  const result = mealAim(await store.getTargets(db, chatId), daily, mainMeals);
  return { mainMeals, daily, result };
}

/** Reply with a recipe sized to the chat's plan, and keep it so a portion can be saved. */
async function makeRecipe(request: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const startedAt = clock(deps);
  const plan = (await loadPlan(deps.db, message.chat.id)).result;
  await cookRecipe(
    {
      request,
      plan,
      startedAt,
      run: () => deps.estimator.recipe({ request, aim: plan.aim }),
      failed: RECIPE_FAILED,
      unusable: NOT_A_RECIPE,
    },
    message,
    deps,
  );
}

/**
 * Handle text sent right after a recipe without replying to it. People type "no egg" as a
 * plain message, and treating that as a meal to log is never what they meant, so the model
 * decides whether it changes the recipe or describes something eaten.
 */
async function routeAfterRecipe(
  row: store.RecipeRow,
  text: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const startedAt = clock(deps);
  await showTyping(message, deps);
  let kind: AfterRecipeKind;
  try {
    kind = await deps.estimator.routeAfterRecipe({
      text,
      title: row.title,
      ingredients: (storedRecipe(row)?.recipe.ingredients ?? []).map((item) => item.name),
    });
  } catch (error) {
    // Unknown, so take the path that cannot alter anything: a meal estimate says so itself
    // when the text is not a meal.
    console.error("Routing after a recipe failed", error);
    kind = "meal";
  }
  if (kind === "recipe_change") await changeRecipe(row, text, message, deps, startedAt);
  else if (kind === "meal") await logText(text, message, deps, true);
  else await reply(message, NOT_A_MEAL_AFTER_RECIPE, deps);
}

/** Reply with a changed version of a recipe, kept alongside the one it was made from. */
async function changeRecipe(
  row: store.RecipeRow,
  change: string,
  message: TelegramMessage,
  deps: Deps,
  // Passed when work was already done for this message, so the adjustment time limit counts it.
  startedAt = clock(deps),
): Promise<void> {
  const previous = storedRecipe(row);
  if (!previous) {
    await reply(message, TOO_OLD_TO_CHANGE, deps);
    return;
  }
  const { request, recipe } = previous;
  const plan = (await loadPlan(deps.db, message.chat.id)).result;
  await cookRecipe(
    {
      request: `${request}\nChange: ${change}`,
      plan,
      startedAt,
      run: () => deps.estimator.reviseRecipe({ request, recipe, change, aim: plan.aim }),
      failed: CHANGE_FAILED,
      unusable: CHANGE_NOT_APPLIED,
      updated: true,
      // The failure message says to try again, so a reply to it, or to the change that
      // failed, must reach this recipe again.
      onNoRecipe: async (answerId) => {
        await store.linkRecipeMessage(deps.db, message.chat.id, message.message_id, row.id);
        await store.linkRecipeMessage(deps.db, message.chat.id, answerId, row.id);
      },
    },
    message,
    deps,
  );
}

/** The request and full recipe kept with a row, or null if it has none that can be read. */
function storedRecipe(row: store.RecipeRow): { request: string; recipe: Recipe } | null {
  if (row.request === null || row.recipe_json === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(row.recipe_json);
  } catch {
    return null;
  }
  const parsed = RecipeSchema.safeParse(json);
  return parsed.success ? { request: row.request, recipe: parsed.data } : null;
}

/**
 * Get a recipe from the model, bring it closer to the aim if needed, reply with it and store it.
 * `request` is stored with the recipe. `failed` is sent if the call fails, `unusable` if what
 * comes back is not a recipe.
 */
async function cookRecipe(
  job: {
    request: string;
    plan: MealAim;
    startedAt: number;
    run: () => Promise<Recipe>;
    failed: string;
    unusable: string;
    updated?: boolean;
    /** Called with the id of the bot's answer when no recipe could be produced. */
    onNoRecipe?: (answerId: number) => Promise<void>;
  },
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await showTyping(message, deps);
  let first: Recipe | null = null;
  try {
    first = await job.run();
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Estimate failed (${reason})`, error);
  }
  if (!first || !isUsable(first)) {
    const sent = await reply(message, first ? job.unusable : job.failed, deps);
    await job.onNoRecipe?.(sent.message_id);
    return;
  }
  const { aim, reason } = job.plan;
  // Portions the user chose are theirs to keep, even when they miss the aim.
  const target = first.user_set_portions ? null : aim;
  const recipe =
    target && clock(deps) - job.startedAt <= ADJUST_ONLY_WITHIN_MS
      ? await adjustToAim(job.request, first, target, message, deps)
      : first;
  const { portions, batch, portion, items } = portionRecipe(recipe);
  const text = formatRecipeReply({
    title: recipe.title,
    portions,
    portion,
    batch,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
    note: recipe.note,
    aim,
    noAimReason: reason,
    missedAim: target !== null && aimError(portion, target) > AIM_TOLERANCE,
    updated: job.updated,
  });
  const sent = await reply(message, text, deps);
  await store.insertRecipe(deps.db, {
    chat_id: message.chat.id,
    request_message_id: message.message_id,
    reply_message_id: sent.message_id,
    created_at: message.date,
    title: recipe.title,
    portions,
    calories: portion.calories,
    protein_g: portion.protein_g,
    items_json: JSON.stringify(items),
    request: job.request,
    recipe_json: JSON.stringify(recipe),
  });
}

/**
 * If a portion misses the aim, ask once for corrected amounts. The original is returned
 * unless the new recipe is closer, including when the call fails.
 */
async function adjustToAim(
  request: string,
  recipe: Recipe,
  aim: PortionAim,
  message: TelegramMessage,
  deps: Deps,
): Promise<Recipe> {
  const { portion } = portionRecipe(recipe);
  const error = aimError(portion, aim);
  if (error <= AIM_TOLERANCE) return recipe;
  await showTyping(message, deps);
  try {
    const adjusted = await deps.estimator.adjustRecipe({ request, recipe, portion, aim });
    const closer = isUsable(adjusted) && aimError(portionRecipe(adjusted).portion, aim) < error;
    return closer ? adjusted : recipe;
  } catch (failure) {
    console.error("Recipe adjustment failed", failure);
    return recipe;
  }
}

function isUsable(recipe: Recipe): boolean {
  return recipe.is_recipe && recipe.ingredients.length > 0;
}

function clock(deps: Deps): number {
  return (deps.now ?? Date.now)();
}

async function showTyping(message: TelegramMessage, deps: Deps): Promise<void> {
  // The indicator is cosmetic, so its failure must not lose the meal.
  await deps.telegram
    .sendChatAction(message.chat.id, "typing")
    .catch((error: unknown) => console.error("sendChatAction failed", error));
}

/**
 * Show "typing", run the estimate, and tell the chat if it fails (returning null).
 * `correcting` is the meal being corrected, if any: the failure messages are linked to it,
 * so a retry sent as a reply to them still corrects that meal. `failed` is what the chat is
 * told when there is no meal being corrected.
 */
async function tryEstimate<T>(
  message: TelegramMessage,
  deps: Deps,
  run: () => Promise<T>,
  correcting?: store.MealRow,
  failed = ESTIMATE_FAILED,
): Promise<T | null> {
  await showTyping(message, deps);
  try {
    return await run();
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Estimate failed (${reason})`, error);
    if (correcting) {
      await store.linkMessage(deps.db, message.chat.id, message.message_id, correcting.id);
      const sent = await reply(message, CORRECTION_FAILED, deps);
      await store.linkMessage(deps.db, message.chat.id, sent.message_id, correcting.id);
    } else {
      await reply(message, failed, deps);
    }
    return null;
  }
}

async function logMeal(
  estimate: MealEstimate,
  source: store.MealRow["source"],
  userText: string | null,
  message: TelegramMessage,
  deps: Deps,
  notAMeal = NOT_A_MEAL,
): Promise<void> {
  if (!estimate.is_meal) {
    await reply(message, notAMeal, deps);
    return;
  }
  const chatId = message.chat.id;
  const date = localDate(message.date, deps.config.timeZone);
  const values = mealValues(estimate);
  const mealId = await store.insertMeal(deps.db, {
    ...values,
    chat_id: chatId,
    local_date: date,
    logged_at: message.date,
    source,
    user_text: userText,
  });
  await replyWithEstimate(mealId, estimate, values, date, message, deps);
}

async function correctMeal(
  meal: store.MealRow,
  correction: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const estimate = await tryEstimate(
    message,
    deps,
    () => deps.estimator.revise(store.rowToEstimate(meal), correction),
    meal,
  );
  if (!estimate) return;
  if (!estimate.is_meal) {
    const sent = await reply(
      message,
      "I didn't understand that correction, so the meal is unchanged.",
      deps,
    );
    await store.linkMessage(deps.db, message.chat.id, message.message_id, meal.id);
    await store.linkMessage(deps.db, message.chat.id, sent.message_id, meal.id);
    return;
  }
  await applyCorrection(meal, estimate, message, deps);
}

/** Replace a meal's estimate in place and reply with the result. */
async function applyCorrection(
  meal: store.MealRow,
  estimate: MealEstimate,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const values = mealValues(estimate);
  await store.updateMeal(deps.db, meal.id, values);
  await replyWithEstimate(meal.id, estimate, values, meal.local_date, message, deps, true);
}

/** Reply with the estimate and the day's totals, then link both messages to the meal. */
async function replyWithEstimate(
  mealId: number,
  estimate: MealEstimate,
  values: store.MealUpdate,
  date: string,
  message: TelegramMessage,
  deps: Deps,
  updated = false,
): Promise<void> {
  const chatId = message.chat.id;
  // Linked before replying, so the meal stays correctable even if the reply fails to send.
  await store.linkMessage(deps.db, chatId, message.message_id, mealId);
  const text = formatEstimateReply({
    meal: { ...estimate, calories: values.calories, protein_g: values.protein_g },
    dayLabel: dayLabel(date, localDate(message.date, deps.config.timeZone)),
    totals: await store.totalsForDate(deps.db, chatId, date),
    targets: await store.getTargets(deps.db, chatId),
    updated,
  });
  const sent = await reply(message, text, deps);
  await store.linkMessage(deps.db, chatId, sent.message_id, mealId);
}

/** Stored columns for an estimate, with totals summed from its items. */
function mealValues(estimate: MealEstimate): store.MealUpdate {
  const sum = (key: "calories" | "protein_g") =>
    estimate.items.reduce((total, item) => total + item[key], 0);
  return {
    description: estimate.description,
    calories: Math.round(sum("calories")),
    protein_g: Math.round(sum("protein_g") * 10) / 10,
    confidence: estimate.confidence,
    note: estimate.note,
    items_json: JSON.stringify(estimate.items),
  };
}

/** The saved-meal values for one portion of a recipe. */
function recipeValues(recipe: store.RecipeRow): store.MealUpdate {
  return {
    description: recipe.title,
    calories: recipe.calories,
    protein_g: recipe.protein_g,
    confidence: "medium",
    note:
      recipe.portions === 1
        ? "One portion of a recipe."
        : `One of ${recipe.portions} portions of a recipe.`,
    items_json: recipe.items_json,
  };
}

function dayLabel(date: string, today: string): string {
  return date === today ? "Today" : formatDateLabel(date);
}

function reply(message: TelegramMessage, text: string, deps: Deps) {
  return deps.telegram.sendMessage(message.chat.id, text, {
    replyToMessageId: message.message_id,
  });
}
