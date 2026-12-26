/** Figures that are missing from anything stored before they were tracked. */
export type LaterMacro = "carbs_g" | "fat_g";

/** Carbohydrates and fat in grams, null where unknown. */
export type CarbsAndFat = Record<LaterMacro, number | null>;

/**
 * Sum carbohydrates or fat over items.
 *
 * @param items Items or ingredients, which may lack the figure.
 * @param key Which figure.
 * @returns The sum, or null if any item lacks the figure, since a partial sum would be too low.
 */
export function sumIfKnown(
  items: { [key in LaterMacro]?: number | null }[],
  key: LaterMacro,
): number | null {
  let total = 0;
  for (const item of items) {
    const value = item[key];
    if (value == null) return null;
    total += value;
  }
  return total;
}
