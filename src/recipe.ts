import { z } from "zod";
import { sumIfKnown, type CarbsAndFat } from "./nutrition";

const IngredientSchema = z.object({
  name: z.string(),
  grams: z.number(),
  // How a cook would measure it when not by weight, such as "2 tbsp", or "" if grams are it.
  measure: z.string(),
  calories: z.number(),
  protein_g: z.number(),
  carbs_g: z.number(),
  fat_g: z.number(),
});

// No totals on purpose, as for estimates. No min, max or integer constraints either:
// structured outputs reject some JSON Schema keywords, so the code clamps instead.
export const RecipeSchema = z.object({
  is_recipe: z.boolean(),
  title: z.string(),
  portions: z.number(),
  ingredients: z.array(IngredientSchema),
  steps: z.array(z.string()),
  note: z.string(),
  user_set_portions: z.boolean(),
});

// Recipes stored before carbs and fat were tracked have none.
const StoredRecipeSchema = RecipeSchema.extend({
  ingredients: z.array(IngredientSchema.partial({ carbs_g: true, fat_g: true })),
});

/**
 * Read a recipe that was stored earlier. One stored before ingredients had a `measure` is
 * given empty measures, so it can still be changed.
 *
 * @param json The parsed stored value.
 * @returns The recipe, or null if the value is not a recipe.
 */
export function readStoredRecipe(json: unknown): Recipe | null {
  const withMeasures =
    typeof json === "object" && json !== null && Array.isArray((json as Recipe).ingredients)
      ? {
          ...json,
          ingredients: (json as Recipe).ingredients.map((item: unknown) =>
            typeof item === "object" && item !== null ? { measure: "", ...item } : item,
          ),
        }
      : json;
  const parsed = StoredRecipeSchema.safeParse(withMeasures);
  return parsed.success ? parsed.data : null;
}

/** A recipe, new or stored. */
export type Recipe = z.infer<typeof StoredRecipeSchema>;

/** The answer to a change of a recipe. */
export const RecipeChangeSchema = z.object({
  // Always the full updated recipe, so it can be stored and changed again.
  recipe: RecipeSchema,
  // One or two short sentences for the cook.
  summary: z.string(),
  // Up to three swaps for a removed ingredient, such as "courgette (160 g)".
  alternatives: z.array(z.string()),
  // True when the cook needs to see the whole recipe again.
  full: z.boolean(),
});

/** A change whose recipe is handled like any other, new or stored. */
export type RecipeChange = Omit<z.infer<typeof RecipeChangeSchema>, "recipe"> & { recipe: Recipe };

/** What one portion should come to. */
export interface PortionAim {
  calories: number;
  protein_g: number;
}

/** What a main meal should come to, or why there is no aim. */
export type MealAim =
  | { aim: PortionAim; reason: null }
  | { aim: null; reason: "no_targets" | "daily_covers_target" };

/**
 * Share what is left of the daily targets, after the meals had every day, between the main
 * meals.
 *
 * @param targets Daily targets, or null.
 * @param daily The meals had every day.
 * @param mainMeals Number of main meals in a day, at least 1.
 * @returns The aim for one main meal in whole numbers, or a null aim with the reason:
 *   "no_targets" if either target is missing, "daily_covers_target" if the daily meals
 *   leave no calories. The protein aim is never below zero.
 */
export function mealAim(
  targets: { calories: number | null; protein_g: number | null } | null,
  daily: { calories: number; protein_g: number }[],
  mainMeals: number,
): MealAim {
  if (targets?.calories == null || targets.protein_g == null) {
    return { aim: null, reason: "no_targets" };
  }
  const sum = (key: "calories" | "protein_g") => daily.reduce((total, meal) => total + meal[key], 0);
  // Checked after dividing and rounding, so a few leftover kcal cannot become an aim of 0.
  const calories = Math.round((targets.calories - sum("calories")) / mainMeals);
  if (calories <= 0) return { aim: null, reason: "daily_covers_target" };
  return {
    aim: {
      calories,
      protein_g: Math.round(Math.max(0, targets.protein_g - sum("protein_g")) / mainMeals),
    },
    reason: null,
  };
}

