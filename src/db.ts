import type { MealEstimate } from "./estimate";
import type { ExportMeal } from "./export";
import type { CarbsAndFat } from "./nutrition";

export interface MealRow extends CarbsAndFat {
  id: number;
  chat_id: number;
  local_date: string;
  logged_at: number;
  source: "photo" | "text";
  description: string;
  calories: number;
  protein_g: number;
  confidence: MealEstimate["confidence"];
  note: string;
  items_json: string;
  user_text: string | null;
  /** The web page the figures came from, or null. */
  source_url: string | null;
  /** What the meal was before each correction, as `MealVersion`s, oldest first, or null. */
  versions_json: string | null;
  /** Unix seconds of the last correction, or null. */
  corrected_at: number | null;
  /** Name of the saved meal it was logged from, or null. */
  saved_name: string | null;
}

export type NewMeal = Omit<MealRow, "id" | "versions_json" | "corrected_at" | "saved_name"> & {
  saved_name?: string;
};

/** Someone besides the owner who may use the bot. */
export interface MemberRow {
  user_id: number;
  name: string;
  /** Unix seconds. */
  joined_at: number;
}

export type MealUpdate = Pick<
  MealRow,
  | "description"
  | "calories"
  | "protein_g"
  | "carbs_g"
  | "fat_g"
  | "confidence"
  | "note"
  | "items_json"
  | "source_url"
>;

/** A meal before a correction, and when it had itself been corrected before that. */
type MealVersion = MealUpdate & {
  corrected_at: number | null;
  /** Missing from versions kept before a correction could move a meal to another day. */
  local_date?: string;
};

/** What a saved meal keeps of a meal: everything but where its figures came from. */
export type SavedValues = Omit<MealUpdate, "source_url">;

export type SavedMealRow = SavedValues & {
  chat_id: number;
  /** Normalised name, unique within a chat. */
  name: string;
  /** Permanent number, unique within a chat. */
  number: number;
  /** Unix seconds. */
  created_at: number;
  /** 1 if the owner has this every day, otherwise 0. */
  daily: number;
  /** What it was before each edit, as `SavedVersion`s, oldest first, or null. */
  versions_json: string | null;
  /** Unix seconds of the last edit, or null. */
  edited_at: number | null;
};

/** A saved meal before an edit, and when it had itself been edited before that. */
type SavedVersion = SavedValues & { edited_at: number | null };

export interface RecipeRow extends CarbsAndFat {
  id: number;
  chat_id: number;
  /** The owner's /recipe message, or the reply that changed an earlier recipe. */
  request_message_id: number;
  /** The bot's recipe message. */
  reply_message_id: number;
  /** Unix seconds. */
  created_at: number;
  title: string;
  portions: number;
  /** One portion, as are the other figures and `items_json`. */
  calories: number;
  protein_g: number;
  items_json: string;
  /** What was asked for, with any later changes. Null for recipes too old to change. */
  request: string | null;
  /** The whole batch as a `Recipe`. Null for recipes too old to change. */
  recipe_json: string | null;
}

export type NewRecipe = Omit<RecipeRow, "id">;

export interface AsideRow {
  id: number;
  chat_id: number;
  /** The owner's /check or /suggest message. */
  request_message_id: number;
  /** The bot's answer. */
  reply_message_id: number;
  /** Unix seconds. */
  created_at: number;
  kind: "check" | "suggest";
  /** What was shown, read with `readAside`. */
  payload_json: string;
  /** The meal a check was logged as, or null. */
  meal_id: number | null;
}

export type NewAside = Omit<AsideRow, "id" | "meal_id">;

/** A day's sums. Carbs and fat are those of the meals that have them, or null if none has. */
export interface Totals extends CarbsAndFat {
  calories: number;
  protein_g: number;
  count: number;
  /** How many of the meals have no carbs or fat, being from before those were tracked. */
  without_carbs_fat: number;
}

// For a day without meals the sums are 0 and not unknown.
const TOTAL_COLUMNS = `COALESCE(SUM(calories), 0) AS calories, COALESCE(SUM(protein_g), 0) AS protein_g,
  CASE WHEN COUNT(*) = 0 THEN 0 ELSE SUM(carbs_g) END AS carbs_g,
  CASE WHEN COUNT(*) = 0 THEN 0 ELSE SUM(fat_g) END AS fat_g,
  COUNT(*) AS count, COUNT(*) - COUNT(carbs_g + fat_g) AS without_carbs_fat`;

export interface Targets {
  calories: number | null;
  protein_g: number | null;
}

/** What the owner has told the bot about themselves. Null means not set. */
export interface MemoryRow {
  chat_id: number;
  food: string | null;
  place: string | null;
  recipes: string | null;
  /** As the owner wrote it. */
  body: string | null;
  /** `body` read into a `Body`, or null if it could not be. */
  body_json: string | null;
}

/** The notes that are stored as text only. */
export type MemoryNote = "food" | "place" | "recipes";

export interface WeightRow {
  chat_id: number;
  /** YYYY-MM-DD in the configured timezone. */
  local_date: string;
  kg: number;
}

