import { z } from "zod";
import type { AsideRow } from "./db";
import { MealEstimateSchema } from "./estimate";
import { SuggestionsSchema } from "./suggest";

const CheckPayloadSchema = z.object({
  estimate: MealEstimateSchema,
  // As the meal would have had them if it had been logged instead of checked.
  source: z.enum(["photo", "text"]),
  user_text: z.string().nullable(),
  // The day it was eaten, YYYY-MM-DD, if the owner named one.
  day: z.string().optional(),
});

const SuggestPayloadSchema = z.object({
  restaurant: z.string(),
  // Only the options that were shown, so that their numbers are the ones in the answer.
  options: z.array(
    SuggestionsSchema.shape.options.element
      .pick({
        name: true,
        calories: true,
        protein_g: true,
        carbs_g: true,
        fat_g: true,
        carbs_fat_estimated: true,
        estimated: true,
      })
      // Options stored before carbs and fat were tracked have none.
      .partial({ carbs_g: true, fat_g: true, carbs_fat_estimated: true }),
  ),
});

export type CheckPayload = z.infer<typeof CheckPayloadSchema>;
export type SuggestPayload = z.infer<typeof SuggestPayloadSchema>;

/** What a /check or /suggest showed. */
export type Aside = ({ kind: "check" } & CheckPayload) | ({ kind: "suggest" } & SuggestPayload);

/**
 * Read what was stored for a /check or /suggest.
 *
 * @param row Stored row.
 * @returns What was shown, or null if the payload cannot be read.
 */
export function readAside(row: AsideRow): Aside | null {
  let json: unknown;
  try {
    json = JSON.parse(row.payload_json);
  } catch {
    return null;
  }
  if (row.kind === "check") {
    const parsed = CheckPayloadSchema.safeParse(json);
    return parsed.success ? { kind: "check", ...parsed.data } : null;
  }
  const parsed = SuggestPayloadSchema.safeParse(json);
  return parsed.success ? { kind: "suggest", ...parsed.data } : null;
}
