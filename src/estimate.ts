import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import {
  RECIPE_SYSTEM_PROMPT,
  RecipeSchema,
  RecipeChangeSchema,
  type RecipeChange,
  type PortionAim,
  type Recipe,
  AFTER_RECIPE_SYSTEM_PROMPT,
  AfterRecipeSchema,
  type AfterRecipeKind,
} from "./recipe";

// No totals on purpose: the code sums the items rather than trusting model arithmetic.
export const MealEstimateSchema = z.object({
  is_meal: z.boolean(),
  description: z.string(),
  items: z.array(
    z.object({ name: z.string(), grams: z.number(), calories: z.number(), protein_g: z.number() }),
  ),
  confidence: z.enum(["low", "medium", "high"]),
  note: z.string(),
});

export type MealEstimate = z.infer<typeof MealEstimateSchema>;

/** What a message sent shortly after a logged meal turned out to be. */
export const FollowUpSchema = z.object({
  target: z.enum(["previous_meal", "new_meal"]),
  estimate: MealEstimateSchema,
});

export type FollowUp = z.infer<typeof FollowUpSchema>;

export interface Estimator {
  estimate(input: {
    image?: { base64: string; mediaType: string };
    text?: string;
  }): Promise<MealEstimate>;
  revise(previous: MealEstimate, correction: string): Promise<MealEstimate>;
  /**
   * Decide whether a message that is not a reply corrects the meal logged just before it
   * or describes a new one, and estimate accordingly.
   */
  interpret(input: { text: string; previous: MealEstimate; minutesAgo: number }): Promise<FollowUp>;
  /**
   * Write a recipe for what the user asked for, with portions sized to `aim` if there is one.
   */
  recipe(input: { request: string; aim: PortionAim | null }): Promise<Recipe>;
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
    ingredients: string[];
    /** Swaps the bot has just offered for a removed ingredient, or none. */
    offered: string[];
  }): Promise<AfterRecipeKind>;
  /** Apply the change the user asked for to a recipe written for `request`. */
  reviseRecipe(input: {
    request: string;
    recipe: Recipe;
    change: string;
    aim: PortionAim | null;
  }): Promise<RecipeChange>;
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

const SYSTEM_PROMPT = `You estimate what one person ate, from a photo, a short description, or both, for their personal calorie and protein log.

Anything the user states, such as weights, ingredients, brand, cooking method or "half of this", is fact and overrides what the photo suggests. Weights are as eaten, so cooked weight for cooked food. Include cooking fat, dressings and sauces as their own items when they are likely present, since they are the usual source of under-counting. If the photo shows a nutrition label or packaging with figures, read the figures and scale them to the amount eaten instead of estimating.

Give one item per distinct food, each with its weight in grams, calories and grams of protein. The description is a short name for the whole meal, about six words at most. Confidence reflects mostly how sure you are about portion sizes. The note is one short sentence naming the biggest uncertainty, or an empty string if there is none.

Drinks that contain calories count. If there is no food or drink to log, set is_meal to false and leave the items empty. The user may write in English or Swedish; always answer in English.`;

// A recipe is a longer answer than an estimate, so it gets more than the client's timeout.
const RECIPE_TIMEOUT_MS = 50_000;
// An adjustment follows a first call while the webhook is still waiting, so it gets less.
// Routing is a one-word answer, and the recipe change it may lead to still has to run after it.
const ROUTE_TIMEOUT_MS = 15_000;
const ADJUST_TIMEOUT_MS = 30_000;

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
 * @returns The estimator. Its methods throw EstimateError when the API call
 *   fails or yields no usable output.
 */
export function createEstimator(opts: {
  apiKey: string;
  model: string;
  effort: string;
}): Estimator {
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: 35_000 });
  const effort = EFFORTS.find((e) => e === opts.effort) ?? "medium";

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

  return {
    estimate({ image, text }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [];
      if (image) {
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: IMAGE_MEDIA_TYPES.find((t) => t === image.mediaType) ?? "image/jpeg",
            data: image.base64,
          },
        });
      }
      content.push({
        type: "text",
        text: text ? `What the user wrote about this meal: ${text}` : "Estimate this meal.",
      });
      return request(MealEstimateSchema, content, SYSTEM_PROMPT);
    },

    revise(previous, correction) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `This is the current estimate for a meal:
${JSON.stringify(previous)}

The user's correction: ${correction}

Return the full updated estimate, keeping unaffected items as they were. If the message is not a correction you can apply to this meal, set is_meal to false.`,
        },
      ];
      return request(MealEstimateSchema, content, SYSTEM_PROMPT);
    },

    interpret({ text, previous, minutesAgo }) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The user logged this meal ${minutesAgo} minutes ago:
${JSON.stringify(previous)}

They have now sent this message, not as a reply to anything: ${text}

Decide what the message is. If it corrects, renames or adjusts the meal above, for example by saying what the food really was, changing a portion, or adding something that was part of that meal, set target to "previous_meal" and return the full updated estimate for that meal, keeping unaffected items as they were. If it describes something else they ate or drank, set target to "new_meal" and return an estimate of only the new food. If it is neither, set target to "new_meal" and is_meal to false with empty items.`,
        },
      ];
      return request(FollowUpSchema, content, SYSTEM_PROMPT);
    },

    recipe({ request: wanted, aim }) {
      return request(
        RecipeSchema,
        [{ type: "text", text: `${wanted}\n${perPortionAim(aim)}` }],
        RECIPE_SYSTEM_PROMPT,
        RECIPE_TIMEOUT_MS,
      );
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
      return request(RecipeSchema, content, RECIPE_SYSTEM_PROMPT, ADJUST_TIMEOUT_MS, "low");
    },

    reviseRecipe({ request: wanted, recipe, change, aim }) {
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

If the change names something the user was offered earlier (the request above lists what was offered), add that ingredient with a sensible amount, with its grams, measure, calories and protein.

Set full to true only when the cook needs the whole recipe again: the number of portions changed, several ingredients changed, or the method changed beyond dropping a mention of the removed ingredient. A single ingredient removed or swapped is not full.

Amounts the user fixed in the original request stay fixed unless the change says otherwise. Set recipe.user_set_portions to true if the change, or the original request, fixes the number of portions or the size of a portion. If the message is not a change that can be applied to this recipe, set recipe.is_recipe to false.`,
        },
      ];
      return request(RecipeChangeSchema, content, RECIPE_SYSTEM_PROMPT, RECIPE_TIMEOUT_MS);
    },

    async routeAfterRecipe({ text, title, ingredients, offered }) {
      const offer =
        offered.length > 0
          ? `\nThe bot then offered these in place of an ingredient the user removed: ${offered.join(", ")}.`
          : "";
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        {
          type: "text",
          text: `The recipe just given: ${title}. Its ingredients: ${ingredients.join(", ")}.${offer}

The user's message: ${text}`,
        },
      ];
      const { kind } = await request(
        AfterRecipeSchema,
        content,
        AFTER_RECIPE_SYSTEM_PROMPT,
        ROUTE_TIMEOUT_MS,
        "low",
      );
      return kind;
    },
  };
}