export interface ChatSettings {
  /** Minutes after local midnight, or null for the default. */
  summary_minutes: number | null;
  /** 1 or 0. */
  summary_enabled: number;
  /** Local date whose summary time has already been handled, or null. */
  last_summary_date: string | null;
  /** Main meals eaten in a day, or null for the default. */
  main_meals: number | null;
  /** Unix seconds of the last /check or /suggest, or null. */
  last_aside_at: number | null;
  /** Unix seconds of when the bot asked for body details, or null if it is not waiting. */
  awaiting_body_at: number | null;
  /** The corrected meal whose saved meal the bot has just offered to change, or null. */
  offered_meal_id: number | null;
}

/**
 * Convert a stored meal back to the estimate shape.
 *
 * @param row Stored meal, or a saved meal, which has no source.
 * @returns The estimate, with `is_meal` true.
 * @throws SyntaxError if `items_json` is not valid JSON.
 */
export function rowToEstimate(row: SavedValues & { source_url?: string | null }): MealEstimate {
  return {
    is_meal: true,
    description: row.description,
    items: JSON.parse(row.items_json) as MealEstimate["items"],
    confidence: row.confidence,
    note: row.note,
    source: row.source_url ?? "",
  };
}

/**
 * Record a Telegram update as handled.
 *
 * @param db Database.
 * @param updateId Telegram update id.
 * @param receivedAt Unix seconds.
 * @returns False if the update had already been claimed.
 */
export async function claimUpdate(
  db: D1Database,
  updateId: number,
  receivedAt: number,
): Promise<boolean> {
  const result = await db
    .prepare("INSERT OR IGNORE INTO processed_updates (update_id, received_at) VALUES (?, ?)")
    .bind(updateId, receivedAt)
    .run();
  return result.meta.changes === 1;
}

/**
 * Delete old idempotency records.
 *
 * @param db Database.
 * @param olderThanUnix Records received before this time are removed.
 */
export async function pruneProcessedUpdates(db: D1Database, olderThanUnix: number): Promise<void> {
  await db.prepare("DELETE FROM processed_updates WHERE received_at < ?").bind(olderThanUnix).run();
}

/**
 * Store a meal.
 *
 * @param db Database.
 * @param meal Meal to insert.
 * @returns The new meal's id.
 */
export async function insertMeal(db: D1Database, meal: NewMeal): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO meals (chat_id, local_date, logged_at, source, description, calories,
         protein_g, carbs_g, fat_g, confidence, note, items_json, user_text, source_url,
         saved_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      meal.chat_id,
      meal.local_date,
      meal.logged_at,
      meal.source,
      meal.description,
      meal.calories,
      meal.protein_g,
      meal.carbs_g,
      meal.fat_g,
      meal.confidence,
      meal.note,
      meal.items_json,
      meal.user_text,
      meal.source_url,
      meal.saved_name ?? null,
    )
    .run();
  await clearAside(db, meal.chat_id);
  return result.meta.last_row_id;
}

/**
 * Replace a meal's estimate, leaving its date, source and user text as they were.
 *
 * @param db Database.
 * @param id Meal id.
 * @param meal New estimate values.
 */
export async function updateMeal(db: D1Database, id: number, meal: MealUpdate): Promise<void> {
  await updateStatement(db, id, meal).run();
}

