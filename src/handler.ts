import { handleGuest, handleOwnerCommand, isOwner, welcomeAgain } from "./access";
import { readAside, type CheckPayload, type SuggestPayload } from "./aside";
import { readStoredBody, type Body } from "./body";
import {
  isLogRequest,
  normaliseMealName,
  normalisePhrase,
  parseCommand,
  parseMealNumber,
  parseOptionChoice,
  parseWeight,
  parseYesNo,
  splitSavedMeal,
  isOnlyGoal,
  parseGoalNumbers,
} from "./commands";
import { nameDay, parseDay, splitDay } from "./day";
import * as store from "./db";
import {
  EstimateError,
  sourceUrl,
  type Estimator,
  type MealEstimate,
  type Remembering,
  type MealAnswer,
} from "./estimate";
import { buildExport, buildWeightExport, parseExportDays } from "./export";
import {
  formatCheckReply,
  formatCorrectionUndone,
  formatDailyMeals,
  formatDailyReply,
  formatDateLabel,
  formatDaySummary,
  formatEditedReply,
  formatEditUndone,
  formatEstimateReply,
  formatForgotReply,
  formatMacros,
  formatMemory,
  formatMemorySection,
  formatPlan,
  formatRecipeChangeReply,
  formatRecipeReply,
  formatSavedMeal,
  formatSavedMeals,
  formatSavedReply,
  formatSuggestions,
  formatTargetSuggestion,
  formatTotalsLine,
  formatWeek,
  formatWeightLogged,
  formatWeightTrend,
  helpText,
  shownOptions,
  type MemorySection,
  type LightReason,
} from "./format";
import { addFact, cleanFact, NOTE_LIMIT, noteIsFull } from "./learn";
import { sumIfKnown } from "./nutrition";
import {
  AIM_TOLERANCE,
  aimError,
  mealAim,
  mealBudget,
  portionRecipe,
  type MealAim,
  type PortionAim,
  type Recipe,
  type RecipeChange,
  type AfterRecipeKind,
  readStoredRecipe,
} from "./recipe";
import type { Suggestions } from "./suggest";
import { MISSING_GOAL, suggestTargets } from "./targets";
import type { TelegramApi, TelegramMessage, TelegramUpdate } from "./telegram";
import {
  addDays,
  describeInstant,
  formatClock,
  localDate,
  localMinutes,
  mealDate,
  parseClock,
} from "./time";
import { weightTrend } from "./weight";