/** Calories to suggest when little or nothing is left of the day's target. */
export const LIGHT_MEAL_CALORIES = 300;

/** What a meal eaten out now should come to. */
export interface MealBudget {
  budget: PortionAim;
  /** Set when the budget is a light meal because this many calories (or fewer than 0) are left. */
  lightBecauseLeft: number | null;
}

/**
 * What a meal eaten out now should come to.
 *
 * @param input.aim The aim for one main meal, or null.
 * @param input.left What is left of today's targets, less the daily meals still to be had.
 * @param input.isLastMeal Whether no other main meal is expected today.
 * @returns The aim for one main meal, lowered to the calories left if those are fewer. For the
 *   last meal it is all that is left. With less than a light meal left it is a light meal. Null
 *   without an aim.
 */
export function mealBudget(input: {
  aim: PortionAim | null;
  left: PortionAim;
  isLastMeal: boolean;
}): MealBudget | null {
  const { aim, left, isLastMeal } = input;
  if (!aim) return null;
  const calories = Math.round(left.calories);
  const protein_g = Math.max(0, Math.round(left.protein_g));
  if (calories < LIGHT_MEAL_CALORIES) {
    const light = { calories: LIGHT_MEAL_CALORIES, protein_g: Math.min(aim.protein_g, protein_g) };
    return { budget: light, lightBecauseLeft: calories };
  }
  if (isLastMeal) return { budget: { calories, protein_g }, lightBecauseLeft: null };
  return {
    budget: { calories: Math.min(aim.calories, calories), protein_g: aim.protein_g },
    lightBecauseLeft: null,
  };
}

/** How far off its aim, as a fraction, a portion may be before it counts as missing it. */
export const AIM_TOLERANCE = 0.1;

/**
 * How far a portion is from its aim.
 *
 * @param portion What one portion comes to.
 * @param aim What it should come to, with calories above zero.
 * @returns The larger of the relative calorie and protein errors. Protein counts as no error
 *   when its aim is zero.
 */
export function aimError(portion: PortionAim, aim: PortionAim): number {
  const relative = (key: "calories" | "protein_g") => Math.abs(portion[key] - aim[key]) / aim[key];
  return Math.max(relative("calories"), aim.protein_g === 0 ? 0 : relative("protein_g"));
}

export const RECIPE_SYSTEM_PROMPT = `You write a practical home recipe for one person who tracks calories and protein.

The user names a dish and may state ingredients and amounts they already have. Stated amounts are fixed: exactly that amount goes into the batch. Choose the remaining ingredients and their amounts, and the number of portions, so that one portion is as close as possible to the per-portion aim when one is given, giving priority to protein and then to calories. If the user states a number of portions or a size per portion, that overrides the aim. Set user_set_portions to true when the user's message fixes the number of portions or the size of one portion ("4 portions", "600 kcal each"), otherwise false.

List every ingredient, including cooking fat and sauces, with its raw weight in grams for the whole batch and the calories and grams of protein, carbs and fat of that whole amount. Carbs are as on a European label, so without fibre. An ingredient in an earlier recipe that has no carbs or fat yet gets them estimated. Convert spoons, cups and pieces to grams. Grams are always given, because the nutrition is worked out from them. In addition, give the kitchen measure for any ingredient a cook would not weigh: spoons for sauces, pastes, oils, spices and other small amounts ("2 tbsp", "1 tsp"), and a count for things used whole ("4 eggs", "3 cloves", "2 spring onions"). Use tbsp and tsp, in halves or quarters where needed. Leave the measure as an empty string for ingredients that are weighed, such as meat, rice, vegetables by weight and anything the user gave in grams. Write the method as short imperative steps, five at most, one line each. Leave out cooking times. Give a temperature only when the cook has to set it on an appliance, such as preheating an oven or an air fryer. Never give internal or food-safety temperatures: say "until cooked through" instead. The note is one short sentence giving the reason the aim could not be met or the most important caveat, or an empty string if there is neither.

The remember field is for a lasting preference that the user's own words state: a food they never eat, equipment they have or lack, how long they will cook. "I don't eat mushrooms" is lasting; "no mushrooms" or "no egg" on its own is about this recipe only and leaves it empty. Leave it as an empty string also for anything already in their standing preferences, and whenever in doubt.

If the message does not ask for something that can be cooked or prepared, set is_recipe to false and leave the lists empty. Always answer in English.`;