function updateStatement(db: D1Database, id: number, meal: MealUpdate): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE meals SET description = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
         confidence = ?, note = ?, items_json = ?, source_url = ? WHERE id = ?`,
    )
    .bind(
      meal.description,
      meal.calories,
      meal.protein_g,
      meal.carbs_g,
      meal.fat_g,
      meal.confidence,
      meal.note,
      meal.items_json,
      meal.source_url,
      id,
    );
}

const MAX_VERSIONS = 10;

/** The columns a correction replaces, as they are now. */
function currentVersion(meal: MealRow): MealVersion {
  const { description, calories, protein_g, carbs_g, fat_g, confidence, note, items_json } = meal;
  const { source_url, corrected_at, local_date } = meal;
  return {
    description,
    calories,
    protein_g,
    carbs_g,
    fat_g,
    confidence,
    note,
    items_json,
    source_url,
    corrected_at,
    local_date,
  };
}

const readVersions = (meal: MealRow) => JSON.parse(meal.versions_json ?? "[]") as MealVersion[];

/**
 * What a meal has been called: now, and before each correction.
 *
 * @param meal The meal.
 * @returns The descriptions.
 */
export function descriptionsOf(meal: MealRow): string[] {
  return [meal.description, ...readVersions(meal).map(({ description }) => description)];
}

/**
 * Correct a meal, keeping what it was so that `undoCorrection` can bring it back.
 *
 * @param db Database.
 * @param meal The meal as it is now.
 * @param values New estimate values.
 * @param at Unix seconds.
 * @param localDate The day it counts towards from now on, YYYY-MM-DD.
 */
export async function correctMeal(
  db: D1Database,
  meal: MealRow,
  values: MealUpdate,
  at: number,
  localDate = meal.local_date,
): Promise<void> {
  const versions = [...readVersions(meal), currentVersion(meal)].slice(-MAX_VERSIONS);
  // Together, so that the old version cannot be lost if the second fails.
  await db.batch([
    updateStatement(db, meal.id, values),
    versionsStatement(db, meal.id, versions, at),
    dateStatement(db, meal.id, localDate),
  ]);
}

/**
 * Bring a meal back to what it was before its last correction.
 *
 * @param db Database.
 * @param meal The meal as it is now.
 * @returns The meal as it was, or null if it has no correction to undo.
 */
export async function undoCorrection(db: D1Database, meal: MealRow): Promise<MealRow | null> {
  const versions = readVersions(meal);
  const previous = versions.pop();
  if (!previous) return null;
  await db.batch([
    updateStatement(db, meal.id, previous),
    versionsStatement(db, meal.id, versions, previous.corrected_at),
    dateStatement(db, meal.id, previous.local_date ?? meal.local_date),
  ]);
  return getMeal(db, meal.id);
}

function dateStatement(db: D1Database, id: number, localDate: string): D1PreparedStatement {
  return db.prepare("UPDATE meals SET local_date = ? WHERE id = ?").bind(localDate, id);
}

function versionsStatement(
  db: D1Database,
  id: number,
  versions: MealVersion[],
  correctedAt: number | null,
): D1PreparedStatement {
  return db
    .prepare("UPDATE meals SET versions_json = ?, corrected_at = ? WHERE id = ?")
    .bind(versions.length > 0 ? JSON.stringify(versions) : null, correctedAt, id);
}

/**
 * Load the meal of a chat that was corrected last, among those with a correction to undo.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The meal, or null if there is none.
 */
export async function getLastCorrectedMeal(
  db: D1Database,
  chatId: number,
): Promise<MealRow | null> {
  return db
    .prepare(
      `SELECT * FROM meals WHERE chat_id = ? AND versions_json IS NOT NULL
       ORDER BY corrected_at DESC, id DESC LIMIT 1`,
    )
    .bind(chatId)
    .first<MealRow>();
}

/** One photo of an album. */
export interface AlbumPhoto {
  message_id: number;
  file_id: string;
  /** Size of the file. */
  bytes: number;
  caption: string | null;
}

/**
 * Add a photo to an album.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param groupId Telegram's id for the album.
 * @param photo The photo.
 * @param at Unix seconds.
 */
export async function addAlbumPhoto(
  db: D1Database,
  chatId: number,
  groupId: string,
  photo: AlbumPhoto,
  at: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO album_photos (chat_id, group_id, message_id, file_id, bytes,
         caption, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(chatId, groupId, photo.message_id, photo.file_id, photo.bytes, photo.caption, at)
    .run();
}

/**
 * List the photos of an album that have arrived.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param groupId Telegram's id for the album.
 * @returns The photos in the order they were sent.
 */
export async function albumPhotos(
  db: D1Database,
  chatId: number,
  groupId: string,
): Promise<AlbumPhoto[]> {
  const { results } = await db
    .prepare(
      `SELECT message_id, file_id, bytes, caption FROM album_photos WHERE chat_id = ? AND group_id = ?
       ORDER BY message_id`,
    )
    .bind(chatId, groupId)
    .all<AlbumPhoto>();
  return results;
}

/**
 * Delete old albums. The meals logged from them stay.
 *
 * @param db Database.
 * @param olderThanUnix Albums from before this time are removed.
 */
export async function pruneAlbums(db: D1Database, olderThanUnix: number): Promise<void> {
  await db.prepare("DELETE FROM album_photos WHERE created_at < ?").bind(olderThanUnix).run();
}

/**
 * Load one meal.
 *
 * @param db Database.
 * @param id Meal id.
 * @returns The meal, or null if there is none.
 */
export async function getMeal(db: D1Database, id: number): Promise<MealRow | null> {
  return db.prepare("SELECT * FROM meals WHERE id = ?").bind(id).first<MealRow>();
}

/**
 * Tie a Telegram message to a meal. An existing link for the message is kept, with its text
 * brought up to date.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @param mealId Meal id.
 * @param text What the message says, for a message of the owner's.
 */
export async function linkMessage(
  db: D1Database,
  chatId: number,
  messageId: number,
  mealId: number,
  text: string | null = null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO meal_messages (chat_id, message_id, meal_id, text) VALUES (?, ?, ?, ?)
       ON CONFLICT (chat_id, message_id) DO UPDATE SET text = COALESCE(excluded.text, text)`,
    )
    .bind(chatId, messageId, mealId, text)
    .run();
}

/**
 * What a message tied to a meal said when it was last handled, and whether it is the message
 * the meal was logged from.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @returns The text, or null if it is not known, and whether no earlier message is tied to the
 *   same meal.
 */
export async function linkedText(
  db: D1Database,
  chatId: number,
  messageId: number,
): Promise<{ text: string | null; isFirst: boolean }> {
  const row = await db
    .prepare(
      `SELECT text, message_id = (SELECT MIN(message_id) FROM meal_messages AS other
         WHERE other.chat_id = link.chat_id AND other.meal_id = link.meal_id) AS is_first
       FROM meal_messages AS link WHERE chat_id = ? AND message_id = ?`,
    )
    .bind(chatId, messageId)
    .first<{ text: string | null; is_first: number }>();
  return { text: row?.text ?? null, isFirst: row?.is_first === 1 };
}

/**
 * Make a meal count towards another day.
 *
 * @param db Database.
 * @param id Meal id.
 * @param localDate The day, YYYY-MM-DD.
 */
export async function moveMeal(db: D1Database, id: number, localDate: string): Promise<void> {
  await dateStatement(db, id, localDate).run();
}