export interface Deps {
  db: D1Database;
  telegram: TelegramApi;
  estimator: Estimator;
  config: {
    allowedUserId: number;
    /** What others send to be let in. Empty lets nobody in. */
    accessPassword: string;
    timeZone: string;
    /** Summary time, in minutes after local midnight, for a chat that has not chosen one. */
    defaultSummaryMinutes: number;
  };
  /** Clock in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

/** A message, or a tap on a shortcut, which has no message in the chat. */
type MessageOrTap = Omit<TelegramMessage, "message_id"> & { message_id?: number };

// All photos of an album go into one request, and a Worker has 128 MB of memory.
const MAX_ALBUM_BYTES = 20 * 1024 * 1024;
const ALBUM_TOO_LARGE = "Those files are too large together. Send them as photos instead of files.";
const FILE_LEFT_OUT =
  "Those files are too large together, so this one is left out. The meal is logged without it. Reply to correct it.";
const PHOTO_NOT_ADDED =
  "Couldn't add this photo. The meal is logged without it. Reply to correct it.";
// Cooking takes a while, so "log it" reaches back further than a correction.
const LOG_RECIPE_WINDOW_SECONDS = 12 * 60 * 60;
const SAVE_TO_LOG =
  "Nothing is logged yet. To log a portion, reply to this with /save dinner, then send dinner. Send any other food on its own.";
const DAY_USAGE = "Usage: /day 1 jan. Also /day yesterday or /day thursday.";

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const NOT_A_MEAL = "I couldn't find a meal in that. Send a photo or describe what you ate.";
const NOT_A_MEAL_AFTER_RECIPE =
  "I didn't understand that. Say what to change in the recipe, or what you ate.";
const COMMAND_IN_CAPTION =
  "Only /check works as a photo caption. Send other commands as text.";
const ESTIMATE_FAILED = "Couldn't estimate that. Try again, or describe it in more detail.";
const CORRECTION_FAILED = "Couldn't apply that correction. Reply again to retry.";
const NO_MEAL_TO_CORRECT =
  "That isn't a logged meal. To log something new, send it without replying.";
const NOT_SAVED_BY_TAP =
  "Your shortcut didn't send the name of a saved meal, so nothing was logged. /meals lists them.";
const ALREADY_LOGGED = "That one is already logged.";
const CHECK_REPLY_HINT =
  'Send "log it" to log that meal, say what to change in it, or /check another.';
// How long the bot waits for the answer to its question about body details.
const BODY_ANSWER_WINDOW_SECONDS = 10 * 60;
const BODY_ASK = [
  "In your next message, send your height, weight, age, sex, activity level and goal (such as lose weight, get lean, build muscle, body recomp or maintain).",
  "For example: 178 cm, 74 kg, 31, male, moderately active, get lean",
].join("\n");
const BODY_READY = "Send /targets for suggested daily targets.";
const NOTHING_TO_LOG = "Nothing to log. Describe what you ate, or /check a meal first.";
const WHICH_OPTION = "Which one? Send its number.";
const OPTION_REPLY_HINT = "To log one of these, send its number.";
const CANNOT_LISTEN = "I can't listen to or watch that. Type what you ate, or send a photo.";
const EDIT_NOT_FOLLOWED = "I can't follow edits to that message. Send it again as a new one.";
// From this time on, the next main meal is taken to be the day's last.
const LAST_MEAL_FROM_MINUTES = 17 * 60;
const UNREADABLE_FILE = "I can't read that file. Send it as a photo instead.";
const CHECK_USAGE = "Usage: /check mcspicy meal upsize, or send a photo with /check as its caption.";
const SUGGEST_USAGE = "Usage: /suggest mcdonalds";
const SEARCH_OFF = "Web search is off, so I can't look up menus.";
const SUGGEST_FAILED = "Couldn't look that up. Try again, or check the name.";
const NO_MENU = "I couldn't find a menu for that. Try the full name, or add the city.";
// Telegram re-encodes photos as JPEG, but a file arrives as it is, and Claude reads only these.
const DOCUMENT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
// A message sent this soon after a meal may be a correction of it, even without a reply.
const FOLLOW_UP_WINDOW_SECONDS = 60 * 60;
const SUMMARY_USAGE = "Usage: /summary 2300 sets the time. /summary turns it off or on.";
const EXPORT_USAGE = "Usage: /export sends every meal. /export 30 sends the last 30 days.";
const EXPORT_FAILED = "Couldn't send the export. Try again.";
const GOAL_USAGE = "Usage: /goal 1950 150 (500-10,000 kcal, 10-500 g protein)";
const GOAL_RANGE = "Calories can be 500 to 10,000 and protein 10 to 500 g. Nothing was changed.";
const GOAL_TOO_MANY = "Only calories and protein can have targets, for example /goal 2200 165.";
const SAVE_USAGE =
  "Usage: /save breakfast saves the last meal or recipe, or the one you reply to. Names are up to 40 characters, not just a number.";
const UNDO_USAGE =
  "Usage: /undo undoes the last correction, or removes the last meal. /undo 2 removes meal 2 in /today, /undo 1 jan 2 meal 2 in /day 1 jan.";
const FORGET_USAGE = "Usage: /forget breakfast, or its number in /meals";
const EDIT_USAGE =
  "Usage: /edit breakfast no butter changes a saved meal, by its name or its number in /meals. /edit breakfast shows what is in it.";
const EDIT_UNKNOWN =
  "I don't know that saved meal. Start with its name or number, for example /edit breakfast no butter. /meals lists them.";
const EDIT_FAILED = "Couldn't make that change. Your saved meal is as it was. Try again.";
const RECIPE_USAGE =
  'Usage: /recipe japanese curry 840g chicken breast. You can add "4 portions" or "600 kcal each".';
const RECIPE_FAILED = "Couldn't make that recipe. Try again, or word it differently.";
const NOT_A_RECIPE =
  "I couldn't make a recipe from that. Name a dish, plus any ingredients you have.";
const CHANGE_FAILED = "Couldn't change that recipe. Try again, or word it differently.";
const CHANGE_NOT_APPLIED =
  "I couldn't apply that. Say what to change, for example: make it 6 portions. To log a portion, reply /save dinner, then send dinner.";
const TOO_OLD_TO_CHANGE = "That recipe is too old to change. Use /recipe to make a new one.";
// Texts that ask to see a recipe again, which needs no model call.
const FULL_RECIPE_REQUESTS = [
  "full recipe",
  "full",
  "recipe",
  "show recipe",
  "show full recipe",
  "whole recipe",
];
// The prompt asks for no more, but the schema cannot enforce it.
const MAX_ALTERNATIVES = 3;
// The webhook must answer in bounded time, so a slow first recipe call gets no second one.
const ADJUST_ONLY_WITHIN_MS = 30_000;
const PLAN_USAGE = "Usage: /plan 3 sets your main meals a day (1 to 8). /plan shows your plan.";
const DAILY_USAGE =
  "Usage: /daily oats, or its number, marks or unmarks a saved meal you eat every day.";
// Main meals in a day for a chat that has not set a number with /plan.
const DEFAULT_MAIN_MEALS = 3;
const MEMORY_SECTIONS: readonly MemorySection[] = ["food", "place", "recipes", "body"];
const MEMORY_USAGE =
  "Usage: /memory food my plates are 27 cm. Sections: food, place, recipes, body.";
const MEMORY_TOO_LONG = `Too long. The limit is ${NOTE_LIMIT} characters.`;
const BODY_UNREADABLE = "I couldn't read that into numbers just now. /targets will try again.";
const BODY_RETRY = "I couldn't read that just now. Send it again.";
const BODY_FULL = `That makes your body note too long. Send the whole note again with /memory body, in up to ${NOTE_LIMIT} characters.`;
const WEIGHT_USAGE = "Usage: /weight 74.2";
const NO_WEIGHT = "No weight logged. /weight 74.2 logs one.";
// The days, today included, within which an earlier weight is worth comparing with.
const WEIGHT_COMPARE_DAYS = 14;

/**
 * Handle one Telegram update.
 *
 * @param update The webhook payload.
 * @param deps Database, Telegram client, estimator and config.
 * @throws If the database or sending a message fails. Estimator and download
 *   failures are reported to the chat instead.
 */
export async function handleUpdate(update: TelegramUpdate, deps: Deps): Promise<void> {
  const isEdit = !update.message && update.edited_message !== undefined;
  // An edited message keeps the date it was sent on, which "yesterday" in it goes by.
  const message = update.message ?? update.edited_message;
  if (!message) return;
  const chatId = message.chat.id;
  const command = message.text?.startsWith("/") ? parseCommand(message.text) : null;

  // Open to anyone so the owner can find the value for ALLOWED_USER_ID.
  if (command?.name === "id" && message.from && !isEdit) {
    await deps.telegram.sendMessage(chatId, `Your Telegram user ID is ${message.from.id}.`);
    return;
  }

  if (!message.from || message.chat.type !== "private") return;
  if (!isOwner(message, deps) && !(await store.isMember(deps.db, message.from.id))) {
    if (!isEdit) await handleGuest(message, update.update_id, deps);
    return;
  }
  if (!(await store.claimUpdate(deps.db, update.update_id, Math.floor(Date.now() / 1000)))) return;
  if (!isEdit && (await welcomeAgain(message, deps))) return;

  // Everything below asks the model through an estimator that carries the owner's notes.
  const memory = await store.getMemory(deps.db, chatId);
  deps = {
    ...deps,
    estimator: deps.estimator.withMemory(
      {
        food: memory?.food ?? "",
        place: memory?.place ?? "",
        recipes: memory?.recipes ?? "",
      },
      {
        words: describeInstant(message.date, deps.config.timeZone),
        date: localDate(message.date, deps.config.timeZone),
      },
    ),
  };
  if (isEdit) {
    await handleEdit(message, deps);
    return;
  }

  // The bot may have just asked for body details. Whatever comes next ends the waiting, and
  // if it is a plain message sent soon enough, it is taken as the answer.
  const settings = await store.getChatSettings(deps.db, chatId);
  const askedAt = settings?.awaiting_body_at ?? null;
  if (askedAt !== null) {
    await store.setAwaitingBody(deps.db, chatId, null);
    const waited = message.date - askedAt;
    const plainText =
      message.text && !message.text.startsWith("/") && !message.reply_to_message
        ? message.text
        : null;
    if (
      plainText !== null &&
      waited >= 0 &&
      waited <= BODY_ANSWER_WINDOW_SECONDS &&
      (await answerBody(plainText, memory, message, deps))
    ) {
      return;
    }
  }

  // The same goes for its offer to change a saved meal.
  const offeredId = settings?.offered_meal_id ?? null;
  if (offeredId !== null) await store.setOfferedMeal(deps.db, chatId, null);
  if (await answerOffer(offeredId, message, deps)) return;

  const albumFile = message.media_group_id === undefined ? null : imageFile(message);
  if (message.media_group_id !== undefined && albumFile !== null) {
    await handleAlbumPhoto(message.media_group_id, albumFile, message, deps);
  } else if (message.text?.startsWith("/")) {
    await handleCommand(command, message, deps);
  } else if (message.caption?.trimStart().startsWith("/")) {
    await handleCaptionCommand(message, deps);
  } else if (message.photo?.length) {
    await logPhotos([largestPhoto(message.photo).file_id], message.caption, message, deps);
  } else if (message.document?.mime_type?.startsWith("image/")) {
    if (isReadableImage(message.document)) {
      await logPhotos([message.document.file_id], message.caption, message, deps);
    } else {
      await reply(message, UNREADABLE_FILE, deps);
    }
  } else if (message.text) {
    if (!message.reply_to_message) {
      // "1 jan: mcspicy" says itself that it is a meal of its own, whatever came before it.
      const dated = splitDay(message.text, localDate(message.date, deps.config.timeZone));
      if (dated) {
        await logForDay(dated.rest, message, deps);
        return;
      }
      // Right after a suggestion, a number on its own picks one of its options. At any other
      // time it means a saved meal, as below.
      if (
        parseOptionChoice(message.text, true) !== null &&
        (await suggestionIsCurrent(chatId, message.date, deps)) &&
        (await logFromAside(message.text, message, deps, true))
      ) {
        return;
      }
      // Before the follow-up check, so a saved name sent right after a meal is not a correction.
      const name = normaliseMealName(message.text);
      let saved = name === null ? null : await store.getSavedMeal(deps.db, chatId, name);
      // Only existing numbers are special: a correction such as a weight still reaches the model.
      const number = parseMealNumber(message.text);
      if (!saved && number !== null) {
        saved = await store.getSavedMealByNumber(deps.db, chatId, number);
      }
      if (saved) {
        await logSaved(saved, message, deps);
        return;
      }
      const recipe = await store.getLatestRecipe(deps.db, chatId);
      if (recipe && isLogRequest(message.text) && (await isLastThing(recipe, message, deps))) {
        await sayHowToLog(recipe, message, deps);
        return;
      }
      // "log it" is an instruction, never food: it must not reach the model as a possible
      // correction of the last meal.
      if (await logFromAside(message.text, message, deps)) return;
      const recent = await store.getLatestMeal(deps.db, chatId);
      const age = recent ? message.date - recent.logged_at : -1;
      // After a recipe, a message such as "make it 6 portions" is about the recipe. Offering it
      // as a correction of the meal before the recipe could overwrite that meal.
      const recipeAge = recipe ? message.date - recipe.created_at : -1;
      const afterRecipe =
        recipe !== null &&
        recipeAge >= 0 &&
        recipeAge <= FOLLOW_UP_WINDOW_SECONDS &&
        (!recent || recipe.created_at >= recent.logged_at);
      // After /check or /suggest, the next message is about that ("without fries", or what
      // was ordered). Offering it as a correction of the meal logged before could alter that
      // meal, so it is estimated as a new one, which says so itself when it is not a meal.
      const asideAt = (await store.getChatSettings(deps.db, chatId))?.last_aside_at ?? null;
      const asideAge = asideAt === null ? -1 : message.date - asideAt;
      // Storing a meal or a recipe clears the marker, so no comparison with them is needed.
      const afterAside =
        asideAt !== null && asideAge >= 0 && asideAge <= FOLLOW_UP_WINDOW_SECONDS;
      if (afterAside) {
        await handleAfterAside(message.text, message, deps);
      } else if (recipe && afterRecipe) {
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
      // "log it" on a meal that is logged is not a correction to send to the model.
      if (isLogRequest(message.text)) await reply(message, ALREADY_LOGGED, deps);
      else await correctMeal(meal, message.text, message, deps);
    } else {
      const recipe = await store.findRecipeByMessage(
        deps.db,
        chatId,
        message.reply_to_message.message_id,
      );
      if (!recipe) await replyWithoutTarget(message.reply_to_message.message_id, message, deps);
      else if (isLogRequest(message.text)) await sayHowToLog(recipe, message, deps);
      else if (asksForFullRecipe(message.text)) await resendRecipe(recipe, message, deps);
      else await changeRecipe(recipe, message.text, message, deps);
    }
  } else if (message.voice || message.audio || message.video || message.video_note) {
    await reply(message, CANNOT_LISTEN, deps);
  }
}

/**
 * Log one of the owner's saved meals for a shortcut on their phone. The answer goes to their
 * chat, as if they had typed the name there.
 *
 * @param text The saved meal's name.
 * @param deps Database, Telegram client and config.
 * @returns False if no saved meal has that name.
 * @throws If the database or sending a message fails. The meal may be logged by then.
 */
export async function logFromShortcut(text: string, deps: Deps): Promise<boolean> {
  const chatId = deps.config.allowedUserId;
  // A number is not taken: it moves to another meal when one before it is deleted.
  const name = normaliseMealName(text);
  const saved = name === null ? null : await store.getSavedMeal(deps.db, chatId, name);
  if (!saved) {
    // Not quoted: with a leaked key, someone could send the owner any text or link this way.
    await deps.telegram.sendMessage(chatId, NOT_SAVED_BY_TAP);
    return false;
  }
  const tap: MessageOrTap = {
    chat: { id: chatId, type: "private" },
    date: Math.floor((deps.now ?? Date.now)() / 1000),
  };
  await logSaved(saved, tap, deps);
  return true;
}

/** Handle the edit of an earlier message: one about a meal corrects that meal. */
async function handleEdit(message: TelegramMessage, deps: Deps): Promise<void> {
  const text = (message.text ?? message.caption)?.trim();
  if (!text) return;
  const mealId = await store.findMealByMessage(deps.db, message.chat.id, message.message_id);
  const meal = mealId === null ? null : await store.getMeal(deps.db, mealId);
  if (!meal) {
    await reply(message, EDIT_NOT_FOLLOWED, deps);
    return;
  }
  const link = await store.linkedText(deps.db, message.chat.id, message.message_id);
  if (link.text === null && !link.isFirst) {
    // A correction from before texts were kept: what the edit changed cannot be told.
    await reply(message, EDIT_NOT_FOLLOWED, deps);
    return;
  }
  const before = link.text ?? meal.user_text;
  // Telegram also reports edits that change nothing in the text.
  if (before?.trim() === text) return;
  const said = before ? `It said: "${before}". ` : "";
  await correctMeal(
    meal,
    `I edited my message about this meal. ${said}It now says: "${text}"`,
    message,
    deps,
  );
}

/**
 * Handle plain text sent after a /check or /suggest. After a check it may be about what was
 * checked. Anything else is a meal of its own.
 */
async function handleAfterAside(text: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const row = await store.getLatestAside(deps.db, message.chat.id);
  const aside = row && row.meal_id === null ? readAside(row) : null;
  if (row && aside?.kind === "check") await followUpCheck(row, aside, text, false, message, deps);
  else await logText(text, message, deps);
}

/**
 * Handle text about a check that is not logged: a change to it ("double chicken") gives a new
 * check, and having eaten it logs it. `isReply` is for a reply to the check, in which other food
 * is not expected.
 */
async function followUpCheck(
  row: store.AsideRow,
  check: CheckPayload,
  text: string,
  isReply: boolean,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const result = await tryEstimate(message, deps, () =>
    deps.estimator.interpret({
      text,
      previous: check.estimate,
      minutesAgo: Math.round((message.date - row.created_at) / 60),
      checked: true,
    }),
  );
  if (!result) return;
  const { target, estimate } = result;
  if (isReply && (target === "new_meal" || !estimate.is_meal)) {
    await reply(message, CHECK_REPLY_HINT, deps);
  } else if (estimate.is_meal && target === "previous_meal") {
    await showCheck(estimate, changedCheck(check, text), message, deps);
  } else if (estimate.is_meal && target === "ate_checked") {
    const { source, user_text } = changedCheck(check, text);
    // Marked, so that a "log it" after this does not log it again.
    const onStored = (mealId: number) => store.markAsideLogged(deps.db, row.id, mealId);
    const day = estimate.days_ago === undefined ? check.day : undefined;
    await logMeal(estimate, source, user_text, message, deps, NOT_A_MEAL, onStored, day);
  } else {
    await logMeal(estimate, "text", text, message, deps);
  }
  if (estimate.is_meal) await learn("food", estimate.remember, message, deps);
}

/** What to log a check as after a change to it was asked for. */
function changedCheck(check: CheckPayload, change: string): LogAs {
  const user_text = [check.user_text, change].filter(Boolean).join("; ");
  return { source: check.source, user_text, ...(check.day ? { day: check.day } : {}) };
}

/** What a check is logged as, besides its estimate. */
type LogAs = Omit<CheckPayload, "estimate">;

/**
 * Handle a text reply to a message that is neither a meal's nor a recipe's: it can only log
 * from a /check or /suggest.
 */
async function replyWithoutTarget(
  targetId: number,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const row = await store.findAsideByMessage(deps.db, message.chat.id, targetId);
  const aside = row && readAside(row);
  const text = message.text ?? "";
  if (!row || !aside) {
    // The bot's own "Which one?" and similar answers are not tied to anything, so a number
    // or "log it" replied to them goes to what was last checked or suggested.
    if (!(await logFromAside(text, message, deps, true))) {
      await reply(message, NO_MEAL_TO_CORRECT, deps);
    }
  } else if (aside.kind === "check") {
    if (isLogRequest(text)) {
      await logCheck(row, aside, message, deps);
      return;
    }
    // Once logged, it is the meal that a change is about.
    const meal = row.meal_id === null ? null : await store.getMeal(deps.db, row.meal_id);
    if (meal) await correctMeal(meal, text, message, deps);
    else await followUpCheck(row, aside, text, true, message, deps);
  } else {
    const choice = parseOptionChoice(text);
    if (choice !== null) await logOption(aside, choice, message, deps);
    else await reply(message, isLogRequest(text) ? WHICH_OPTION : OPTION_REPLY_HINT, deps);
  }
}

/**
 * Whether the last thing the owner did was get suggestions: within the hour, and with no
 * meal or recipe stored since (storing one clears the marker).
 */
async function suggestionIsCurrent(chatId: number, now: number, deps: Deps): Promise<boolean> {
  const marker = (await store.getChatSettings(deps.db, chatId))?.last_aside_at ?? null;
  if (marker === null || now - marker < 0 || now - marker > FOLLOW_UP_WINDOW_SECONDS) return false;
  const row = await store.getLatestAside(deps.db, chatId);
  return row !== null && readAside(row)?.kind === "suggest";
}

/**
 * Handle a message that asks to log what the last /check or /suggest showed: "log it", or
 * "log 2" for a suggested option. Returns false, having done nothing, for any other text.
 * It goes by the last check or suggestion of the past hour, whether or not a meal was logged
 * since, so a second "log it" is told that it is already logged.
 */
async function logFromAside(
  text: string,
  message: TelegramMessage,
  deps: Deps,
  // A number on its own means a saved meal in a plain message, and an option in a reply.
  bareNumber = false,
): Promise<boolean> {
  const choice = parseOptionChoice(text, bareNumber);
  const asksToLog = isLogRequest(text);
  if (choice === null && !asksToLog) return false;
  // A /check or /suggest that showed nothing leaves an empty row (see keepNothing), so the
  // latest row is always the last command, and "log it" cannot reach back past a failure.
  const row = await store.getLatestAside(deps.db, message.chat.id);
  const age = row ? message.date - row.created_at : -1;
  const aside = row && age >= 0 && age <= FOLLOW_UP_WINDOW_SECONDS ? readAside(row) : null;
  if (!row || !aside) {
    // Without something to log, "log 2" is ordinary text; "log it" is still not food.
    if (!asksToLog) return false;
    await reply(message, NOTHING_TO_LOG, deps);
  } else if (aside.kind === "check") {
    if (!asksToLog) return false;
    await logCheck(row, aside, message, deps);
  } else if (choice !== null) {
    await logOption(aside, choice, message, deps);
  } else {
    await reply(message, WHICH_OPTION, deps);
  }
  return true;
}

/** Log a checked meal with the numbers that were shown, once. */
async function logCheck(
  row: store.AsideRow,
  { estimate, source, user_text, day }: CheckPayload,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  if (row.meal_id !== null) {
    await reply(message, ALREADY_LOGGED, deps);
    return;
  }
  // Marked as soon as the meal is stored, so a reply that fails to send cannot lead to a
  // second copy.
  const onStored = (mealId: number) => store.markAsideLogged(deps.db, row.id, mealId);
  await logMeal(estimate, source, user_text, message, deps, NOT_A_MEAL, onStored, day);
}

/** Log one of the suggested options, by its number in the answer. */
async function logOption(
  { restaurant, options }: SuggestPayload,
  choice: number,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const option = options[choice - 1];
  if (!option) {
    const offered =
      options.length === 1
        ? "The only option is 1."
        : `Send a number from 1 to ${options.length}.`;
    await reply(message, `There is no option ${choice}. ${offered}`, deps);
    return;
  }
  const { name, calories, protein_g, carbs_g, fat_g, estimated } = option;
  let caveat = "";
  if (estimated) caveat = " Estimated figures.";
  else if (option.carbs_fat_estimated) caveat = " Carbs and fat are estimates.";
  const estimate: MealEstimate = {
    is_meal: true,
    description: name,
    // A menu gives no weight.
    items: [{ name, grams: 0, calories, protein_g, carbs_g, fat_g }],
    confidence: estimated ? "low" : "high",
    note: `From ${restaurant}.${caveat}`,
    source: "",
  };
  await logMeal(estimate, "text", message.text ?? null, message, deps);
}

/** Handle a photo or file whose caption is a command. Only /check works that way. */
async function handleCaptionCommand(message: TelegramMessage, deps: Deps): Promise<void> {
  const caption = message.caption ?? "";
  const { photo, document } = message;
  if (parseCommand(caption)?.name === "check") {
    if (photo?.length) {
      await checkPhotos([largestPhoto(photo).file_id], afterCommand(caption), message, deps);
      return;
    }
    if (document) {
      if (isReadableImage(document)) {
        await checkPhotos([document.file_id], afterCommand(caption), message, deps);
      } else {
        await reply(message, UNREADABLE_FILE, deps);
      }
      return;
    }
  }
  // A captioned photo is otherwise logged as eaten, which is wrong for, say, "/recipe ...".
  await reply(message, COMMAND_IN_CAPTION, deps);
}

/** A message's photo or readable image file, or null if it has neither. */
function imageFile({ photo, document }: TelegramMessage): { id: string; bytes: number } | null {
  if (photo?.length) {
    const { file_id, file_size } = largestPhoto(photo);
    return { id: file_id, bytes: file_size ?? 0 };
  }
  if (!document || !isReadableImage(document)) return null;
  return { id: document.file_id, bytes: document.file_size ?? 0 };
}

/**
 * Handle one photo of several that were sent together: they are one meal, or one /check.
 *
 * Telegram sends the next message of a chat only once this one is answered, so there is no
 * waiting for the others. The first photo is logged, and each one after it is added to that
 * meal by estimating again from all that have come.
 */
async function handleAlbumPhoto(
  groupId: string,
  file: { id: string; bytes: number },
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const { db } = deps;
  const chatId = message.chat.id;
  const earlier = await store.albumPhotos(db, chatId, groupId);
  const photo = {
    message_id: message.message_id,
    file_id: file.id,
    bytes: file.bytes,
    caption: message.caption ?? null,
  };
  const photos = [...earlier, photo];
  if (photos.reduce((sum, { bytes }) => sum + bytes, 0) > MAX_ALBUM_BYTES) {
    const logged = await albumMeal(earlier, chatId, deps);
    if (logged) await replyAbout(logged, FILE_LEFT_OUT, message, deps);
    else await reply(message, ALBUM_TOO_LARGE, deps);
    return;
  }
  await store.addAlbumPhoto(db, chatId, groupId, photo, message.date);
  const fileIds = photos.map(({ file_id }) => file_id);
  const text = photos.flatMap(({ caption }) => caption?.trim() || []).join("\n") || undefined;
  const meal = await albumMeal(earlier, chatId, deps);

  if (text?.startsWith("/")) {
    if (parseCommand(text)?.name === "check") {
      // The caption came with a later photo than the first, which was taken as eaten.
      if (meal) await store.deleteMeal(db, meal.id);
      await checkPhotos(fileIds, afterCommand(text), message, deps);
    } else if (message.caption) {
      await reply(message, COMMAND_IN_CAPTION, deps);
    }
  } else if (meal) {
    await addPhotoToMeal(meal, fileIds, text, message, deps);
  } else {
    await logPhotos(fileIds, text, message, deps);
  }
}

/** The meal that the earlier photos of an album were logged as, or null. */
async function albumMeal(
  photos: store.AlbumPhoto[],
  chatId: number,
  deps: Deps,
): Promise<store.MealRow | null> {
  for (const { message_id } of photos) {
    const mealId = await store.findMealByMessage(deps.db, chatId, message_id);
    if (mealId !== null) return store.getMeal(deps.db, mealId);
  }
  return null;
}

/** Estimate a meal again from all photos of its album. It is not a correction to undo. */
async function addPhotoToMeal(
  meal: store.MealRow,
  fileIds: string[],
  text: string | undefined,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await showTyping(message, deps);
  let answer: MealAnswer | null = null;
  try {
    answer = await estimatePhotos(fileIds, text, deps);
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Adding a photo to a meal failed (${reason})`, error);
  }
  if (!answer?.is_meal) {
    await replyAbout(meal, PHOTO_NOT_ADDED, message, deps);
    return;
  }
  const { remember: _remember, days_ago, ...estimate } = answer;
  const values = mealValues(estimate);
  // The caption that names the day may have come with any of the photos.
  const named = splitDay(text ?? "", localDate(message.date, deps.config.timeZone));
  let date = meal.local_date;
  if (named) date = countedDay(named.date, message, deps);
  else if (days_ago) date = eatenOn(days_ago, message, deps);
  await store.updateMeal(deps.db, meal.id, values);
  await store.moveMeal(deps.db, meal.id, date);
  await replyWithEstimate(meal.id, estimate, values, date, message, deps, "photo");
}

/** Reply with a text about a meal, so that a reply to it or to the message corrects the meal. */
async function replyAbout(
  meal: store.MealRow,
  text: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await store.linkMessage(deps.db, message.chat.id, message.message_id, meal.id);
  const sent = await reply(message, text, deps);
  await store.linkMessage(deps.db, message.chat.id, sent.message_id, meal.id);
}

/** Say how to log a recipe. A /save in reply to that is about this recipe, whatever came since. */
async function sayHowToLog(
  recipe: store.RecipeRow,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const sent = await reply(message, SAVE_TO_LOG, deps);
  await store.linkRecipeMessage(deps.db, message.chat.id, sent.message_id, recipe.id);
}

/** Whether a recipe is the last thing the owner had from the bot, within the past hours. */
async function isLastThing(
  recipe: store.RecipeRow,
  message: TelegramMessage,
  deps: Deps,
): Promise<boolean> {
  const meal = await store.getLatestMeal(deps.db, message.chat.id);
  const aside = await store.getLatestAside(deps.db, message.chat.id);
  const later = Math.max(meal?.logged_at ?? 0, aside?.created_at ?? 0);
  const age = message.date - recipe.created_at;
  return later <= recipe.created_at && age >= 0 && age <= LOG_RECIPE_WINDOW_SECONDS;
}

function largestPhoto(photos: NonNullable<TelegramMessage["photo"]>) {
  return photos.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
}

/** Whether a file is an image of a type and size that can be estimated from. */
function isReadableImage({ mime_type, file_size }: NonNullable<TelegramMessage["document"]>) {
  return (
    mime_type !== undefined &&
    DOCUMENT_IMAGE_TYPES.includes(mime_type) &&
    file_size !== undefined &&
    file_size <= MAX_DOCUMENT_BYTES
  );
}

/** What follows the command, taken from the whole text to keep its line breaks. */
function afterCommand(text: string): string {
  return text.trim().replace(/^\S+\s*/, "");
}

async function handleCommand(
  command: ReturnType<typeof parseCommand>,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const { db, telegram, config } = deps;
  const chatId = message.chat.id;
  const today = mealDate(message.date, config.timeZone);
  const send = (text: string) => telegram.sendMessage(chatId, text);

  if (isOwner(message, deps) && (await handleOwnerCommand(command, message, deps))) return;

  switch (command?.name) {
    case "start":
    case "help": {
      const isNew = command.name === "start" && (await store.getTargets(db, chatId)) === null;
      await telegram.sendMessage(chatId, helpText(isNew), { html: true });
      return;
    }
    case "today":
      await send(await daySummary(today, message, deps));
      return;
    case "day": {
      const date = typedDay(afterCommand(message.text ?? ""), message, deps);
      if (date === null) {
        await send(DAY_USAGE);
        return;
      }
      await send(await daySummary(date, message, deps));
      return;
    }
    case "week": {
      const from = addDays(today, -6);
      const rows = await store.totalsByDate(db, chatId, from, today);
      const byDate = new Map(rows.map((row) => [row.local_date, row]));
      const days = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(from, i);
        return { date, totals: byDate.get(date) ?? null };
      });
      // Weights are dated by the calendar.
      const date = localDate(message.date, config.timeZone);
      const weights = await store.weightsSince(db, chatId, addDays(date, 1 - WEIGHT_COMPARE_DAYS));
      await send(formatWeek(days, weightTrend(weights, date)));
      return;
    }
    case "export": {
      const days = parseExportDays(command.args);
      if (days === null) {
        await send(EXPORT_USAGE);
        return;
      }
      const from = days === "all" ? null : addDays(today, 1 - days);
      const meals = await store.mealsSince(db, chatId, from);
      const weights = await store.weightsSince(db, chatId, from ?? "");
      if (meals.length === 0 && weights.length === 0) {
        await send(from ? `No meals logged since ${formatDateLabel(from)}.` : "No meals logged yet.");
        return;
      }
      const files = [
        ...(meals.length > 0 ? buildExport(meals, config.timeZone) : []),
        ...(weights.length > 0 ? [buildWeightExport(weights)] : []),
      ];
      try {
        for (const { name, caption, content } of files) {
          await telegram.sendDocument(chatId, { name, content, mediaType: "text/csv" }, caption);
        }
      } catch (error) {
        console.error("Export failed", error);
        await send(EXPORT_FAILED);
      }
      return;
    }
    case "undo": {
      const removedLine = (meal: store.MealRow) =>
        `Removed: ${meal.description} (${formatMacros(meal)}).`;
      if (command.args.length > 0) {
        // The last number is a place in the list of the day before it, or of today.
        const place = parseMealNumber(command.args.at(-1) ?? "");
        const named = command.args.slice(0, -1).join(" ");
        const date = named ? typedDay(named, message, deps) : today;
        if (place === null || date === null) {
          await send(UNDO_USAGE);
          return;
        }
        const meal = (await store.mealsForDate(db, chatId, date))[place - 1];
        if (!meal) {
          await send(
            date === today
              ? `No meal number ${place} today. Send /today for the list.`
              : `No meal number ${place} on ${dayLabel(date, today)}. Send /day ${nameDay(date, localDate(message.date, config.timeZone))} for the list.`,
          );
          return;
        }
        await store.deleteMeal(db, meal.id);
        // The rest of the list is shown, because the meals after this one have moved up.
        await send(`${removedLine(meal)}\n\n${await daySummary(date, message, deps)}`);
        return;
      }
      if (await undoLastChange(message, deps)) return;
      const removed = await store.deleteLatestMeal(db, chatId);
      if (!removed) {
        await send("Nothing to undo.");
        return;
      }
      const totals = await store.totalsForDate(db, chatId, removed.local_date);
      const targets = await store.getTargets(db, chatId);
      await send(
        `${removedLine(removed)}\n\n` +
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
          await send("That isn't a logged meal or a recipe.");
          return;
        }
      } else {
        meal = await store.getLatestMeal(db, chatId);
        const latest = await store.getLatestRecipe(db, chatId);
        if (latest && (!meal || latest.created_at >= meal.logged_at)) recipe = latest;
      }
      const source = recipe ? recipeValues(recipe) : meal;
      if (!source) {
        await send("Nothing to save yet.");
        return;
      }
      const { replaced, number } = await store.saveMeal(db, chatId, name, source, message.date);
      await send(formatSavedReply(name, source, replaced, number));
      return;
    }
    case "meals":
      await send(formatSavedMeals(await store.listSavedMeals(db, chatId)));
      return;
    case "edit":
      await editSaved(afterCommand(message.text ?? ""), message, deps);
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
      const request = afterCommand(message.text ?? "");
      if (!request) {
        await send(RECIPE_USAGE);
        return;
      }
      await makeRecipe(request, message, deps);
      return;
    }
    case "check": {
      const text = afterCommand(message.text ?? "");
      if (!text) {
        await send(CHECK_USAGE);
        return;
      }
      await checkMeal(message, deps, { source: "text", user_text: text }, () =>
        deps.estimator.estimate({ text }),
      );
      return;
    }
    case "suggest": {
      const restaurant = afterCommand(message.text ?? "");
      if (!restaurant) {
        await send(SUGGEST_USAGE);
        return;
      }
      await suggestOrder(restaurant, message, deps);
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
      const numbers = parseGoalNumbers(afterCommand(message.text ?? ""));
      if (!numbers) {
        await send(GOAL_USAGE);
        return;
      }
      if (numbers.length > 2) {
        await send(GOAL_TOO_MANY);
        return;
      }
      // Calories alone keep the protein target there is.
      const current = (await store.getTargets(db, chatId))?.protein_g;
      const [calories = NaN, protein = current] = numbers;
      if (protein == null) {
        await send(`Add protein too, for example /goal ${numbers[0]} 150.`);
        return;
      }
      if (!(calories >= 500 && calories <= 10000 && protein >= 10 && protein <= 500)) {
        await send(GOAL_RANGE);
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
      const calendarDay = localDate(message.date, config.timeZone);
      const sendsToday = settings?.last_summary_date !== calendarDay && minutes > nowMinutes;
      await store.setSummaryTime(
        db,
        chatId,
        minutes,
        sendsToday ? (settings?.last_summary_date ?? null) : calendarDay,
      );
      await send(
        `Daily summary set to ${formatClock(minutes)}${sendsToday ? "" : ", starting tomorrow"}.`,
      );
      return;
    }
    case "memory": {
      const [arg] = command.args;
      if (arg === undefined) {
        await send(formatMemory(await store.getMemory(db, chatId)));
        return;
      }
      const section = MEMORY_SECTIONS.find((s) => s === arg.toLowerCase());
      if (!section) {
        await send(MEMORY_USAGE);
        return;
      }
      // Taken from the message text rather than the arguments, to keep its line breaks.
      const text = afterCommand(afterCommand(message.text ?? ""));
      if (!text) {
        const memory = await store.getMemory(db, chatId);
        if (section === "body") await showBody(memory, message, deps);
        else await send(formatMemorySection(section, memory?.[section] ?? null));
        return;
      }
      // Compared after tidying, because a phone keyboard adds a full stop unasked.
      if (normalisePhrase(text) === "clear") {
        if (section === "body") await store.setMemoryBody(db, chatId, null, null);
        else await store.setMemoryNote(db, chatId, section, null);
        await send(`Cleared. ${formatMemorySection(section, null)}`);
        return;
      }
      if (text.length > NOTE_LIMIT) {
        await send(MEMORY_TOO_LONG);
        return;
      }
      if (section === "body") {
        await saveBody(text, message, deps);
        return;
      }
      await store.setMemoryNote(db, chatId, section, text);
      await send(`Saved. ${formatMemorySection(section, text)}`);
      return;
    }
    case "weight": {
      // A weigh-in is dated by the calendar: one at three in the morning is that morning's.
      const date = localDate(message.date, config.timeZone);
      const arg = afterCommand(message.text ?? "");
      if (!arg) {
        const latest = await store.latestWeight(db, chatId);
        if (!latest) {
          await send(NO_WEIGHT);
          return;
        }
        const recent = await store.weightsSince(db, chatId, addDays(date, 1 - WEIGHT_COMPARE_DAYS));
        const trend = weightTrend(recent, date);
        await send(
          [
            `Latest weight: ${latest.kg} kg (${formatDateLabel(latest.local_date)}).`,
            ...(trend ? [formatWeightTrend(trend)] : []),
          ].join("\n"),
        );
        return;
      }
      const kg = parseWeight(arg);
      if (kg === null) {
        await send(WEIGHT_USAGE);
        return;
      }
      await store.setWeight(db, chatId, date, kg);
      const recent = await store.weightsSince(db, chatId, addDays(date, 1 - WEIGHT_COMPARE_DAYS));
      const previous = recent.filter((entry) => entry.local_date < date).at(-1) ?? null;
      const trend = weightTrend(recent, date);
      await send([formatWeightLogged(kg, previous), ...(trend ? [formatWeightTrend(trend)] : [])].join("\n"));
      return;
    }
    case "targets": {
      const memory = await store.getMemory(db, chatId);
      if (!memory?.body) {
        await askForBody(BODY_ASK, message, deps);
        return;
      }
      const body = readStoredBody(memory.body_json) ?? (await rereadBody(memory.body, message, deps));
      if (!body) return;
      const { suggestion, missing } = await targetsFor(body, chatId, db);
      if (suggestion) await send(formatTargetSuggestion(suggestion));
      else await askForBody(stillNeeded(missing), message, deps);
      return;
    }
    default:
      await send("Unknown command. Send /help for the list.");
  }
}

/** Keep the body note, then read it into numbers for /targets. */
async function saveBody(text: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const chatId = message.chat.id;
  // Stored before the call, so that the note is kept whatever happens to it.
  await store.setMemoryBody(deps.db, chatId, text, null);
  await showTyping(message, deps);
  const saved = `Saved. ${formatMemorySection("body", text)}`;
  let body: Body;
  try {
    body = await deps.estimator.readBody(text);
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Reading the body note failed (${reason})`, error);
    await deps.telegram.sendMessage(chatId, `${saved}\n${BODY_UNREADABLE}`);
    return;
  }
  await store.setMemoryBody(deps.db, chatId, text, JSON.stringify(body));
  const { missing } = await targetsFor(body, chatId, deps.db);
  if (missing) await askForBody(`${saved}\n${stillNeeded(missing)}`, message, deps);
  else await deps.telegram.sendMessage(chatId, `${saved}\n${BODY_READY}`);
}

/** Send a question about body details and take the owner's next message as the answer. */
async function askForBody(text: string, message: TelegramMessage, deps: Deps): Promise<void> {
  await store.setAwaitingBody(deps.db, message.chat.id, message.date);
  await deps.telegram.sendMessage(message.chat.id, text);
}

/** /memory body on its own: show the note, and ask for whatever /targets still lacks. */
async function showBody(
  memory: store.MemoryRow | null,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const chatId = message.chat.id;
  if (!memory?.body) {
    await askForBody(BODY_ASK, message, deps);
    return;
  }
  const shown = formatMemorySection("body", memory.body);
  const body = readStoredBody(memory.body_json) ?? (await rereadBody(memory.body, message, deps));
  if (!body) return;
  const { missing } = await targetsFor(body, chatId, deps.db);
  if (missing) await askForBody(`${shown}\n${stillNeeded(missing)}`, message, deps);
  else await deps.telegram.sendMessage(chatId, shown);
}

/**
 * Take a plain message as the answer to the bot's question about body details. What it says
 * is added to the note that is there, and the whole note is read again. Returns false, having
 * stored nothing, when the message adds no body detail: then it was not an answer, and it is
 * handled as any other message.
 */
/**
 * Read a stored body note whose numbers are missing, because an earlier read failed.
 *
 * @returns The numbers, or null after telling the owner that the note could not be read.
 */
async function rereadBody(
  note: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<Body | null> {
  const chatId = message.chat.id;
  await showTyping(message, deps);
  try {
    const body = await deps.estimator.readBody(note);
    await store.setMemoryBody(deps.db, chatId, note, JSON.stringify(body));
    return body;
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Reading the body note failed (${reason})`, error);
    await deps.telegram.sendMessage(
      chatId,
      `${formatMemorySection("body", note)}\n${BODY_UNREADABLE}`,
    );
    return null;
  }
}

const NO_BODY_DETAILS: Body = {
  height_cm: 0,
  weight_kg: 0,
  age: 0,
  sex: "unknown",
  activity: "unknown",
  goal: "unknown",
};

/**
 * Whether a read states a detail that the earlier one lacked.
 *
 * With an earlier read the bot has asked for particular details. A goal alone then counts only if
 * `goalCounts`: otherwise "protein shake, trying to gain" is a meal.
 */
function addsDetail(before: Body | null, after: Body, goalCounts: boolean): boolean {
  const earlier = before ?? NO_BODY_DETAILS;
  return (Object.keys(NO_BODY_DETAILS) as (keyof Body)[])
    .filter((key) => key !== "goal" || goalCounts || before === null)
    .some((key) => earlier[key] === NO_BODY_DETAILS[key] && after[key] !== NO_BODY_DETAILS[key]);
}

/**
 * Take a plain message as the answer to a question about body details.
 *
 * @returns False if the message is not an answer, so that it is handled as any other message.
 */
async function answerBody(
  text: string,
  memory: store.MemoryRow | null,
  message: TelegramMessage,
  deps: Deps,
): Promise<boolean> {
  const chatId = message.chat.id;
  const before = readStoredBody(memory?.body_json ?? null);
  // A note without numbers cannot tell an answer from any other message. The bot does not
  // ask while one is stored, so this is only a safeguard.
  if (memory?.body && !before) return false;
  const note = memory?.body ? `${memory.body}; ${text}` : text;
  await showTyping(message, deps);
  let body: Body;
  try {
    body = await deps.estimator.readBody(note);
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Reading the body note failed (${reason})`, error);
    // Whether this was an answer is unknown, so it is not passed on as a meal.
    await askForBody(BODY_RETRY, message, deps);
    return true;
  }
  // Only a detail that was missing counts. Comparing the reads as a whole would let a
  // slightly different second reading of the old note pass any message off as an answer.
  // The goal counts if it was all that was asked for, or all that the answer says.
  const asked = before && (await targetsFor(before, chatId, deps.db)).missing;
  if (!addsDetail(before, body, asked?.join() === MISSING_GOAL || isOnlyGoal(text))) return false;
  if (note.length > NOTE_LIMIT) {
    await deps.telegram.sendMessage(chatId, BODY_FULL);
    return true;
  }
  await store.setMemoryBody(deps.db, chatId, note, JSON.stringify(body));
  const saved = `Saved. ${formatMemorySection("body", note)}`;
  const { missing } = await targetsFor(body, chatId, deps.db);
  if (missing) await askForBody(`${saved}\n${stillNeeded(missing)}`, message, deps);
  else await deps.telegram.sendMessage(chatId, `${saved}\n${BODY_READY}`);
  return true;
}

async function targetsFor(body: Body, chatId: number, db: D1Database) {
  return suggestTargets(body, (await store.latestWeight(db, chatId))?.kg ?? null);
}

function stillNeeded(missing: string[]): string {
  return `For /targets I still need: ${missing.join(", ")}. Send that as your next message.`;
}

/**
 * Add a lasting fact from the model to a note, and say so. Called once the meal or recipe has
 * been answered, so a failure is only logged: it must not fail what was just handled.
 */
async function learn(
  section: "food" | "recipes",
  fact: string | undefined,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  if (!fact) return;
  const chatId = message.chat.id;
  try {
    const note = (await store.getMemory(deps.db, chatId))?.[section] ?? null;
    const added = addFact(note, fact);
    if (added !== null) {
      await store.setMemoryNote(deps.db, chatId, section, added);
      await deps.telegram.sendMessage(
        chatId,
        `Remembered: ${cleanFact(fact)}\n/memory shows or changes it.`,
      );
    } else if (noteIsFull(note, fact)) {
      const name = section === "food" ? "food" : "recipe";
      await deps.telegram.sendMessage(
        chatId,
        `I didn't add "${cleanFact(fact)}" because your ${name} note is full. Shorten it with /memory ${section}.`,
      );
    }
  } catch (error) {
    console.error("Remembering a fact failed", error);
  }
}

/** A Telegram file as the estimator takes images. */
async function downloadImage(fileId: string, deps: Deps) {
  const { bytes, mediaType } = await deps.telegram.downloadFile(fileId);
  return { base64: Buffer.from(bytes).toString("base64"), mediaType };
}

async function estimatePhotos(
  fileIds: string[],
  text: string | undefined,
  deps: Deps,
): Promise<MealAnswer> {
  const images = await Promise.all(fileIds.map((fileId) => downloadImage(fileId, deps)));
  return deps.estimator.estimate(text ? { images, text } : { images });
}

/** Estimate and log photos of one meal. `text` is what was written with them. */
async function logPhotos(
  fileIds: string[],
  text: string | undefined,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const estimate = await tryEstimate(message, deps, () => estimatePhotos(fileIds, text, deps));
  if (!estimate) return;
  await logMeal(estimate, "photo", text ?? null, message, deps);
  // Without a caption there are no words of the owner's to learn from.
  if (estimate.is_meal && text) await learn("food", estimate.remember, message, deps);
}

/**
 * The time to file an answer under: that of its message, or of a meal logged, corrected or
 * changed since. That can happen while the model works on the message, and the answer comes
 * after it.
 */
async function answeredAt(sentAt: number, chatId: number, deps: Deps): Promise<number> {
  const latest = await store.getLatestMeal(deps.db, chatId);
  const corrected = await store.getLastCorrectedMeal(deps.db, chatId);
  const edited = await store.getLastEditedSavedMeal(deps.db, chatId);
  return Math.max(
    sentAt,
    latest?.logged_at ?? 0,
    corrected?.corrected_at ?? 0,
    // At the same second, /undo takes the change of the saved meal to be the later one.
    (edited?.edited_at ?? -1) + 1,
  );
}

type Undo =
  | { kind: "correction" | "meal"; meal: store.MealRow }
  | { kind: "edit"; saved: store.SavedMealRow };

/**
 * What /undo would undo now: the last correction, the last meal or the last change of a saved
 * meal, whichever came last.
 */
async function nextUndo(chatId: number, deps: Deps): Promise<Undo | null> {
  const undo = await nextMealUndo(chatId, deps);
  const saved = await store.getLastEditedSavedMeal(deps.db, chatId);
  if (!saved) return undo;
  const mealAt = Math.max(
    undo?.meal.logged_at ?? 0,
    undo?.kind === "correction" ? (undo.meal.corrected_at ?? 0) : 0,
  );
  return (saved.edited_at ?? 0) >= mealAt ? { kind: "edit", saved } : undo;
}

async function nextMealUndo(
  chatId: number,
  deps: Deps,
): Promise<{ kind: "correction" | "meal"; meal: store.MealRow } | null> {
  const latest = await store.getLatestMeal(deps.db, chatId);
  if (!latest) return null;
  const corrected = await store.getLastCorrectedMeal(deps.db, chatId);
  const correctionIsLater =
    corrected !== null &&
    (corrected.id === latest.id || (corrected.corrected_at ?? 0) >= latest.logged_at);
  return correctionIsLater ? { kind: "correction", meal: corrected } : { kind: "meal", meal: latest };
}

/** What /undo again would do, for the reply to one. */
async function describeNextUndo(chatId: number, deps: Deps) {
  const next = await nextUndo(chatId, deps);
  if (!next) return null;
  const description = next.kind === "edit" ? next.saved.name : next.meal.description;
  return { kind: next.kind, description };
}

/**
 * Undo the last correction or change of a saved meal, if that is what /undo should undo.
 * Returns whether it did.
 */
async function undoLastChange(message: TelegramMessage, deps: Deps): Promise<boolean> {
  const { db, config } = deps;
  const chatId = message.chat.id;
  const undo = await nextUndo(chatId, deps);
  if (undo?.kind === "edit") {
    const saved = await store.undoSavedEdit(db, undo.saved);
    if (!saved) return false;
    const next = await describeNextUndo(chatId, deps);
    await deps.telegram.sendMessage(chatId, formatEditUndone(saved.name, saved, next));
    return true;
  }
  const meal = undo?.kind === "correction" ? await store.undoCorrection(db, undo.meal) : null;
  if (!meal) return false;
  const text = formatCorrectionUndone({
    meal,
    dayLabel: dayLabel(meal.local_date, mealDate(message.date, config.timeZone)),
    totals: await store.totalsForDate(db, chatId, meal.local_date),
    targets: await store.getTargets(db, chatId),
    next: await describeNextUndo(chatId, deps),
  });
  const sent = await deps.telegram.sendMessage(chatId, text);
  await store.linkMessage(db, chatId, sent.message_id, meal.id);
  return true;
}

async function logText(
  text: string,
  message: TelegramMessage,
  deps: Deps,
  afterRecipe = false,
): Promise<void> {
  const estimate = await tryEstimate(message, deps, () =>
    deps.estimator.estimate({ text }),
  );
  if (!estimate) return;
  await logMeal(
    estimate,
    "text",
    text,
    message,
    deps,
    afterRecipe ? NOT_A_MEAL_AFTER_RECIPE : NOT_A_MEAL,
  );
  if (estimate.is_meal) await learn("food", estimate.remember, message, deps);
}

/** /check on photos of one meal, with `text` being any words after the command. */
async function checkPhotos(
  fileIds: string[],
  text: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await checkMeal(message, deps, { source: "photo", user_text: text || null }, () =>
    estimatePhotos(fileIds, text || undefined, deps),
  );
}

/**
 * Reply with a meal's numbers and what today would come to with it. No meal is logged; the
 * estimate is kept with `logAs` so that it can be.
 */
async function checkMeal(
  message: TelegramMessage,
  deps: Deps,
  logAs: LogAs,
  run: () => Promise<MealAnswer>,
): Promise<void> {
  await store.markAside(deps.db, message.chat.id, message.date);
  const answer = await tryEstimate(message, deps, run);
  if (!answer?.is_meal) {
    await keepNothing("check", message, deps);
    if (answer) await reply(message, NOT_A_MEAL, deps);
    return;
  }
  await showCheck(answer, logAs, message, deps);
  if (logAs.user_text) await learn("food", answer.remember, message, deps);
}

/** Add two sums of what is known, or null if neither is known. */
const addKnown = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/** Reply with a checked meal and keep it, so that it can be logged as shown. */
async function showCheck(
  answer: MealAnswer,
  logAs: LogAs,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  // Kept out of the stored estimate: these are not part of the meal.
  const { remember: _remember, days_ago, ...estimate } = answer;
  const chatId = message.chat.id;
  const today = mealDate(message.date, deps.config.timeZone);
  const date = days_ago === undefined ? (logAs.day ?? today) : eatenOn(days_ago, message, deps);
  await store.markAside(deps.db, chatId, message.date);
  const { calories, protein_g, carbs_g, fat_g } = mealValues(estimate);
  const logged = await store.totalsForDate(deps.db, chatId, date);
  // Without a meal that has them, 0 is not a sum of carbs to add to.
  const hasKnown = logged.count > logged.without_carbs_fat;
  const text = formatCheckReply({
    dayLabel: dayLabel(date, today),
    meal: { ...estimate, calories, protein_g, carbs_g, fat_g },
    totals: {
      calories: logged.calories + calories,
      protein_g: logged.protein_g + protein_g,
      carbs_g: addKnown(hasKnown ? logged.carbs_g : null, carbs_g),
      fat_g: addKnown(hasKnown ? logged.fat_g : null, fat_g),
      without_carbs_fat: logged.without_carbs_fat + (carbs_g === null || fat_g === null ? 1 : 0),
    },
    targets: await store.getTargets(deps.db, chatId),
  });
  const sent = await reply(message, text, deps);
  // Kept only for another day: "log it" tomorrow means tomorrow.
  const { day: _day, ...rest } = logAs;
  const payload = { estimate, ...rest, ...(date === today ? {} : { day: date }) };
  await keepAside("check", payload, sent.message_id, message, deps);
}

/** What a meal eaten out now should come to, or null without targets. */
async function suggestBudget(
  message: TelegramMessage,
  deps: Deps,
): Promise<{ budget: PortionAim; light: LightReason | null } | null> {
  const { db, config } = deps;
  const chatId = message.chat.id;
  const { daily, result } = await loadPlan(db, chatId);
  const targets = await store.getTargets(db, chatId);
  if (!result.aim || targets?.calories == null || targets.protein_g == null) return null;
  const today = await store.mealsForDate(db, chatId, mealDate(message.date, config.timeZone));
  // A daily meal that is not logged yet still has to fit in.
  const stillToHave = daily.filter((saved) => !today.some((meal) => isSavedMeal(meal, saved)));
  const sum = (meals: { calories: number; protein_g: number }[], key: "calories" | "protein_g") =>
    meals.reduce((total, meal) => total + meal[key], 0);
  const left = targets.calories - sum(today, "calories");
  const reserved = sum(stillToHave, "calories");
  const minutes = localMinutes(new Date(message.date * 1000), config.timeZone);
  const plan = mealBudget({
    aim: result.aim,
    left: {
      calories: left - reserved,
      protein_g: targets.protein_g - sum(today, "protein_g") - sum(stillToHave, "protein_g"),
    },
    // Until four in the morning it is still the same day.
    isLastMeal: minutes >= LAST_MEAL_FROM_MINUTES || minutes < 4 * 60,
  });
  return plan && { budget: plan.budget, light: plan.isLight ? { left, reserved } : null };
}

/**
 * Whether a logged meal is a saved one, also when it was typed or corrected afterwards and is
 * called something slightly different.
 */
function isSavedMeal(meal: store.MealRow, saved: store.SavedMealRow): boolean {
  if (meal.saved_name === saved.name) return true;
  // Whole words only, so that "oats" is not found in "Goats cheese salad".
  const wordsOf = (text: string) => ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
  const said = [...store.descriptionsOf(meal), meal.user_text ?? ""].map(wordsOf);
  return [saved.description, saved.name].map(wordsOf).some((name) => said.some((text) => text.includes(name)));
}

/** Reply with what to order at a restaurant, fitted to what a meal should come to now. */
async function suggestOrder(
  restaurant: string,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const chatId = message.chat.id;
  const plan = await suggestBudget(message, deps);
  const budget = plan?.budget ?? null;
  await store.markAside(deps.db, chatId, message.date);
  await showTyping(message, deps);
  let suggestions: Suggestions;
  try {
    suggestions = await deps.estimator.suggest({ restaurant, budget });
  } catch (error) {
    await keepNothing("suggest", message, deps);
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    if (reason === "search_off") {
      await reply(message, SEARCH_OFF, deps);
      return;
    }
    console.error(`Suggestion failed (${reason})`, error);
    await reply(message, SUGGEST_FAILED, deps);
    return;
  }
  if (!suggestions.found || suggestions.options.length === 0) {
    await keepNothing("suggest", message, deps);
    await reply(message, [NO_MENU, suggestions.note].filter(Boolean).join(" "), deps);
    return;
  }
  // Again, because a tap on a shortcut during the search clears it.
  await store.markAside(deps.db, chatId, message.date);
  const sent = await reply(message, formatSuggestions({ suggestions, budget, light: plan?.light }), deps);
  const shown: SuggestPayload = {
    restaurant: suggestions.restaurant,
    options: shownOptions(suggestions).map(
      ({ name, calories, protein_g, carbs_g, fat_g, carbs_fat_estimated, estimated }) => ({
        name,
        calories,
        protein_g,
        carbs_g,
        fat_g,
        carbs_fat_estimated,
        estimated,
      }),
    ),
  };
  await keepAside("suggest", shown, sent.message_id, message, deps);
}

/** Store what a /check or /suggest showed, once the answer's message id is known. */
async function keepAside(
  kind: store.AsideRow["kind"],
  payload: CheckPayload | SuggestPayload,
  answerId: number,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await store.insertAside(deps.db, {
    chat_id: message.chat.id,
    request_message_id: message.message_id,
    reply_message_id: answerId,
    created_at: message.date,
    kind,
    payload_json: JSON.stringify(payload),
  });
}

/**
 * Record that a /check or /suggest showed nothing that can be logged. The row has no readable
 * payload; it exists so that the command before it stops being "the last one".
 */
async function keepNothing(
  kind: store.AsideRow["kind"],
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  await store.insertAside(deps.db, {
    chat_id: message.chat.id,
    request_message_id: message.message_id,
    reply_message_id: message.message_id,
    created_at: message.date,
    kind,
    payload_json: "null",
  });
}

/** Log a saved meal again. Its stored values are used as they are, without the model. */
async function logSaved(
  meal: store.SavedMealRow,
  message: MessageOrTap,
  deps: Deps,
): Promise<void> {
  const date = eatenOn(undefined, message, deps);
  // Named one by one, because a saved meal has other columns too.
  const values: store.MealUpdate = {
    description: meal.description,
    calories: meal.calories,
    protein_g: meal.protein_g,
    carbs_g: meal.carbs_g,
    fat_g: meal.fat_g,
    confidence: meal.confidence,
    note: meal.note,
    items_json: meal.items_json,
    source_url: null,
  };
  const mealId = await store.insertMeal(deps.db, {
    ...values,
    chat_id: message.chat.id,
    local_date: date,
    logged_at: message.date,
    // The meals table allows only 'photo' and 'text'.
    source: "text",
    // A tap has no text. It is not given the name as one, since a name may start with a day.
    user_text: message.text ?? meal.name,
    saved_name: meal.name,
  });
  await replyWithEstimate(mealId, store.rowToEstimate(meal), values, date, message, deps);
}

/** The columns of a stored meal in the shape that replies show. */
function shownMeal(row: store.SavedValues) {
  const { calories, protein_g, carbs_g, fat_g } = row;
  return { ...store.rowToEstimate(row), calories, protein_g, carbs_g, fat_g };
}

/** /edit: change a saved meal, or show it when `text` names no change. Nothing is logged. */
async function editSaved(text: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const chatId = message.chat.id;
  if (!text) {
    await reply(message, EDIT_USAGE, deps);
    return;
  }
  const named = splitSavedMeal(text, await store.listSavedMeals(deps.db, chatId));
  if (!named) {
    await reply(message, EDIT_UNKNOWN, deps);
    return;
  }
  const { meal, change } = named;
  if (!change) {
    await reply(message, formatSavedMeal(meal, shownMeal(meal)), deps);
    return;
  }
  const estimate = await tryEstimate(
    message,
    deps,
    () => deps.estimator.revise(store.rowToEstimate(meal), change),
    undefined,
    EDIT_FAILED,
  );
  if (!estimate) return;
  if (!estimate.is_meal || estimate.items.length === 0) {
    await reply(message, `I didn't understand that. Your saved "${meal.name}" is unchanged.`, deps);
    return;
  }
  const current = await store.getSavedMeal(deps.db, chatId, meal.name);
  if (current && !isSame(current, meal)) {
    await reply(
      message,
      `Your saved "${meal.name}" was changed in the meantime, so this change was not made. Send it again.`,
      deps,
    );
    return;
  }
  await changeSaved(meal.name, mealValues(estimate), message, deps);
  await learn("food", estimate.remember, message, deps);
}

/** Give a saved meal new values and say so. */
async function changeSaved(
  name: string,
  values: store.SavedValues,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const chatId = message.chat.id;
  // Read again, since an estimate takes a while: what is kept for /undo must be what is there.
  const saved = await store.getSavedMeal(deps.db, chatId, name);
  if (!saved) {
    await reply(message, `No saved meal called "${name}". Send /meals for the list.`, deps);
    return;
  }
  if (isSame(saved, values)) {
    await reply(message, `Your saved "${name}" is already like that. Nothing was changed.`, deps);
    return;
  }
  await store.editSavedMeal(deps.db, saved, values, await answeredAt(message.date, chatId, deps));
  await reply(message, formatEditedReply(saved, shownMeal(values)), deps);
}

/** Whether two meals differ in name or figures. */
function differs(one: store.SavedValues, other: store.SavedValues): boolean {
  const keys = ["description", "calories", "protein_g", "carbs_g", "fat_g"] as const;
  return keys.some((key) => one[key] !== other[key]);
}

function isSame(one: store.SavedValues, other: store.SavedValues): boolean {
  return !differs(one, other) && one.items_json === other.items_json;
}

/** The saved meal that a meal was logged from, or null if it has none any more. */
async function savedOrigin(meal: store.MealRow, deps: Deps): Promise<store.SavedMealRow | null> {
  if (meal.saved_name === null) return null;
  const saved = await store.getSavedMeal(deps.db, meal.chat_id, meal.saved_name);
  // One saved under that name since then may be another meal altogether.
  return saved && saved.created_at <= meal.logged_at ? saved : null;
}

/**
 * The name of the saved meal to offer a correction for, or null.
 *
 * @param meal The meal as it was before the correction.
 * @param values What the correction made it.
 */
async function savedToOffer(
  meal: store.MealRow,
  values: store.MealUpdate,
  deps: Deps,
): Promise<string | null> {
  // A correction of only the day says nothing about the saved meal. It can still change the
  // totals: a recipe's portion is rounded otherwise than the sum of its items, and carbs and
  // fat are filled in where they were not known.
  const before = mealValues(store.rowToEstimate(meal));
  const known = {
    ...before,
    carbs_g: before.carbs_g ?? values.carbs_g,
    fat_g: before.fat_g ?? values.fat_g,
  };
  if (!differs(known, values)) return null;
  const saved = await savedOrigin(meal, deps);
  return saved && differs(saved, values) ? saved.name : null;
}

/**
 * Handle "yes" or "no" to the offer to change a saved meal like the meal logged from it.
 *
 * @param offeredId The meal the offer was just made for, or null. A reply to a corrected meal
 *   answers its offer at any time.
 * @returns False if the message is not an answer to an offer.
 */
async function answerOffer(
  offeredId: number | null,
  message: TelegramMessage,
  deps: Deps,
): Promise<boolean> {
  const answer = message.text ? parseYesNo(message.text) : null;
  if (answer === null) return false;
  const target = message.reply_to_message;
  const mealId = target
    ? await store.findMealByMessage(deps.db, message.chat.id, target.message_id)
    : offeredId;
  const meal = mealId === null ? null : await store.getMeal(deps.db, mealId);
  if (!meal || meal.corrected_at === null) return false;
  if (!target && message.date - meal.corrected_at > FOLLOW_UP_WINDOW_SECONDS) return false;
  const saved = await savedOrigin(meal, deps);
  if (!saved) return false;
  // A saved meal may be called "y".
  const name = normaliseMealName(message.text ?? "");
  if (!target && name && (await store.getSavedMeal(deps.db, message.chat.id, name))) return false;
  if (answer) await changeSaved(saved.name, meal, message, deps);
  else await reply(message, `Your saved "${saved.name}" stays as it was.`, deps);
  return true;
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
      ...(recent.local_date === mealDate(message.date, deps.config.timeZone)
        ? {}
        : { day: dayLabel(recent.local_date, mealDate(message.date, deps.config.timeZone)) }),
    }),
  );
  if (!result) return;
  if (result.estimate.is_meal && result.target === "previous_meal") {
    await applyCorrection(recent, result.estimate, message, deps);
  } else {
    await logMeal(result.estimate, "text", text, message, deps);
  }
  if (result.estimate.is_meal) await learn("food", result.estimate.remember, message, deps);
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
      run: async () => {
        const { remember, ...recipe } = await deps.estimator.recipe({ request, aim: plan.aim });
        return { recipe, brief: null, remember };
      },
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
  if (asksForFullRecipe(text)) {
    await resendRecipe(row, message, deps);
    return;
  }
  const startedAt = clock(deps);
  await showTyping(message, deps);
  let kind: AfterRecipeKind;
  try {
    kind = await deps.estimator.routeAfterRecipe({
      text,
      title: row.title,
      ingredients: (storedRecipe(row)?.recipe.ingredients ?? []).map((item) => item.name),
      // Without these, a bare "courgette" after "you could use courgette" looks like a meal.
      offered: lastOffered(row.request),
    });
  } catch (error) {
    // Unknown, so take the path that cannot alter anything: a meal estimate says so itself
    // when the text is not a meal.
    console.error("Routing after a recipe failed", error);
    kind = "meal";
  }
  if (kind === "recipe_change") await changeRecipe(row, text, message, deps, startedAt);
  // Estimating it from the words alone would give other numbers than the recipe's own.
  else if (kind === "ate_recipe") await sayHowToLog(row, message, deps);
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
      run: async () =>
        toDraft(await deps.estimator.reviseRecipe({ request, recipe, change, aim: plan.aim })),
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

