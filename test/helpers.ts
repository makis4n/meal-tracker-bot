import { env } from "cloudflare:workers";
import type { Body } from "../src/body";
import type { MealRow, SavedMealRow } from "../src/db";
import type { Estimator, MealEstimate, Memory } from "../src/estimate";
import { handleUpdate, type Deps } from "../src/handler";
import type { AfterRecipe, Recipe } from "../src/recipe";
import type { Suggestions } from "../src/suggest";
import type { TelegramApi, TelegramMessage, TelegramUpdate } from "../src/telegram";

// The estimator's answers, which may carry a `remember`.
type MealAnswer = Awaited<ReturnType<Estimator["estimate"]>>;
type FollowUpAnswer = Awaited<ReturnType<Estimator["interpret"]>>;
type RecipeAnswer = Awaited<ReturnType<Estimator["recipe"]>>;
type RecipeChangeAnswer = Awaited<ReturnType<Estimator["reviseRecipe"]>>;

export const OWNER = 4242;
export const STRANGER = 999;

/** Unix seconds of an ISO instant. */
export const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
/** Monday 21 December 2026, 12:00 in Stockholm. */
export const NOON = at("2026-12-21T11:00:00Z");

export class FakeTelegram implements TelegramApi {
  sent: {
    chatId: number;
    text: string;
    replyTo: number | undefined;
    messageId: number;
    /** Present only for messages sent in HTML mode. */
    html?: true;
  }[] = [];
  documents: { chatId: number; name: string; caption: string; content: string }[] = [];
  documentError: Error | null = null;
  actions: number[] = [];
  downloads: string[] = [];
  downloadError: Error | null = null;
  sendError: Error | null = null;
  private nextMessageId = 1000;

  async sendMessage(
    chatId: number,
    text: string,
    opts?: { replyToMessageId?: number; html?: boolean },
  ) {
    if (this.sendError) throw this.sendError;
    const messageId = this.nextMessageId++;
    this.sent.push({
      chatId,
      text,
      replyTo: opts?.replyToMessageId,
      messageId,
      ...(opts?.html ? { html: true as const } : {}),
    });
    return { message_id: messageId };
  }

  async sendDocument(
    chatId: number,
    { name, content }: { name: string; content: string },
    caption: string,
  ) {
    if (this.documentError) throw this.documentError;
    this.documents.push({ chatId, name, caption, content });
  }

  async sendChatAction(chatId: number) {
    this.actions.push(chatId);
  }

  async downloadFile(fileId: string) {
    this.downloads.push(fileId);
    if (this.downloadError) throw this.downloadError;
    return { bytes: new Uint8Array([1, 2, 3]).buffer, mediaType: "image/png" };
  }

  get lastText(): string {
    return this.sent.at(-1)?.text ?? "";
  }
}

/** Answers each call with the next scripted result; an Error is thrown. */
export class FakeEstimator implements Estimator {
  estimates: Parameters<Estimator["estimate"]>[0][] = [];
  revisions: { previous: MealEstimate; correction: string }[] = [];
  interpretations: Parameters<Estimator["interpret"]>[0][] = [];
  private script: (MealAnswer | Error)[] = [];
  private followUps: (FollowUpAnswer | Error)[] = [];
  recipes: Parameters<Estimator["recipe"]>[0][] = [];
  private cookings: (RecipeAnswer | Error)[] = [];
  recipeRevisions: Parameters<Estimator["reviseRecipe"]>[0][] = [];
  private recipeChanges: (RecipeChangeAnswer | Error)[] = [];
  recipeAdjustments: Parameters<Estimator["adjustRecipe"]>[0][] = [];
  private adjustments: (Recipe | Error)[] = [];
  suggestions: Parameters<Estimator["suggest"]>[0][] = [];
  private menus: (Suggestions | Error)[] = [];
  memories: Memory[] = [];
  bodyReads: string[] = [];
  private bodies: (Body | Error)[] = [];

  /** When each message was sent, as told to the model. */
  sentAts: (string | undefined)[] = [];