/**
 * Find the meal a Telegram message is tied to.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @returns The meal id, or null if the message is not linked.
 */
export async function findMealByMessage(
  db: D1Database,
  chatId: number,
  messageId: number,
): Promise<number | null> {
  const row = await db
    .prepare("SELECT meal_id FROM meal_messages WHERE chat_id = ? AND message_id = ?")
    .bind(chatId, messageId)
    .first<{ meal_id: number }>();
  return row?.meal_id ?? null;
}

/**
 * Load the most recently logged meal of a chat.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The meal, or null if the chat has none.
 */
export async function getLatestMeal(db: D1Database, chatId: number): Promise<MealRow | null> {
  return db
    .prepare("SELECT * FROM meals WHERE chat_id = ? ORDER BY id DESC LIMIT 1")
    .bind(chatId)
    .first<MealRow>();
}

/**
 * Delete the most recently logged meal of a chat, with its message links.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The deleted meal, or null if the chat has none.
 */
export async function deleteLatestMeal(db: D1Database, chatId: number): Promise<MealRow | null> {
  const meal = await getLatestMeal(db, chatId);
  if (!meal) return null;
  await deleteMeal(db, meal.id);
  return meal;
}

/**
 * Delete one meal, with its message links.
 *
 * @param db Database.
 * @param id Meal id.
 */
export async function deleteMeal(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM meal_messages WHERE meal_id = ?").bind(id),
    db.prepare("DELETE FROM meals WHERE id = ?").bind(id),
  ]);
}

/**
 * List a day's meals in the order they were eaten.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param date Local date, YYYY-MM-DD.
 * @returns The meals.
 */
export async function mealsForDate(
  db: D1Database,
  chatId: number,
  date: string,
): Promise<MealRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM meals WHERE chat_id = ? AND local_date = ? ORDER BY logged_at, id")
    .bind(chatId, date)
    .all<MealRow>();
  return results;
}

/**
 * List meals for an export, from a date onwards.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param fromDate First date as YYYY-MM-DD, or null for every meal.
 * @returns The meals, oldest first.
 */
export async function mealsSince(
  db: D1Database,
  chatId: number,
  fromDate: string | null,
): Promise<ExportMeal[]> {
  const { results } = await db
    .prepare(
      `SELECT local_date, logged_at, description, calories, protein_g, carbs_g, fat_g FROM meals
       WHERE chat_id = ? AND local_date >= ? ORDER BY local_date, logged_at, id`,
    )
    .bind(chatId, fromDate ?? "")
    .all<ExportMeal>();
  return results;
}

/**
 * Sum a day's meals.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param date Local date, YYYY-MM-DD.
 * @returns Totals, all zero for a day without meals.
 */
export async function totalsForDate(db: D1Database, chatId: number, date: string): Promise<Totals> {
  const row = await db
    .prepare(
      `SELECT ${TOTAL_COLUMNS} FROM meals WHERE chat_id = ? AND local_date = ?`,
    )
    .bind(chatId, date)
    .first<Totals>();
  return row!; // An aggregate always gives one row.
}

/**
 * Sum meals per day over a date range.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param fromDate First local date, inclusive.
 * @param toDate Last local date, inclusive.
 * @returns One entry per day that has meals, oldest first.
 */
export async function totalsByDate(
  db: D1Database,
  chatId: number,
  fromDate: string,
  toDate: string,
): Promise<(Totals & { local_date: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT local_date, ${TOTAL_COLUMNS} FROM meals
       WHERE chat_id = ? AND local_date BETWEEN ? AND ?
       GROUP BY local_date ORDER BY local_date`,
    )
    .bind(chatId, fromDate, toDate)
    .all<Totals & { local_date: string }>();
  return results;
}

/**
 * Save a meal under a name, replacing any saved meal with that name. A new name gets the
 * chat's highest number plus one; a replaced meal keeps its number.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param name Normalised name.
 * @param meal Values to copy.
 * @param createdAt Unix seconds.
 * @returns Whether an existing saved meal was replaced, and the saved meal's number.
 */
export async function saveMeal(
  db: D1Database,
  chatId: number,
  name: string,
  meal: SavedValues,
  createdAt: number,
): Promise<{ replaced: boolean; number: number }> {
  const existing = await getSavedMeal(db, chatId, name);
  // `daily` is left out of the update, so a meal saved again under the same name stays daily.
  // Its edits are forgotten: undoing one would bring back what it was before this.
  await db
    .prepare(
      `INSERT INTO saved_meals (chat_id, name, description, calories, protein_g, carbs_g,
         fat_g, confidence, note, items_json, created_at, number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT COALESCE(MAX(number), 0) + 1 FROM saved_meals WHERE chat_id = ?))
       ON CONFLICT (chat_id, name) DO UPDATE SET description = excluded.description,
         calories = excluded.calories, protein_g = excluded.protein_g,
         carbs_g = excluded.carbs_g, fat_g = excluded.fat_g, confidence = excluded.confidence, note = excluded.note,
         items_json = excluded.items_json, created_at = excluded.created_at,
         versions_json = NULL, edited_at = NULL`,
    )
    .bind(
      chatId,
      name,
      meal.description,
      meal.calories,
      meal.protein_g,
      meal.carbs_g,
      meal.fat_g,
      meal.confidence,
      meal.note,
      meal.items_json,
      createdAt,
      chatId,
    )
    .run();
  const saved = await getSavedMeal(db, chatId, name);
  return { replaced: existing !== null, number: saved!.number };
}

const readSavedVersions = (meal: SavedMealRow) =>
  JSON.parse(meal.versions_json ?? "[]") as SavedVersion[];

function savedValuesStatement(
  db: D1Database,
  meal: SavedMealRow,
  values: SavedValues,
  versions: SavedVersion[],
  editedAt: number | null,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE saved_meals SET description = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
         confidence = ?, note = ?, items_json = ?, versions_json = ?, edited_at = ?
       WHERE chat_id = ? AND name = ?`,
    )
    .bind(
      values.description,
      values.calories,
      values.protein_g,
      values.carbs_g,
      values.fat_g,
      values.confidence,
      values.note,
      values.items_json,
      versions.length > 0 ? JSON.stringify(versions) : null,
      editedAt,
      meal.chat_id,
      meal.name,
    );
}

