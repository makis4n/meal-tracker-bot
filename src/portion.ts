import type { SavedValues } from "./db";
import type { MealEstimate } from "./estimate";

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/**
 * Multiply a meal, for having two of a saved meal or half a portion of a recipe.
 *
 * @param meal The values of one.
 * @param count How many, above 0.
 * @returns The meal with its figures and items multiplied and the count in its description.
 *   One of a meal is the meal itself. Unknown carbs and fat stay unknown.
 * @throws SyntaxError if `items_json` is not valid JSON.
 */
export function multiplyMeal(meal: SavedValues, count: number): SavedValues {
  if (count === 1) return meal;
  const grams = (value: number | null) => (value === null ? null : oneDecimal(value * count));
  const items = (JSON.parse(meal.items_json) as MealEstimate["items"]).map((item) => ({
    ...item,
    grams: oneDecimal(item.grams * count),
    calories: Math.round(item.calories * count),
    protein_g: oneDecimal(item.protein_g * count),
    ...(item.carbs_g === undefined ? {} : { carbs_g: oneDecimal(item.carbs_g * count) }),
    ...(item.fat_g === undefined ? {} : { fat_g: oneDecimal(item.fat_g * count) }),
  }));
  return {
    description: `${count} × ${meal.description}`,
    calories: Math.round(meal.calories * count),
    protein_g: oneDecimal(meal.protein_g * count),
    carbs_g: grams(meal.carbs_g),
    fat_g: grams(meal.fat_g),
    confidence: meal.confidence,
    note: meal.note,
    items_json: JSON.stringify(items),
  };
}