  withMemory(memory: Memory, sentAt?: string) {
    this.memories.push(memory);
    this.sentAts.push(sentAt);
    return this;
  }

  /** Script the answers to reading a body note. */
  willReadBody(...results: (Body | Error)[]) {
    this.bodies.push(...results);
  }

  async readBody(text: string) {
    this.bodyReads.push(text);
    const result = this.bodies.shift();
    if (!result) throw new Error("FakeEstimator has no scripted body left");
    if (result instanceof Error) throw result;
    return result;
  }

  willReturn(...results: (MealAnswer | Error)[]) {
    this.script.push(...results);
  }

  async estimate(input: Parameters<Estimator["estimate"]>[0]) {
    this.estimates.push(input);
    return this.next();
  }

  /** Script the answers to messages sent shortly after a meal without replying. */
  willInterpret(...results: (FollowUpAnswer | Error)[]) {
    this.followUps.push(...results);
  }

  async interpret(input: Parameters<Estimator["interpret"]>[0]) {
    this.interpretations.push(input);
    const result = this.followUps.shift();
    if (!result) throw new Error("FakeEstimator has no scripted follow-up left");
    if (result instanceof Error) throw result;
    return result;
  }

  /** Script the answers to /recipe. */
  willCook(...results: (RecipeAnswer | Error)[]) {
    this.cookings.push(...results);
  }

  async recipe(input: Parameters<Estimator["recipe"]>[0]) {
    this.recipes.push(input);
    const result = this.cookings.shift();
    if (!result) throw new Error("FakeEstimator has no scripted recipe left");
    if (result instanceof Error) throw result;
    return result;
  }

  /** Script the answers to replies that change a recipe. A bare recipe is a full answer. */
  willRevise(...results: (RecipeChangeAnswer | Recipe | Error)[]) {
    this.recipeChanges.push(
      ...results.map((result) =>
        result instanceof Error || "recipe" in result
          ? result
          : { recipe: result, summary: "", alternatives: [], full: true },
      ),
    );
  }

  async reviseRecipe(input: Parameters<Estimator["reviseRecipe"]>[0]) {
    this.recipeRevisions.push(input);
    const result = this.recipeChanges.shift();
    if (!result) throw new Error("FakeEstimator has no scripted recipe change left");
    if (result instanceof Error) throw result;
    return result;
  }

  /** Script the answers to adjustments. Unscripted ones return the recipe unchanged. */
  routings: Parameters<Estimator["routeAfterRecipe"]>[0][] = [];
  private routes: (AfterRecipe | Error)[] = [];

  /** Script what a plain message after a recipe is taken to be. Unscripted, it is a meal. */
  willRoute(...results: (Partial<AfterRecipe> & Pick<AfterRecipe, "kind"> | AfterRecipe["kind"] | Error)[]) {
    this.routes.push(
      ...results.map((result) =>
        result instanceof Error
          ? result
          : { portions: 0, corrected: 0, ...(typeof result === "string" ? { kind: result } : result) },
      ),
    );
  }

  async routeAfterRecipe(input: Parameters<Estimator["routeAfterRecipe"]>[0]) {
    this.routings.push(input);
    const result = this.routes.shift() ?? { kind: "meal" as const, portions: 0, corrected: 0 };
    if (result instanceof Error) throw result;
    return result;
  }

  willAdjust(...results: (Recipe | Error)[]) {
    this.adjustments.push(...results);
  }

  async adjustRecipe(input: Parameters<Estimator["adjustRecipe"]>[0]) {
    this.recipeAdjustments.push(input);
    const result = this.adjustments.shift() ?? input.recipe;
    if (result instanceof Error) throw result;
    return result;
  }

  /** Script the answers to /suggest. */
  willSuggest(...results: (Suggestions | Error)[]) {
    this.menus.push(...results);
  }

  async suggest(input: Parameters<Estimator["suggest"]>[0]) {
    this.suggestions.push(input);
    const result = this.menus.shift();
    if (!result) throw new Error("FakeEstimator has no scripted suggestions left");
    if (result instanceof Error) throw result;
    return result;
  }