/**
 * Change what a saved meal is, keeping its name, number and daily mark, and what it was so
 * that `undoSavedEdit` can bring it back.
 *
 * @param db Database.
 * @param meal The saved meal as it is now.
 * @param values New values.
 * @param at Unix seconds.
 */
export async function editSavedMeal(
  db: D1Database,
  meal: SavedMealRow,
  values: SavedValues,
  at: number,
): Promise<void> {
  const { description, calories, protein_g, carbs_g, fat_g, confidence, note, items_json } = meal;
  const { edited_at } = meal;
  const now = { description, calories, protein_g, carbs_g, fat_g, confidence, note, items_json, edited_at };
  const versions = [...readSavedVersions(meal), now].slice(-MAX_VERSIONS);
  await savedValuesStatement(db, meal, values, versions, at).run();
}

/**
 * Bring a saved meal back to what it was before its last edit.
 *
 * @param db Database.
 * @param meal The saved meal as it is now.
 * @returns The saved meal as it was, or null if it has no edit to undo.
 */
export async function undoSavedEdit(
  db: D1Database,
  meal: SavedMealRow,
): Promise<SavedMealRow | null> {
  const versions = readSavedVersions(meal);
  const previous = versions.pop();
  if (!previous) return null;
  await savedValuesStatement(db, meal, previous, versions, previous.edited_at).run();
  return getSavedMeal(db, meal.chat_id, meal.name);
}

/**
 * Load the saved meal of a chat that was edited last, among those with an edit to undo.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The saved meal, or null if there is none.
 */
export async function getLastEditedSavedMeal(
  db: D1Database,
  chatId: number,
): Promise<SavedMealRow | null> {
  return db
    .prepare(
      `SELECT * FROM saved_meals WHERE chat_id = ? AND versions_json IS NOT NULL
       ORDER BY edited_at DESC LIMIT 1`,
    )
    .bind(chatId)
    .first<SavedMealRow>();
}

/**
 * Load one saved meal.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param name Normalised name.
 * @returns The saved meal, or null if there is none.
 */
export async function getSavedMeal(
  db: D1Database,
  chatId: number,
  name: string,
): Promise<SavedMealRow | null> {
  return db
    .prepare("SELECT * FROM saved_meals WHERE chat_id = ? AND name = ?")
    .bind(chatId, name)
    .first<SavedMealRow>();
}

/**
 * Load one saved meal by its number.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param number The saved meal's number.
 * @returns The saved meal, or null if there is none.
 */
export async function getSavedMealByNumber(
  db: D1Database,
  chatId: number,
  number: number,
): Promise<SavedMealRow | null> {
  return db
    .prepare("SELECT * FROM saved_meals WHERE chat_id = ? AND number = ?")
    .bind(chatId, number)
    .first<SavedMealRow>();
}

/**
 * List a chat's saved meals.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The saved meals, in number order.
 */
export async function listSavedMeals(db: D1Database, chatId: number): Promise<SavedMealRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM saved_meals WHERE chat_id = ? ORDER BY number")
    .bind(chatId)
    .all<SavedMealRow>();
  return results;
}

/**
 * Mark or unmark a saved meal as one the owner has every day.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param name Normalised name.
 * @param daily Whether it is had every day.
 */
export async function setSavedMealDaily(
  db: D1Database,
  chatId: number,
  name: string,
  daily: boolean,
): Promise<void> {
  await db
    .prepare("UPDATE saved_meals SET daily = ? WHERE chat_id = ? AND name = ?")
    .bind(daily ? 1 : 0, chatId, name)
    .run();
}

/**
 * List the saved meals a chat has every day.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The daily saved meals, in number order.
 */
export async function listDailyMeals(db: D1Database, chatId: number): Promise<SavedMealRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM saved_meals WHERE chat_id = ? AND daily = 1 ORDER BY number")
    .bind(chatId)
    .all<SavedMealRow>();
  return results;
}

/**
 * Delete a saved meal and close the gap in the numbering: every higher number moves down
 * by one, so the list stays 1, 2, 3. Meals already logged from it are kept.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param name Normalised name.
 * @returns False if there was no saved meal with that name.
 */
