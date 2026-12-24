import { z } from "zod";

// No totals on purpose, as for estimates. No min, max or integer constraints either:
// structured outputs reject some JSON Schema keywords, so the code clamps instead.
export const RecipeSchema = z.object({
  is_recipe: z.boolean(),
  title: z.string(),
  portions: z.number(),
  ingredients: z.array(
    z.object({ name: z.string(), grams: z.number(), calories: z.number(), protein_g: z.number() }),
  ),
  steps: z.array(z.string()),
  note: z.string(),
});

export type Recipe = z.infer<typeof RecipeSchema>;

/** What one portion should come to. */
export interface PortionAim {
  calories: number;
  protein_g: number;
}

export const RECIPE_SYSTEM_PROMPT = `You write a practical home recipe for one person who tracks calories and protein.

The user names a dish and may state ingredients and amounts they already have. Stated amounts are fixed: exactly that amount goes into the batch. Choose the remaining ingredients and their amounts, and the number of portions, so that one portion is as close as possible to the per-portion aim when one is given, giving priority to protein and then to calories. If the user states a number of portions or a size per portion, that overrides the aim.

List every ingredient, including cooking fat and sauces, with its raw weight in grams for the whole batch and the calories and grams of protein of that whole amount. Convert spoons, cups and pieces to grams. Write the steps as short imperative sentences, eight at most. The note is one short sentence giving the reason the aim could not be met or the most important caveat, or an empty string if there is neither.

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
  portion: PortionAim;
  items: Recipe["ingredients"];
} {
  const portions = Math.min(MAX_PORTIONS, Math.max(1, Math.round(recipe.portions)));
  const sum = (key: "calories" | "protein_g") =>
    recipe.ingredients.reduce((total, item) => total + item[key], 0);
  const batch = { calories: sum("calories"), protein_g: sum("protein_g") };
  return {
    portions,
    batch,
    portion: {
      calories: Math.round(batch.calories / portions),
      protein_g: oneDecimal(batch.protein_g / portions),
    },
    items: recipe.ingredients.map((item) => ({
      name: item.name,
      grams: oneDecimal(item.grams / portions),
      calories: Math.round(item.calories / portions),
      protein_g: oneDecimal(item.protein_g / portions),
    })),
  };
}