  async revise(previous: MealEstimate, correction: string) {
    this.revisions.push({ previous, correction });
    return this.next();
  }

  private next(): MealAnswer {
    const result = this.script.shift();
    if (!result) throw new Error("FakeEstimator has no scripted result left");
    if (result instanceof Error) throw result;
    return result;
  }
}

/**
 * A stubbed API answer with the `remember` and `days_ago` that the formats require, as when
 * there is nothing to remember and no day was named. A follow-up answer carries it in its estimate.
 */
export function withRemember(value: object) {
  return {
    remember: "",
    days_ago: -1,
    ...value,
    ...("estimate" in value
      ? { estimate: { remember: "", days_ago: -1, ...(value.estimate as object) } }
      : {}),
  };
}

/** A one-item estimate. Without carbs and fat, it is like one stored before those were tracked. */
export function estimateOf(
  description: string,
  calories: number,
  protein_g: number,
  carbs_g?: number,
  fat_g?: number,
): MealEstimate {
  return {
    is_meal: true,
    description,
    items: [
      {
        name: description,
        grams: 100,
        calories,
        protein_g,
        ...(carbs_g === undefined ? {} : { carbs_g }),
        ...(fat_g === undefined ? {} : { fat_g }),
      },
    ],
    confidence: "medium",
    note: "",
    source: "",
  };
}

export const notAMeal: MealEstimate = {
  is_meal: false,
  description: "",
  items: [],
  confidence: "low",
  note: "",
  source: "",
};

/** A bot wired to the real test database and fake Telegram and Claude. */
export function createBot(now?: () => number) {
  const telegram = new FakeTelegram();
  const estimator = new FakeEstimator();
  const deps: Deps = {
    db: env.DB,
    telegram,
    estimator,
    config: {
      allowedUserId: OWNER,
      accessPassword: "",
      timeZone: "Europe/Stockholm",
      defaultSummaryMinutes: 21 * 60,
    },
    now,
  };
  let nextId = 1;

  /** Deliver a message from the owner's private chat unless `fields` says otherwise. */
  async function send(fields: Partial<TelegramMessage>): Promise<TelegramUpdate> {
    const id = nextId++;
    const update: TelegramUpdate = {
      update_id: id,
      message: {
        message_id: id,
        from: { id: OWNER },
        chat: { id: OWNER, type: "private" },
        date: NOON,
        ...fields,
      },
    };
    await handleUpdate(update, deps);
    return update;
  }

  /** `reply_to_message` for a reply to the message with this id. */
  const replyTo = (messageId: number): TelegramMessage => ({
    message_id: messageId,
    chat: { id: OWNER, type: "private" },
    date: NOON,
  });

  return { telegram, estimator, deps, send, replyTo };
}

export async function rows<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  return (await env.DB.prepare(sql).all<T>()).results;
}

export const meals = () => rows<MealRow>("SELECT * FROM meals ORDER BY id");

export const savedMeals = () => rows<SavedMealRow>("SELECT * FROM saved_meals ORDER BY name");

export const links = () =>
  rows<{ message_id: number; meal_id: number }>(
    "SELECT message_id, meal_id FROM meal_messages ORDER BY message_id",
  );

export async function rowCounts() {
  const counts: Record<string, number> = {};
  const tables = [
    "meals",
    "meal_messages",
    "targets",
    "processed_updates",
    "saved_meals",
    "recipes",
    "recipe_messages",
    "asides",
    "memory",
    "weights",
    "members",
    "join_attempts",
  ];
  for (const table of tables) {
    const [row] = await rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = row?.n ?? -1;
  }
  return counts;
}

export const NOTHING_STORED = {
  meals: 0,
  meal_messages: 0,
  targets: 0,
  processed_updates: 0,
  saved_meals: 0,
  recipes: 0,
  recipe_messages: 0,
  asides: 0,
  memory: 0,
  weights: 0,
  members: 0,
  join_attempts: 0,
};