const MAX_PORTIONS = 24;

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/**
 * Divide a recipe's batch into portions, summing the ingredients rather than trusting
 * model arithmetic.
 *
 * @param recipe The model's recipe, with amounts for the whole batch.
 * @returns The number of portions (a whole number from 1 to 24), the batch totals, one
 *   portion's totals, and the ingredients as they are in one portion.
 */
export function portionRecipe(recipe: Recipe): {
  portions: number;
  batch: PortionAim;
  portion: PortionAim & CarbsAndFat;
  // Weights and nutrition only: a spoon measure for the batch does not divide meaningfully.
  items: {
    name: string;
    grams: number;
    calories: number;
    protein_g: number;
    carbs_g?: number;
    fat_g?: number;
  }[];
} {
  const portions = Math.min(MAX_PORTIONS, Math.max(1, Math.round(recipe.portions)));
  const sum = (key: "calories" | "protein_g") =>
    recipe.ingredients.reduce((total, item) => total + item[key], 0);
  const batch = { calories: sum("calories"), protein_g: sum("protein_g") };
  const carbs = sumIfKnown(recipe.ingredients, "carbs_g");
  const fat = sumIfKnown(recipe.ingredients, "fat_g");
  return {
    portions,
    batch,
    portion: {
      calories: Math.round(batch.calories / portions),
      protein_g: oneDecimal(batch.protein_g / portions),
      carbs_g: carbs === null ? null : oneDecimal(carbs / portions),
      fat_g: fat === null ? null : oneDecimal(fat / portions),
    },
    items: recipe.ingredients.map((item) => ({
      name: item.name,
      grams: oneDecimal(item.grams / portions),
      calories: Math.round(item.calories / portions),
      protein_g: oneDecimal(item.protein_g / portions),
      ...(item.carbs_g === undefined ? {} : { carbs_g: oneDecimal(item.carbs_g / portions) }),
      ...(item.fat_g === undefined ? {} : { fat_g: oneDecimal(item.fat_g / portions) }),
    })),
  };
}

/** What a message sent right after a recipe, without replying to it, is about. */
export const AfterRecipeSchema = z.object({
  kind: z.enum(["recipe_change", "ate_recipe", "ate_with_other_food", "corrects_meal", "meal", "other"]),
  // How much of the recipe was eaten, in its portions. Only for ate_recipe.
  portions: z.number(),
  // Which of the listed meals is corrected, from 1. Only for corrects_meal.
  corrected: z.number(),
});

export type AfterRecipe = z.infer<typeof AfterRecipeSchema>;

export const AFTER_RECIPE_SYSTEM_PROMPT = `You route one message in a chat with a meal-tracking bot. The bot has given the user a recipe, and the user has now sent a message that may or may not be about it.

Answer recipe_change if the message asks to alter that recipe: removing, adding or swapping an ingredient, changing an amount, the number of portions, the cooking method or equipment. Short instructions such as "no egg", "less oil" or "make it 6 portions" are recipe changes, and so is naming one of the replacements the bot offered. Answer ate_recipe if the message says the user has eaten that recipe or part of it, such as "ate one portion", "had the chili" or "half a portion of that", and set portions to how many of its portions they ate: 1 when they do not say, 0.5 for half a portion, and all of them for the whole batch. Answer ate_with_other_food if they ate the recipe together with other food or drink. Answer corrects_meal only if meals logged today are listed and the message points back to one of them to change it, with wording such as "only", "actually", "was" or "not": "it was only half a portion", "I only ate half of the chili", "the rice was 200 g". Set corrected to the number of that meal in the list. A plain statement of eating, such as "ate one portion", is newly eaten also when the recipe was logged before: answer ate_recipe. If the message points back to change something logged but no listed meal fits, answer other. Answer meal if the message describes other food or drink the user has had and wants logged. Answer other for anything else. Set portions to 0 unless the answer is ate_recipe, and corrected to 0 unless it is corrects_meal.`;
