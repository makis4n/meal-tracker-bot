import type { Body } from "./body";

type Activity = Exclude<Body["activity"], "unknown">;
type Goal = Exclude<Body["goal"], "unknown">;

/** Suggested daily targets, and what they were worked out from. */
export interface Suggestion {
  calories: number;
  protein_g: number;
  /** Calories that would keep the weight as it is. */
  maintenance: number;
  kg: number;
  cm: number;
  age: number;
  activity: Activity;
  goal: Goal;
}

const ACTIVITY_FACTORS: Record<Activity, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  very: 1.725,
};
// Getting lean is slower than losing weight, with more protein, so that muscle is kept.
const CALORIE_FACTORS: Record<Goal, number> = {
  lose: 0.8,
  lean: 0.85,
  recomp: 0.95,
  maintain: 1,
  gain: 1.1,
};
const PROTEIN_PER_KG: Record<Goal, number> = {
  lose: 2,
  lean: 2.2,
  recomp: 2.2,
  maintain: 1.6,
  gain: 1.8,
};

/** What is missing when the note does not say what the person wants for their weight or shape. */
export const MISSING_GOAL =
  "goal (such as lose weight, get lean, build muscle, body recomp or maintain)";

const nearest = (value: number, step: number) => Math.round(value / step) * step;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Work out suggested daily targets.
 *
 * Resting energy is Mifflin-St Jeor: 10 × kg + 6.25 × cm − 5 × age, plus 5 for male or minus
 * 161 for female. Maintenance is that times an activity factor: sedentary 1.2, light 1.375,
 * moderate 1.55, very 1.725. Calories are maintenance × 0.8 to lose weight, × 0.85 to get lean,
 * × 0.95 for recomposition, × 1 to maintain and × 1.1 to gain. Protein is grams per kg of body
 * weight: 2 to lose, 2.2 to get lean or recompose, 1.6 to maintain, 1.8 to gain. Calories and maintenance are rounded to the nearest 50, protein to the nearest 5.
 * The suggested calories are kept within 500-10000 and protein within 10-500.
 *
 * @param body The numbers from the body note.
 * @param loggedKg The most recently logged weight, which replaces the note's, or null.
 * @returns The suggestion, or the names of what is missing for one.
 */
export function suggestTargets(
  body: Body,
  loggedKg: number | null,
): { suggestion: Suggestion; missing: null } | { suggestion: null; missing: string[] } {
  const { height_cm: cm, age, sex, activity, goal } = body;
  const kg = loggedKg ?? body.weight_kg;
  const missing = [
    ...(cm > 0 ? [] : ["height"]),
    ...(kg > 0 ? [] : ["weight"]),
    ...(age > 0 ? [] : ["age"]),
    ...(sex === "unknown" ? ["sex"] : []),
    ...(activity === "unknown" ? ["activity level"] : []),
    ...(goal === "unknown" ? [MISSING_GOAL] : []),
  ];
  // The comparisons with "unknown" are repeated so that the types are narrowed below.
  if (missing.length > 0 || sex === "unknown" || activity === "unknown" || goal === "unknown") {
    return { suggestion: null, missing };
  }
  const resting = 10 * kg + 6.25 * cm - 5 * age + (sex === "male" ? 5 : -161);
  const maintenance = resting * ACTIVITY_FACTORS[activity];
  return {
    suggestion: {
      // Within what /goal accepts, so that the command shown is always valid.
      calories: clamp(nearest(maintenance * CALORIE_FACTORS[goal], 50), 500, 10_000),
      protein_g: clamp(nearest(kg * PROTEIN_PER_KG[goal], 5), 10, 500),
      maintenance: nearest(maintenance, 50),
      kg,
      cm,
      age,
      activity,
      goal,
    },
    missing: null,
  };
}