function asksForFullRecipe(text: string): boolean {
  // Quotes and closing punctuation are ignored, because a miss here becomes a model call that stores "full recipe." as a change.
  return FULL_RECIPE_REQUESTS.includes(normalisePhrase(text));
}

/** The swaps offered in the last short answer of a recipe's history, if that is how it ends. */
function lastOffered(request: string | null): string[] {
  const offered = /Offered instead: (.+)\.$/.exec(request?.split("\n").at(-1) ?? "");
  return offered?.[1]?.split(", ") ?? [];
}

/** Reply with a stored recipe in full again, without a model call or a new row. */
async function resendRecipe(
  row: store.RecipeRow,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const previous = storedRecipe(row);
  if (!previous) {
    await reply(message, TOO_OLD_TO_CHANGE, deps);
    return;
  }
  const plan = (await loadPlan(deps.db, message.chat.id)).result;
  const updated = previous.request.includes("\nChange: ");
  const target = adjustmentTarget(previous.recipe, plan);
  await store.linkRecipeMessage(deps.db, message.chat.id, message.message_id, row.id);
  const sent = await reply(message, fullRecipeText(previous.recipe, plan, target, updated), deps);
  await store.linkRecipeMessage(deps.db, message.chat.id, sent.message_id, row.id);
}

