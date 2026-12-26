import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { BODY_SYSTEM_PROMPT, BodySchema, type Body } from "./body";
import {
  RECIPE_SYSTEM_PROMPT,
  RecipeSchema,
  RecipeChangeSchema,
  type RecipeChange,
  type PortionAim,
  type Recipe,
  AFTER_RECIPE_SYSTEM_PROMPT,
  AfterRecipeSchema,
  type AfterRecipe,
} from "./recipe";
import { SUGGEST_SYSTEM_PROMPT, SuggestionsSchema, type Suggestions } from "./suggest";

const ItemSchema = z.object({
  name: z.string(),
  grams: z.number(),
  calories: z.number(),
  protein_g: z.number(),
  carbs_g: z.number(),
  fat_g: z.number(),
});

// No totals on purpose: the code sums the items rather than trusting model arithmetic.
export const MealEstimateSchema = z.object({
  is_meal: z.boolean(),
  description: z.string(),
  // Meals stored before carbs and fat were tracked have none. New answers must (see below).
  items: z.array(ItemSchema.partial({ carbs_g: true, fat_g: true })),
  confidence: z.enum(["low", "medium", "high"]),
  note: z.string(),
  // The page published figures came from, or "". Model text: read it through `sourceUrl`.
  source: z.string(),
});

export type MealEstimate = z.infer<typeof MealEstimateSchema>;

const MAX_SOURCE_LENGTH = 300;
// Further back, a date in a message is likelier misread than meant.
const MAX_DAYS_AGO = 30;

/**
 * Check the model's `source` before it is stored or shown, since model text is untrusted.
 *
 * @param source The estimate's `source`.
 * @returns The address if it is an http or https one of at most 300 characters with no
 *   whitespace (so it cannot add lines to a reply), otherwise null.
 */
export function sourceUrl(source: string): string | null {
  return /^https?:\/\/\S+$/.test(source) && source.length <= MAX_SOURCE_LENGTH ? source : null;
}