export async function deleteSavedMeal(
  db: D1Database,
  chatId: number,
  name: string,
): Promise<boolean> {
  const saved = await getSavedMeal(db, chatId, name);
  if (!saved) return false;
  await db.batch([
    db.prepare("DELETE FROM saved_meals WHERE chat_id = ? AND name = ?").bind(chatId, name),
    // Shifted through negative values: the unique (chat_id, number) index is checked row by
    // row, so moving 4 to 3 directly can collide with a 3 that has not moved yet.
    db
      .prepare("UPDATE saved_meals SET number = -number WHERE chat_id = ? AND number > ?")
      .bind(chatId, saved.number),
    db
      .prepare("UPDATE saved_meals SET number = -number - 1 WHERE chat_id = ? AND number < 0")
      .bind(chatId),
  ]);
  return true;
}

/**
 * Remember which corrected meal the bot has just offered to change the saved meal of.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param mealId The corrected meal, or null once the offer is over.
 */
export async function setOfferedMeal(
  db: D1Database,
  chatId: number,
  mealId: number | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, offered_meal_id) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET offered_meal_id = excluded.offered_meal_id`,
    )
    .bind(chatId, mealId)
    .run();
}

/**
 * Load a chat's daily targets.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The targets, or null if none were set.
 */
export async function getTargets(db: D1Database, chatId: number): Promise<Targets | null> {
  return db
    .prepare("SELECT calories, protein_g FROM targets WHERE chat_id = ?")
    .bind(chatId)
    .first<Targets>();
}

/**
 * Set or replace a chat's daily targets.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param calories Daily kcal target.
 * @param proteinG Daily protein target in grams.
 */
export async function setTargets(
  db: D1Database,
  chatId: number,
  calories: number,
  proteinG: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO targets (chat_id, calories, protein_g) VALUES (?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET calories = excluded.calories,
         protein_g = excluded.protein_g`,
    )
    .bind(chatId, calories, proteinG)
    .run();
}

/**
 * Load a chat's preferences.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The settings, or null if the chat has never changed any.
 */
export async function getChatSettings(db: D1Database, chatId: number): Promise<ChatSettings | null> {
  return db
    .prepare(
      `SELECT summary_minutes, summary_enabled, last_summary_date, main_meals, last_aside_at,
         awaiting_body_at, offered_meal_id
       FROM chat_settings WHERE chat_id = ?`,
    )
    .bind(chatId)
    .first<ChatSettings>();
}

/**
 * Record that the chat has just used /check or /suggest, which log nothing themselves.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param at Unix seconds of the command's message.
 */
export async function markAside(db: D1Database, chatId: number, at: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, last_aside_at) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET last_aside_at = excluded.last_aside_at`,
    )
    .bind(chatId, at)
    .run();
}

/**
 * Note that the bot has asked for body details, or that it is no longer waiting for them.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param at Unix seconds of the question, or null to stop waiting.
 */
export async function setAwaitingBody(
  db: D1Database,
  chatId: number,
  at: number | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, awaiting_body_at) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET awaiting_body_at = excluded.awaiting_body_at`,
    )
    .bind(chatId, at)
    .run();
}

/**
 * Forget the last /check or /suggest. Called when a meal or a recipe is stored: from then on
 * the next message is about that, by the usual rules.
 *
 * @param db Database.
 * @param chatId Chat id.
 */
export async function clearAside(db: D1Database, chatId: number): Promise<void> {
  await db
    .prepare(
      "UPDATE chat_settings SET last_aside_at = NULL WHERE chat_id = ? AND last_aside_at IS NOT NULL",
    )
    .bind(chatId)
    .run();
}

/**
 * Store what a /check or /suggest showed.
 *
 * @param db Database.
 * @param aside What to insert.
 */
export async function insertAside(db: D1Database, aside: NewAside): Promise<void> {
  await db
    .prepare(
      `INSERT INTO asides (chat_id, request_message_id, reply_message_id, created_at, kind,
         payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      aside.chat_id,
      aside.request_message_id,
      aside.reply_message_id,
      aside.created_at,
      aside.kind,
      aside.payload_json,
    )
    .run();
}

/**
 * Find the /check or /suggest a Telegram message belongs to: the command or the bot's answer.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @returns The row, or null if the message belongs to none.
 */
export async function findAsideByMessage(
  db: D1Database,
  chatId: number,
  messageId: number,
): Promise<AsideRow | null> {
  return db
    .prepare(
      `SELECT * FROM asides WHERE chat_id = ?1 AND (
         request_message_id = ?2 OR reply_message_id = ?2)
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(chatId, messageId)
    .first<AsideRow>();
}

/**
 * Load what the newest /check or /suggest of a chat showed.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The row, or null if the chat has none.
 */
export async function getLatestAside(db: D1Database, chatId: number): Promise<AsideRow | null> {
  return db
    .prepare("SELECT * FROM asides WHERE chat_id = ? ORDER BY id DESC LIMIT 1")
    .bind(chatId)
    .first<AsideRow>();
}

/**
 * Record the meal a check was logged as.
 *
 * @param db Database.
 * @param id Aside id.
 * @param mealId Meal id.
 */
export async function markAsideLogged(db: D1Database, id: number, mealId: number): Promise<void> {
  await db.prepare("UPDATE asides SET meal_id = ? WHERE id = ?").bind(mealId, id).run();
}

/**
 * Delete old /check and /suggest answers.
 *
 * @param db Database.
 * @param olderThanUnix Rows created before this time are removed.
 */
export async function pruneAsides(db: D1Database, olderThanUnix: number): Promise<void> {
  await db.prepare("DELETE FROM asides WHERE created_at < ?").bind(olderThanUnix).run();
}

/**
 * Set how many main meals a chat eats in a day.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param mainMeals Number of main meals.
 */
export async function setMainMeals(
  db: D1Database,
  chatId: number,
  mainMeals: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, main_meals) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET main_meals = excluded.main_meals`,
    )
    .bind(chatId, mainMeals)
    .run();
}

/**
 * Set the time of the daily summary and turn it on.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param minutes Minutes after local midnight.
 * @param lastSummaryDate Local date to treat as already handled, or null.
 */
export async function setSummaryTime(
  db: D1Database,
  chatId: number,
  minutes: number,
  lastSummaryDate: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, summary_minutes, summary_enabled, last_summary_date)
       VALUES (?, ?, 1, ?)
       ON CONFLICT (chat_id) DO UPDATE SET summary_minutes = excluded.summary_minutes,
         summary_enabled = 1, last_summary_date = excluded.last_summary_date`,
    )
    .bind(chatId, minutes, lastSummaryDate)
    .run();
}