/** A recipe from the model. `brief` is set when a short answer is enough to show it. */
interface RecipeDraft {
  recipe: Recipe;
  brief: { summary: string; alternatives: string[] } | null;
  /** A lasting preference the model found in the owner's words. */
  remember?: string;
}

function toDraft(change: Remembering<RecipeChange>): RecipeDraft {
  const { recipe, summary, alternatives, full, remember } = change;
  const brief = { summary, alternatives: alternatives.slice(0, MAX_ALTERNATIVES) };
  return { recipe, brief: full ? null : brief, remember };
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
  const recipe = readStoredRecipe(json);
  return recipe ? { request: row.request, recipe } : null;
}

/** What one portion should be adjusted towards. Portions the user chose are theirs to keep. */
function adjustmentTarget(recipe: Recipe, plan: MealAim): PortionAim | null {
  return recipe.user_set_portions ? null : plan.aim;
}

function missesAim(portion: PortionAim, target: PortionAim | null): boolean {
  return target !== null && aimError(portion, target) > AIM_TOLERANCE;
}

/** The reply that shows a whole recipe. `target` is what a missed aim is judged against. */
function fullRecipeText(
  recipe: Recipe,
  plan: MealAim,
  target: PortionAim | null,
  updated?: boolean,
): string {
  const { portions, portion } = portionRecipe(recipe);
  return formatRecipeReply({
    title: recipe.title,
    portions,
    portion,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
    note: recipe.note,
    aim: plan.aim,
    noAimReason: plan.reason,
    missedAim: missesAim(portion, target),
    updated,
  });
}