/** The site of a web address, without a leading "www.", or null if it is not an address. */
function siteOf(address: string): string | null {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Blank a `source` that the model cannot have got from a search: one whose site is neither
 * among the pages a search returned in this call nor the site the meal already had. Without
 * this, an invented address would be shown as where the figures came from.
 */
function checkSource<T>(result: T, allowed: Set<string>): T {
  const check = (estimate: MealEstimate): MealEstimate => {
    const site = siteOf(estimate.source);
    return site !== null && allowed.has(site) ? estimate : { ...estimate, source: "" };
  };
  if (typeof result !== "object" || result === null) return result;
  if ("estimate" in result) {
    return { ...result, estimate: check((result as unknown as FollowUp).estimate) };
  }
  return "source" in result ? (check(result as unknown as MealEstimate) as unknown as T) : result;
}

/** An answer with any `remember` taken out, at the top level and on a nested estimate. */
function forgetting<T>(answer: T): T {
  if (typeof answer !== "object" || answer === null) return answer;
  const { remember: _dropped, ...rest } = answer as T & { remember?: string };
  const nested = (rest as { estimate?: unknown }).estimate;
  return (
    typeof nested === "object" && nested !== null
      ? { ...rest, estimate: forgetting(nested) }
      : rest
  ) as T;
}

/** What a message sent shortly after a logged meal turned out to be. */
export const FollowUpSchema = z.object({
  // ate_checked only for a meal that was checked: it was eaten, as it was or changed.
  target: z.enum(["previous_meal", "new_meal", "ate_checked"]),
  estimate: MealEstimateSchema,
});

export type FollowUp = z.infer<typeof FollowUpSchema>;

// What the model is asked for also has `remember`, a lasting fact the user's words state, or "".
// It is not in the schemas above, which are also the shapes of what is stored.
const MealAnswerSchema = MealEstimateSchema.extend({
  items: z.array(ItemSchema),
  remember: z.string(),
  // How many days before the message it was eaten, or -1 when the user does not say.
  days_ago: z.number(),
});
const FollowUpAnswerSchema = FollowUpSchema.extend({ estimate: MealAnswerSchema });
const RecipeAnswerSchema = RecipeSchema.extend({ remember: z.string() });
const RecipeChangeAnswerSchema = RecipeChangeSchema.extend({ remember: z.string() });

/** An answer, with the lasting fact the model found in the user's words, if it found one. */
export type Remembering<T> = T & { remember?: string };
/** A meal as answered: also with how many days ago it was eaten, if the user said so. */
export type MealAnswer = Remembering<MealEstimate> & { days_ago?: number };
/** A follow-up answer, whose estimate carries the lasting fact. */
export type FollowUpAnswer = FollowUp & { estimate: MealAnswer };

/** Leave out an empty `remember`, so that nothing to remember looks the same as none at all. */
function dropEmptyRemember<T extends { remember?: string }>(answer: T): T {
  if (answer.remember !== "") return answer;
  const { remember: _, ...rest } = answer;
  return rest as T;
}

/** Leave out `days_ago` when the user did not say, or when it is not a number of days. */
function dropUnsaidDay<T extends { days_ago?: number }>(answer: T): T {
  const { days_ago, ...rest } = answer;
  const isSaid = days_ago !== undefined && Number.isInteger(days_ago) && days_ago >= 0;
  return isSaid && days_ago <= MAX_DAYS_AGO ? answer : (rest as T);
}

/** The owner's standing notes that requests carry. An empty string means there is none. */
export interface Memory {
  /** How they eat and cook. */
  food: string;
  /** Where they are and where they eat out. */
  place: string;
  /** Their preferences for recipes. */
  recipes: string;
}

export interface Estimator {
  /**
   * An estimator like this one whose requests carry these notes. `sentAt` is when the message
   * being handled was sent, in words.
   */
  withMemory(memory: Memory, sentAt?: string): Estimator;
  /** Read a note the owner wrote about their body into numbers. No other note is attached. */
  readBody(text: string): Promise<Body>;
  estimate(input: {
    /** Photos of one meal, or none. */
    images?: { base64: string; mediaType: string }[];
    text?: string;
    /** What one portion of a recipe that `text` speaks of comes to. */
    recipe?: string;
  }): Promise<MealAnswer>;
  revise(previous: MealEstimate, correction: string): Promise<MealAnswer>;
  /**
   * Decide whether a message that is not a reply corrects the meal logged just before it
   * or describes a new one, and estimate accordingly.
   */
  interpret(input: {
    text: string;
    previous: MealEstimate;
    minutesAgo: number;
    /** True when `previous` was only checked, not logged. */
    checked?: boolean;
    /** The day `previous` counts towards, in words, if that is not today. */
    day?: string;
  }): Promise<FollowUpAnswer>;
  /**
   * Write a recipe for what the user asked for, with portions sized to `aim` if there is one.
   */
  recipe(input: { request: string; aim: PortionAim | null }): Promise<Remembering<Recipe>>;
  /** Change the amounts of a recipe whose `portion` missed `aim`, so that it comes closer. */
  adjustRecipe(input: {
    request: string;
    recipe: Recipe;
    portion: PortionAim;
    aim: PortionAim;
  }): Promise<Recipe>;
  /**
   * Decide what a message sent right after a recipe, without replying to it, is about.
   */
  routeAfterRecipe(input: {
    text: string;
    title: string;
    /** How many portions the recipe makes. */
    portions: number;
    ingredients: string[];
    /** Swaps the bot has just offered for a removed ingredient, or none. */
    offered: string[];
    /** How long ago the recipe was given. */
    minutesAgo: number;
    /** The meals that the message may correct, newest first. */
    logged: string[];
    /** A meal checked, but not logged, after the recipe and after those meals, if any. */
    checked?: string;
  }): Promise<AfterRecipe>;
  /** Apply the change the user asked for to a recipe written for `request`. */
  reviseRecipe(input: {
    request: string;
    recipe: Recipe;
    change: string;
    aim: PortionAim | null;
  }): Promise<Remembering<RecipeChange>>;
  /**
   * Search the web for a restaurant's menu and suggest what to order, within `budget` if there
   * is one. Throws EstimateError "search_off", without a model call, if web search is off.
   */
  suggest(input: { restaurant: string; budget: PortionAim | null }): Promise<Suggestions>;
}

/** A failed estimate. `reason` is a short machine-readable code meant for logs. */
export class EstimateError extends Error {
  constructor(
    public reason: string,
    message?: string,
  ) {
    super(message ?? `Estimate failed: ${reason}`);
    this.name = "EstimateError";
  }
}

const SYSTEM_PROMPT = `You estimate what one person ate, from a photo, a short description, or both, for their personal log of calories, protein, carbs and fat.

Anything the user states, such as weights, ingredients, brand, cooking method or "half of this", is fact and overrides what the photo suggests. Weights are as eaten, so cooked weight for cooked food. Include cooking fat, dressings and sauces as their own items when they are likely present, since they are the usual source of under-counting. If the photo shows a nutrition label or packaging with figures, read the figures and scale them to the amount eaten instead of estimating.

Give one item per distinct food, each with its weight in grams, calories and grams of protein, carbs and fat. Carbs are as on a European label, so without fibre. An item in an earlier estimate that has no carbs or fat yet gets them estimated. The description is a short name for the whole meal, about six words at most. Confidence reflects mostly how sure you are about portion sizes. The note is one short sentence naming the biggest uncertainty, or an empty string if there is none. The source is an empty string by default.

The remember field is for a lasting fact about how this person eats or cooks that their own words in this message state: a usual portion, a product they always use, the size of their plates or bowls, how they cook. Write it as one short plain sentence, for example "Rice portions are about 250 g cooked." Leave it as an empty string for anything that is only about this meal (what it was, or how much of it they ate this time), for anything already in the notes they have given, for anything inferred from a photo, and whenever in doubt.

The days_ago field is for when the user's words say on which day they ate it: 1 for "yesterday" or "last night", 3 for "on Tuesday" in a message sent on a Friday, 0 for "today". Count from the day the message was sent. It is -1 when their words name no day, which is the usual case.

Drinks that contain calories count. If there is no food or drink to log, set is_meal to false and leave the items empty. The user may write in English or Swedish; always answer in English.`;

// Appended to the system prompt only when the web search tool is offered.
const SEARCH_PROMPT = `You can search the web. Search only when the user's words name a specific restaurant, chain, brand or packaged product whose published nutrition figures would be more accurate than your estimate, and use at most two searches. Do not search for home-cooked, generic or unbranded food.

When you use published figures, scale them to the amount eaten, and put the web address of the page they came from in source. When you do not search, or find no published figures, estimate as usual and leave source as an empty string. If you searched and found nothing, say so in the note. When you are correcting an estimate that already has a source and its figures still come from that page, such as when only the amount eaten changes, keep the source.

Your final answer is only the JSON.`;

const MAX_MEAL_SEARCHES = 2;
// Finding a menu and its nutrition figures takes more looking than one named product.
const MAX_SUGGEST_SEARCHES = 3;
const MAX_SEARCH_CONTINUATIONS = 3;
// One deadline for a search request and all its continuations, while the webhook waits.
const SEARCH_TIMEOUT_MS = 50_000;
// With less than this left, another attempt is not worth sending.
const MIN_SEARCH_ATTEMPT_MS = 5_000;

// A recipe is a longer answer than an estimate, so it gets more than the client's timeout.
const RECIPE_TIMEOUT_MS = 50_000;
// An adjustment follows a first call while the webhook is still waiting, so it gets less.
// Routing is a one-word answer, and the recipe change it may lead to still has to run after it.
const ROUTE_TIMEOUT_MS = 15_000;
const ADJUST_TIMEOUT_MS = 30_000;
// Reading a body note is a few fields from a few words.
const BODY_TIMEOUT_MS = 15_000;

const NO_MEMORY: Memory = { food: "", place: "", recipes: "" };
const FOOD_NOTE =
  "What the user has told you about how they eat and cook (use it unless this message says otherwise)";
const SENT_NOTE = "This message was sent on";
const PLACE_NOTE = "Where the user is and where they eat out";
const RECIPES_NOTE =
  "The user's standing preferences for recipes (this request overrides them where they differ)";

const DECIDE_AFTER_MEAL =
  `Decide what the message is. If it corrects, renames or adjusts the meal above, for example by saying what the food really was, changing a portion, saying on which day it was eaten, or adding something that was part of that meal, set target to "previous_meal" and return the full updated estimate for that meal, keeping unaffected items as they were. If it describes something else they ate or drank, set target to "new_meal" and return an estimate of only the new food. If it is neither, set target to "new_meal" and is_meal to false with empty items.`;
// A check is about a meal not eaten yet, so having eaten it is news and not a correction.
const DECIDE_AFTER_CHECK =
  `Decide what the message is. If it says they have eaten the meal above, as it was, changed or with more food, for example "had it without the fries", "ate it plus an apple" or "I had it yesterday", set target to "ate_checked" and return a full estimate of all they ate, keeping unaffected items as they were. If it only changes what they are asking about, for example "double chicken, no sauce" or "what about a large one", set target to "previous_meal" and return the full updated estimate for that meal. If it describes something else they ate or drank, set target to "new_meal" and return an estimate of only that. If it is none of these, set target to "new_meal" and is_meal to false with empty items.`;
const ALBUM_NOTE =
  "These photos belong to one meal. They may show different dishes, the same food again, or its packaging or nutrition label. Count each food once.";

type Effort = NonNullable<Anthropic.Beta.BetaOutputConfig["effort"]>;
type ImageMediaType = Anthropic.Beta.BetaBase64ImageSource["media_type"];

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
];