/**
 * Turn the daily summary on or off, keeping its time.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param enabled Whether the summary is sent.
 */
export async function setSummaryEnabled(
  db: D1Database,
  chatId: number,
  enabled: boolean,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, summary_enabled) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET summary_enabled = excluded.summary_enabled`,
    )
    .bind(chatId, enabled ? 1 : 0)
    .run();
}

/**
 * Record that a day's summary time has been handled, so it is not handled again.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param date Local date, YYYY-MM-DD.
 */
export async function markSummaryHandled(db: D1Database, chatId: number, date: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_settings (chat_id, last_summary_date) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET last_summary_date = excluded.last_summary_date`,
    )
    .bind(chatId, date)
    .run();
}

/**
 * Store a recipe.
 *
 * @param db Database.
 * @param recipe Recipe to insert.
 */
export async function insertRecipe(db: D1Database, recipe: NewRecipe): Promise<void> {
  await db
    .prepare(
      `INSERT INTO recipes (chat_id, request_message_id, reply_message_id, created_at, title,
         portions, calories, protein_g, carbs_g, fat_g, items_json, request, recipe_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      recipe.chat_id,
      recipe.request_message_id,
      recipe.reply_message_id,
      recipe.created_at,
      recipe.title,
      recipe.portions,
      recipe.calories,
      recipe.protein_g,
      recipe.carbs_g,
      recipe.fat_g,
      recipe.items_json,
      recipe.request,
      recipe.recipe_json,
    )
    .run();
  await clearAside(db, recipe.chat_id);
}

/**
 * Find the recipe a Telegram message belongs to: the request, the bot's reply, or a message
 * linked to it afterwards with `linkRecipeMessage`.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @returns The recipe, or null if the message belongs to none.
 */
export async function findRecipeByMessage(
  db: D1Database,
  chatId: number,
  messageId: number,
): Promise<RecipeRow | null> {
  return db
    .prepare(
      `SELECT * FROM recipes WHERE chat_id = ?1 AND (
         request_message_id = ?2 OR reply_message_id = ?2 OR id IN (
           SELECT recipe_id FROM recipe_messages WHERE chat_id = ?1 AND message_id = ?2))
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(chatId, messageId)
    .first<RecipeRow>();
}

/**
 * Tie another Telegram message to a recipe. An existing link for the message is kept.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param messageId Message id within the chat.
 * @param recipeId Recipe id.
 */
export async function linkRecipeMessage(
  db: D1Database,
  chatId: number,
  messageId: number,
  recipeId: number,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO recipe_messages (chat_id, message_id, recipe_id) VALUES (?, ?, ?)",
    )
    .bind(chatId, messageId, recipeId)
    .run();
}

/**
 * Load the newest recipe of a chat.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The recipe, or null if the chat has none.
 */
export async function getLatestRecipe(db: D1Database, chatId: number): Promise<RecipeRow | null> {
  return db
    .prepare("SELECT * FROM recipes WHERE chat_id = ? ORDER BY created_at DESC, id DESC LIMIT 1")
    .bind(chatId)
    .first<RecipeRow>();
}

/**
 * Load what a chat has told the bot about itself.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The row, or null if the chat has never stored anything.
 */
export async function getMemory(db: D1Database, chatId: number): Promise<MemoryRow | null> {
  return db.prepare("SELECT * FROM memory WHERE chat_id = ?").bind(chatId).first<MemoryRow>();
}

/**
 * Set or clear one note, leaving the others as they are.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param section Which note.
 * @param text The note, or null to clear it.
 */
export async function setMemoryNote(
  db: D1Database,
  chatId: number,
  section: MemoryNote,
  text: string | null,
): Promise<void> {
  // A column name cannot be bound; `section` is one of three fixed words.
  await db
    .prepare(
      `INSERT INTO memory (chat_id, ${section}) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET ${section} = excluded.${section}`,
    )
    .bind(chatId, text)
    .run();
}