/**
 * Get a recipe from the model, bring it closer to the aim if needed, reply with it and store it.
 * A draft with `brief` set gets a short reply and is not adjusted.
 * `request` is stored with the recipe. `failed` is sent if the call fails, `unusable` if what
 * comes back is not a recipe.
 */
async function cookRecipe(
  job: {
    request: string;
    plan: MealAim;
    startedAt: number;
    run: () => Promise<RecipeDraft>;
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
  let draft: RecipeDraft | null = null;
  try {
    draft = await job.run();
  } catch (error) {
    const reason = error instanceof EstimateError ? error.reason : "unexpected";
    console.error(`Estimate failed (${reason})`, error);
  }
  if (!draft || !isUsable(draft.recipe)) {
    const sent = await reply(message, draft ? job.unusable : job.failed, deps);
    await job.onNoRecipe?.(sent.message_id);
    return;
  }
  const { recipe: first, brief } = draft;
  const target = adjustmentTarget(first, job.plan);
  // A short answer is never adjusted: rebalancing is what the owner did not ask for.
  const recipe =
    !brief && target && clock(deps) - job.startedAt <= ADJUST_ONLY_WITHIN_MS
      ? await adjustToAim(job.request, first, target, message, deps)
      : first;
  const { portions, portion, items } = portionRecipe(recipe);
  const text = brief
    ? formatRecipeChangeReply({
        summary: brief.summary,
        missedAim: missesAim(portion, target),
        alternatives: brief.alternatives,
      })
    : fullRecipeText(recipe, job.plan, target, job.updated);
  // What was offered is kept, so that a later reply naming one of them makes sense to the model.
  const offered = brief?.alternatives.length
    ? ` Offered instead: ${brief.alternatives.join(", ")}.`
    : "";
  const sent = await reply(message, text, deps);
  await store.insertRecipe(deps.db, {
    chat_id: message.chat.id,
    request_message_id: message.message_id,
    reply_message_id: sent.message_id,
    created_at: await answeredAt(message.date, message.chat.id, deps),
    title: recipe.title,
    portions,
    calories: portion.calories,
    protein_g: portion.protein_g,
    carbs_g: portion.carbs_g,
    fat_g: portion.fat_g,
    items_json: JSON.stringify(items),
    // Trailing punctuation is dropped first, so the history never reads "no peppers..".
    request: offered ? `${job.request.replace(/[.!?\s]+$/, "")}.${offered}` : job.request,
    recipe_json: JSON.stringify(recipe),
  });
  // From the first answer, also when an adjustment replaced its recipe.
  await learn("recipes", draft.remember, message, deps);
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

/** The day a meal counts towards: the one the owner named, or the day the message was sent. */
function eatenOn(daysAgo: number | undefined, message: MessageOrTap, deps: Deps): string {
  const { timeZone } = deps.config;
  const calendarDay = localDate(message.date, timeZone);
  // "1 jan: mcspicy" is read here and not by the model.
  const named = namedDay(message, deps);
  // "Yesterday", said half an hour after midnight, is counted from the calendar.
  return countedDay(named ?? addDays(calendarDay, -(daysAgo ?? 0)), message, deps);
}

/** The day that a named one is counted as: until 04:00 the current date is still the day before. */
function countedDay(date: string, message: MessageOrTap, deps: Deps): string {
  const { timeZone } = deps.config;
  return date === localDate(message.date, timeZone) ? mealDate(message.date, timeZone) : date;
}

/** The day typed after a command, counted like the day of a meal, or null if it is not one. */
function typedDay(text: string, message: TelegramMessage, deps: Deps): string | null {
  const date = parseDay(text, localDate(message.date, deps.config.timeZone));
  return date && countedDay(date, message, deps);
}

/** The day that a message starts with, as in "1 jan: mcspicy", or null. */
function namedDay({ text, caption, date }: MessageOrTap, deps: Deps): string | null {
  return splitDay(text ?? caption ?? "", localDate(date, deps.config.timeZone))?.date ?? null;
}

/** Log a saved meal, or a meal described in words, whose message starts with its day. */
async function logForDay(name: string, message: TelegramMessage, deps: Deps): Promise<void> {
  const key = normaliseMealName(name);
  const number = parseMealNumber(name);
  const saved =
    number === null
      ? key && (await store.getSavedMeal(deps.db, message.chat.id, key))
      : await store.getSavedMealByNumber(deps.db, message.chat.id, number);
  if (saved) await logSaved(saved, message, deps);
  else await logText(message.text ?? "", message, deps);
}

async function logMeal(
  estimate: MealAnswer,
  source: store.MealRow["source"],
  userText: string | null,
  message: TelegramMessage,
  deps: Deps,
  notAMeal = NOT_A_MEAL,
  onStored?: (mealId: number) => Promise<void>,
  // The day it was eaten, when that is known already.
  day?: string,
): Promise<void> {
  if (!estimate.is_meal) {
    await reply(message, notAMeal, deps);
    return;
  }
  const chatId = message.chat.id;
  const date = day ?? eatenOn(estimate.days_ago, message, deps);
  const values = mealValues(estimate);
  const mealId = await store.insertMeal(deps.db, {
    ...values,
    chat_id: chatId,
    local_date: date,
    logged_at: message.date,
    source,
    user_text: userText,
  });
  await onStored?.(mealId);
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
    const sent = await reply(message, "I didn't understand that. The meal is unchanged.", deps);
    const said = message.text ?? message.caption ?? null;
    await store.linkMessage(deps.db, message.chat.id, message.message_id, meal.id, said);
    await store.linkMessage(deps.db, message.chat.id, sent.message_id, meal.id);
    return;
  }
  await applyCorrection(meal, estimate, message, deps);
  await learn("food", estimate.remember, message, deps);
}

/** Replace a meal's estimate in place and reply with the result. */
async function applyCorrection(
  meal: store.MealRow,
  estimate: MealAnswer,
  message: TelegramMessage,
  deps: Deps,
): Promise<void> {
  const values = mealValues(estimate);
  // Read again, since the estimate took a while: what is kept for /undo must be what is there.
  const current = await store.getMeal(deps.db, meal.id);
  if (!current) {
    await reply(message, NO_MEAL_TO_CORRECT, deps);
    return;
  }
  const date = correctedDay(current, estimate.days_ago, message, deps);
  const at = await answeredAt(message.edit_date ?? message.date, message.chat.id, deps);
  await store.correctMeal(deps.db, current, values, at, date);
  const offer = await savedToOffer(current, values, deps);
  // Also ends an earlier offer, which an edited message has not done yet.
  await store.setOfferedMeal(deps.db, message.chat.id, offer === null ? null : meal.id);
  await replyWithEstimate(meal.id, estimate, values, date, message, deps, "correction", offer);
}

/** The day a meal counts towards after a correction that may name one. */
function correctedDay(
  meal: store.MealRow,
  daysAgo: number | undefined,
  message: TelegramMessage,
  deps: Deps,
): string {
  // An edited message may start with its day.
  if (daysAgo || namedDay(message, deps)) return eatenOn(daysAgo, message, deps);
  // "No, that was today" is about a meal sent today that was filed under another day. Of an
  // older meal, "today" is likelier said by habit.
  const today = mealDate(message.date, deps.config.timeZone);
  const wasSentToday = mealDate(meal.logged_at, deps.config.timeZone) === today;
  return daysAgo === 0 && wasSentToday ? today : meal.local_date;
}

/** Reply with the estimate and the day's totals, then link both messages to the meal. */
async function replyWithEstimate(
  mealId: number,
  estimate: MealEstimate,
  values: store.MealUpdate,
  date: string,
  message: MessageOrTap,
  deps: Deps,
  updated?: "correction" | "photo",
  offerSaved: string | null = null,
): Promise<void> {
  const chatId = message.chat.id;
  // For an edit, the day it is now and not the day it was sent.
  const today = mealDate(message.edit_date ?? message.date, deps.config.timeZone);
  // Linked before replying, so the meal stays correctable even if the reply fails to send.
  const said = message.text ?? message.caption ?? null;
  if (message.message_id !== undefined) {
    await store.linkMessage(deps.db, chatId, message.message_id, mealId, said);
  }
  const text = formatEstimateReply({
    meal: {
      ...estimate,
      calories: values.calories,
      protein_g: values.protein_g,
      carbs_g: values.carbs_g,
      fat_g: values.fat_g,
    },
    dayLabel: dayLabel(date, today),
    totals: await store.totalsForDate(deps.db, chatId, date),
    targets: await store.getTargets(deps.db, chatId),
    updated,
    otherDay: date === today || updated ? null : dayLabel(date, today),
    offerSaved,
  });
  const sent = await reply(message, text, deps);
  await store.linkMessage(deps.db, chatId, sent.message_id, mealId);
}

/** Stored columns for an estimate, with totals summed from its items. */
function mealValues(estimate: MealEstimate): store.MealUpdate {
  const sum = (key: "calories" | "protein_g") =>
    estimate.items.reduce((total, item) => total + item[key], 0);
  const oneDecimal = (value: number) => Math.round(value * 10) / 10;
  const carbs = sumIfKnown(estimate.items, "carbs_g");
  const fat = sumIfKnown(estimate.items, "fat_g");
  return {
    description: estimate.description,
    calories: Math.round(sum("calories")),
    protein_g: oneDecimal(sum("protein_g")),
    carbs_g: carbs === null ? null : oneDecimal(carbs),
    fat_g: fat === null ? null : oneDecimal(fat),
    confidence: estimate.confidence,
    note: estimate.note,
    items_json: JSON.stringify(estimate.items),
    source_url: sourceUrl(estimate.source),
  };
}

/** The saved-meal values for one portion of a recipe. */
function recipeValues(recipe: store.RecipeRow): store.SavedValues {
  return {
    description: recipe.title,
    calories: recipe.calories,
    protein_g: recipe.protein_g,
    carbs_g: recipe.carbs_g,
    fat_g: recipe.fat_g,
    confidence: "medium",
    note:
      recipe.portions === 1
        ? "One portion of a recipe."
        : `One of ${recipe.portions} portions of a recipe.`,
    items_json: recipe.items_json,
  };
}

function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  const label = formatDateLabel(date);
  // "1 jan" may be of last year.
  return date.slice(0, 4) === today.slice(0, 4) ? label : `${label} ${date.slice(0, 4)}`;
}

/** The meals and totals of a day, with how to change it unless it is today. */
async function daySummary(date: string, message: TelegramMessage, deps: Deps): Promise<string> {
  const { db, config } = deps;
  const chatId = message.chat.id;
  const today = mealDate(message.date, config.timeZone);
  return formatDaySummary(
    await store.mealsForDate(db, chatId, date),
    await store.totalsForDate(db, chatId, date),
    await store.getTargets(db, chatId),
    dayLabel(date, today),
    date === today ? undefined : nameDay(date, localDate(message.date, config.timeZone)),
  );
}

function reply(message: MessageOrTap, text: string, deps: Deps) {
  return deps.telegram.sendMessage(message.chat.id, text, {
    replyToMessageId: message.message_id,
  });
}