const perPortionAim = (aim: PortionAim | null) =>
  `Per-portion aim: ${aim ? `${aim.calories} kcal and ${aim.protein_g} g protein` : "none"}.`;

/** Add a note as a last paragraph of the request's text. An empty note changes nothing. */
function withNote(
  content: Anthropic.Beta.BetaContentBlockParam[],
  label: string,
  note: string,
): Anthropic.Beta.BetaContentBlockParam[] {
  if (!note) return content;
  return content.map((block) =>
    block.type === "text" ? { ...block, text: `${block.text}\n\n${label}: ${note}` } : block,
  );
}

function toEstimateError(error: unknown): unknown {
  if (error instanceof Anthropic.AuthenticationError) return new EstimateError("auth", error.message);
  if (error instanceof Anthropic.RateLimitError) {
    return new EstimateError("rate_limit", error.message);
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new EstimateError("timeout", error.message);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new EstimateError("connection", error.message);
  }
  if (error instanceof Anthropic.APIError) {
    return new EstimateError(`api_${error.status}`, error.message);
  }
  // What is left of the SDK's own errors is parse() failing on cut-off or invalid JSON.
  if (error instanceof Anthropic.AnthropicError) {
    return new EstimateError("unparseable", error.message);
  }
  return error;
}

/**
 * Create a Claude-backed meal estimator.
 *
 * @param opts.apiKey Anthropic API key.
 * @param opts.model Model id.
 * @param opts.effort Effort level; anything unrecognised falls back to "medium".
 * @param opts.webSearch Whether meal estimates from the user's words may search the web, and
 *   whether menu suggestions, which need it, are available at all.
 * @param opts.timeZone IANA timezone, given to the search as the user's location.
 * @returns The estimator, with no notes attached. Its methods throw EstimateError when the API
 *   call fails or yields no usable output.
 */