/**
 * Set or clear the body note and the numbers read from it.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param text The note, or null to clear it.
 * @param bodyJson The note as a JSON `Body`, or null if there is none.
 */
export async function setMemoryBody(
  db: D1Database,
  chatId: number,
  text: string | null,
  bodyJson: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO memory (chat_id, body, body_json) VALUES (?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET body = excluded.body, body_json = excluded.body_json`,
    )
    .bind(chatId, text, bodyJson)
    .run();
}

/**
 * Log a day's weight, replacing any already logged for that day.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param localDate Local date, YYYY-MM-DD.
 * @param kg Weight in kilograms.
 */
export async function setWeight(
  db: D1Database,
  chatId: number,
  localDate: string,
  kg: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO weights (chat_id, local_date, kg) VALUES (?, ?, ?)
       ON CONFLICT (chat_id, local_date) DO UPDATE SET kg = excluded.kg`,
    )
    .bind(chatId, localDate, kg)
    .run();
}

/**
 * Load a chat's weight for the latest date that has one.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @returns The entry, or null if no weight was logged.
 */
export async function latestWeight(db: D1Database, chatId: number): Promise<WeightRow | null> {
  return db
    .prepare("SELECT * FROM weights WHERE chat_id = ? ORDER BY local_date DESC LIMIT 1")
    .bind(chatId)
    .first<WeightRow>();
}

/**
 * List a chat's weights from a date on.
 *
 * @param db Database.
 * @param chatId Chat id.
 * @param fromDate First local date, inclusive.
 * @returns The entries, oldest first.
 */
export async function weightsSince(
  db: D1Database,
  chatId: number,
  fromDate: string,
): Promise<WeightRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM weights WHERE chat_id = ? AND local_date >= ? ORDER BY local_date")
    .bind(chatId, fromDate)
    .all<WeightRow>();
  return results;
}

/**
 * Whether someone has joined with the password.
 *
 * @param db Database.
 * @param userId Telegram user id.
 * @returns True if they are a member. The owner is not one.
 */
export async function isMember(db: D1Database, userId: number): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM members WHERE user_id = ?").bind(userId).first();
  return row !== null;
}

/**
 * Let someone use the bot, and forget their password tries.
 *
 * @param db Database.
 * @param userId Telegram user id.
 * @param name Name to show the owner.
 * @param joinedAt Unix seconds.
 */
export async function addMember(
  db: D1Database,
  userId: number,
  name: string,
  joinedAt: number,
): Promise<void> {
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO members (user_id, name, joined_at) VALUES (?, ?, ?)")
      .bind(userId, name, joinedAt),
    db.prepare("DELETE FROM join_attempts WHERE user_id = ?").bind(userId),
  ]);
}

/**
 * List everyone who has joined.
 *
 * @param db Database.
 * @returns The members, in the order they joined.
 */
export async function listMembers(db: D1Database): Promise<MemberRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM members ORDER BY joined_at, user_id")
    .all<MemberRow>();
  return results;
}

/**
 * Stop someone from using the bot. What they logged is kept.
 *
 * @param db Database.
 * @param userId Telegram user id.
 */
export async function removeMember(db: D1Database, userId: number): Promise<void> {
  await db.prepare("DELETE FROM members WHERE user_id = ?").bind(userId).run();
}

/**
 * Count one password try.
 *
 * @param db Database.
 * @param userId Telegram user id.
 * @param now Unix seconds.
 * @param windowSeconds How long after the first try the count starts again.
 * @returns The number of tries in the current window, this one included.
 */
export async function countJoinAttempt(
  db: D1Database,
  userId: number,
  now: number,
  windowSeconds: number,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO join_attempts (user_id, tries, window_start) VALUES (?1, 1, ?2)
       ON CONFLICT (user_id) DO UPDATE SET
         tries = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE tries + 1 END,
         window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
       RETURNING tries`,
    )
    .bind(userId, now, windowSeconds)
    .first<{ tries: number }>();
  if (!row) throw new Error("Counting a password try returned no row");
  return row.tries;
}

/**
 * Delete old password tries.
 *
 * @param db Database.
 * @param olderThanUnix Windows that started before this time are removed.
 */
export async function pruneJoinAttempts(db: D1Database, olderThanUnix: number): Promise<void> {
  await db.prepare("DELETE FROM join_attempts WHERE window_start < ?").bind(olderThanUnix).run();
}

/**
 * Give someone a key for logging saved meals from a shortcut. It replaces the one they had.
 *
 * @param db Database.
 * @param userId Telegram user id.
 * @param keyHash Hash of the key.
 * @param at Unix seconds.
 */
export async function setLogKey(
  db: D1Database,
  userId: number,
  keyHash: string,
  at: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO log_keys (user_id, key_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         key_hash = excluded.key_hash, created_at = excluded.created_at`,
    )
    .bind(userId, keyHash, at)
    .run();
}

/**
 * Load the hash of someone's key for logging from a shortcut.
 *
 * @param db Database.
 * @param userId Telegram user id.
 * @returns The hash, or null if they have no key.
 */
export async function getLogKeyHash(db: D1Database, userId: number): Promise<string | null> {
  return db
    .prepare("SELECT key_hash FROM log_keys WHERE user_id = ?")
    .bind(userId)
    .first<string>("key_hash");
}