export function createEstimator(opts: {
  apiKey: string;
  model: string;
  effort: string;
  webSearch: boolean;
  timeZone: string;
}): Estimator {
  return estimatorWith(opts, NO_MEMORY);
}

function estimatorWith(
  opts: Parameters<typeof createEstimator>[0],
  memory: Memory,
  sentAt = "",
): Estimator {
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: 35_000 });
  const effort = EFFORTS.find((e) => e === opts.effort) ?? "medium";
  const webSearchTool = (maxUses: number): Anthropic.Beta.BetaWebSearchTool20260318 => ({
    type: "web_search_20260318",
    name: "web_search",
    max_uses: maxUses,
    // Called directly, so that no code execution blocks come with the answer.
    allowed_callers: ["direct"],
    user_location: { type: "approximate", timezone: opts.timeZone },
  });

  async function request<Schema extends z.ZodType>(
    schema: Schema,
    content: Anthropic.Beta.BetaContentBlockParam[],
    system: string,
    timeout?: number,
    effortOverride?: Effort,
  ): Promise<z.infer<Schema>> {
    let response;
    try {
      response = await client.beta.messages.parse(
        {
          model: opts.model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          // A safety-classifier decline is retried server-side on the recommended model.
          fallbacks: "default",
          output_config: { effort: effortOverride ?? effort, format: betaZodOutputFormat(schema) },
          system,
          messages: [{ role: "user", content }],
        },
        // The SDK rejects a `timeout` key that is present but undefined.
        timeout === undefined ? undefined : { timeout },
      );
    } catch (error) {
      throw toEstimateError(error);
    }
    if (response.stop_reason !== "end_turn" || !response.parsed_output) {
      throw new EstimateError(String(response.stop_reason));
    }
    return response.parsed_output;
  }

  // create() rather than parse(): parse() reads the first text block, which after a search may
  // be what Claude wrote before it, not the answer.
  async function searchRequest<Schema extends z.ZodType>(
    schema: Schema,
    content: Anthropic.Beta.BetaContentBlockParam[],
    system: string,
    maxSearches: number,
    // Sites a source may name: filled here with the pages the searches return.
    sites: Set<string>,
  ): Promise<z.infer<Schema>> {
    const deadline = Date.now() + SEARCH_TIMEOUT_MS;
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content }];
    let response: Anthropic.Beta.BetaMessage;
    let searches = 0;
    try {
      for (let continuations = 0; ; continuations++) {
        const timeout = deadline - Date.now();
        if (timeout < MIN_SEARCH_ATTEMPT_MS) throw new EstimateError("timeout");
        try {
          response = await client.beta.messages.create(
            {
              model: opts.model,
              max_tokens: 16000,
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              output_config: { effort, format: betaZodOutputFormat(schema) },
              system,
              tools: [webSearchTool(maxSearches)],
              messages,
            },
            { timeout },
          );
        } catch (error) {
          throw toEstimateError(error);
        }
        searches += response.usage.server_tool_use?.web_search_requests ?? 0;
        for (const block of response.content) {
          if (block.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
          for (const found of block.content) {
            const site = siteOf(found.url);
            if (site !== null) sites.add(site);
          }
        }
        if (response.stop_reason !== "pause_turn" || continuations === MAX_SEARCH_CONTINUATIONS) break;
        // The paused turn goes back unchanged, with no user message after it, to be continued.
        messages.push({ role: "assistant", content: response.content });
      }
    } finally {
      // Logged even when a later attempt fails: the searches already made are still billed.
      if (searches > 0) console.log(`Web searches used: ${searches}`);
    }
    if (response.stop_reason !== "end_turn") throw new EstimateError(String(response.stop_reason));
    const answer = response.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
      .at(-1);
    let json: unknown;
    try {
      json = JSON.parse(answer?.text ?? "");
    } catch {
      throw new EstimateError("unparseable");
    }
    const result = schema.safeParse(json);
    if (!result.success) throw new EstimateError("unparseable", result.error.message);
    // After a search, web text is in front of the model, and only the prompt keeps it out of
    // `remember`. Nothing is learned from such an answer, so a page cannot write to the notes.
    return checkSource(searches > 0 ? forgetting(result.data) : result.data, sites);
  }

  /**
   * A meal request, searching the web if that is on and there are words of the user's.
   * `previousSource` is the source the meal already has, which a correction may keep.
   */
  async function mealRequest<Schema extends z.ZodType>(
    schema: Schema,
    content: Anthropic.Beta.BetaContentBlockParam[],
    hasUserText: boolean,
    previousSource = "",
  ): Promise<z.infer<Schema>> {
    const noted = withNote(withNote(content, FOOD_NOTE, memory.food), SENT_NOTE, sentAt);
    const kept = new Set<string>();
    const previousSite = siteOf(previousSource);
    if (previousSite !== null) kept.add(previousSite);
    if (opts.webSearch && hasUserText) {
      try {
        const system = `${SYSTEM_PROMPT}\n\n${SEARCH_PROMPT}`;
        // Only a search has a use for where the user is.
        const placed = withNote(noted, PLACE_NOTE, memory.place);
        return await searchRequest(schema, placed, system, MAX_MEAL_SEARCHES, kept);
      } catch (error) {
        // Only a rejected request is retried: other failures may have used up the time.
        if (!(error instanceof EstimateError) || error.reason !== "api_400") throw error;
        console.error("Web search was rejected; using the plain request", error);
      }
    }
    // No search ran, so the only source this answer can have is the one the meal had.
    return checkSource(await request(schema, noted, SYSTEM_PROMPT), kept);
  }

  return {
    withMemory: (given, sent) => estimatorWith(opts, given, sent),

    readBody(text) {
      return request(
        BodySchema,
        [{ type: "text", text }],
        BODY_SYSTEM_PROMPT,
        BODY_TIMEOUT_MS,
        "low",
      );
    },

    async estimate({ images = [], text, recipe }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [];
      for (const image of images) {
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: IMAGE_MEDIA_TYPES.find((t) => t === image.mediaType) ?? "image/jpeg",
            data: image.base64,
          },
        });
      }
      const words = text ? `What the user wrote about this meal: ${text}` : "Estimate this meal.";
      const wrote = recipe
        ? `${words}\n\nThis meal includes a recipe of theirs. One portion of it is: ${recipe}. Use these figures for it, scaled to what they ate, as one item.`
        : words;
      content.push({ type: "text", text: images.length > 1 ? `${ALBUM_NOTE}\n\n${wrote}` : wrote });
      return dropUnsaidDay(
        dropEmptyRemember(await mealRequest(MealAnswerSchema, content, Boolean(text))),
      );
    },

    async revise(previous, correction) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `This is the current estimate for a meal:
${JSON.stringify(previous)}

The user's correction: ${correction}

Return the full updated estimate, keeping unaffected items as they were. If they only say on which day it was eaten, return it unchanged with days_ago set. If the message is not a correction you can apply to this meal, set is_meal to false.`,
        },
      ];
      const answer = await mealRequest(MealAnswerSchema, content, true, previous.source);
      return dropUnsaidDay(dropEmptyRemember(answer));
    },

    async interpret({ text, previous, minutesAgo, checked = false, day }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The user ${checked ? "looked up the numbers of this meal, without logging it," : "logged this meal"} ${minutesAgo} minutes ago:
${JSON.stringify(previous)}

${day ? `That meal was eaten on ${day}. If they now add more food from that day, set days_ago to that day.\n\n` : ""}They have now sent this message: ${text}

${checked ? DECIDE_AFTER_CHECK : DECIDE_AFTER_MEAL}`,
        },
      ];
      const answer = await mealRequest(FollowUpAnswerSchema, content, true, previous.source);
      return { ...answer, estimate: dropUnsaidDay(dropEmptyRemember(answer.estimate)) };
    },

    async recipe({ request: wanted, aim }) {
      const answer = await request(
        RecipeAnswerSchema,
        withNote(
          [{ type: "text", text: `${wanted}\n${perPortionAim(aim)}` }],
          RECIPES_NOTE,
          memory.recipes,
        ),
        RECIPE_SYSTEM_PROMPT,
        RECIPE_TIMEOUT_MS,
      );
      return dropEmptyRemember(answer);
    },

    adjustRecipe({ request: wanted, recipe, portion, aim }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The user's request: ${wanted}

${perPortionAim(aim)}

This is the current recipe. Its amounts are for the whole batch:
${JSON.stringify(recipe)}

Summed by the app, one portion currently comes to ${portion.calories} kcal and ${portion.protein_g} g protein.

Change ingredient amounts, and the number of portions only if that is needed, so that one portion comes within 10% of the aim, protein first. Amounts the user stated in the request stay exactly as they are. Keep the dish, title and steps unless an amount change requires a step to change. Return the full recipe.`,
        },
      ];
      return request(
        RecipeSchema,
        withNote(content, RECIPES_NOTE, memory.recipes),
        RECIPE_SYSTEM_PROMPT,
        ADJUST_TIMEOUT_MS,
        "low",
      );
    },

    async reviseRecipe({ request: wanted, recipe, change, aim }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The user's request: ${wanted}

${perPortionAim(aim)}

This is the current recipe. Its amounts are for the whole batch:
${JSON.stringify(recipe)}

The user asks for this change: ${change}

Apply the change in its simplest form, and return the full updated recipe as recipe. If an ingredient is removed, remove it from the ingredients and from the steps and leave every other amount as it is. Do not rebalance the recipe unless the user asks for that.

In summary, say in one or two short sentences what changed and whether the dish works without the ingredient or is better with something in its place.

When an ingredient was removed, list in alternatives up to three ingredients that could take its place, each with an amount for the whole batch, like "courgette (160 g)". Otherwise leave the list empty. Do not add any of them to the recipe.

If the change names something the user was offered earlier (the request above lists what was offered), add that ingredient with a sensible amount, with its grams, measure, calories, protein, carbs and fat.

Set full to true only when the cook needs the whole recipe again: the number of portions changed, several ingredients changed, or the method changed beyond dropping a mention of the removed ingredient. A single ingredient removed or swapped is not full.

Amounts the user fixed in the original request stay fixed unless the change says otherwise. Set recipe.user_set_portions to true if the change, or the original request, fixes the number of portions or the size of a portion. If the message is not a change that can be applied to this recipe, set recipe.is_recipe to false.`,
        },
      ];
      const answer = await request(
        RecipeChangeAnswerSchema,
        withNote(content, RECIPES_NOTE, memory.recipes),
        RECIPE_SYSTEM_PROMPT,
        RECIPE_TIMEOUT_MS,
      );
      return dropEmptyRemember(answer);
    },

    async routeAfterRecipe({ text, title, portions, ingredients, offered, minutesAgo, logged, checked }) {
      const offer =
        offered.length > 0
          ? `\nThe bot then offered these in place of an ingredient the user removed: ${offered.join(", ")}.`
          : "";
      const later = [
        ...(logged.length > 0
          ? ["Meals logged today after the recipe:", ...logged.map((meal, i) => `${i + 1}. ${meal}`)]
          : []),
        ...(checked ? [`Checked after that, but not logged: ${checked}`] : []),
      ];
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The recipe, given ${minutesAgo} minutes ago: ${title}, which makes ${portions} ${portions === 1 ? "portion" : "portions"}. Its ingredients: ${ingredients.join(", ")}.${offer}${later.map((line) => `\n${line}`).join("")}

The user's message: ${text}`,
        },
      ];
      return request(
        AfterRecipeSchema,
        content,
        AFTER_RECIPE_SYSTEM_PROMPT,
        ROUTE_TIMEOUT_MS,
        "low",
      );
    },

    async suggest({ restaurant, budget }) {
      if (!opts.webSearch) throw new EstimateError("search_off");
      const amount = budget ? `${budget.calories} kcal and ${budget.protein_g} g protein` : "none";
      return searchRequest(
        SuggestionsSchema,
        withNote(
          [{ type: "text", text: `Restaurant: ${restaurant}\nBudget for this meal: ${amount}.` }],
          PLACE_NOTE,
          memory.place,
        ),
        SUGGEST_SYSTEM_PROMPT,
        MAX_SUGGEST_SEARCHES,
        new Set(),
      );
    },
  };
}
