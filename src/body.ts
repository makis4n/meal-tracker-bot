import { z } from "zod";

// No min, max or optional fields, as for estimates: 0 and "unknown" stand for "not stated".
export const BodySchema = z.object({
  height_cm: z.number(),
  weight_kg: z.number(),
  age: z.number(),
  sex: z.enum(["male", "female", "unknown"]),
  activity: z.enum(["sedentary", "light", "moderate", "very", "unknown"]),
  goal: z.enum(["lose", "lean", "recomp", "maintain", "gain", "unknown"]),
});

export type Body = z.infer<typeof BodySchema>;

/**
 * Read the numbers stored for a body note.
 *
 * @param json The stored JSON, or null.
 * @returns The numbers, or null if there are none or they cannot be read.
 */
export function readStoredBody(json: string | null): Body | null {
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = BodySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const BODY_SYSTEM_PROMPT = `You read a short note a person wrote about their body and habits, and fill in the fields from it.

Give height in centimetres and weight in kilograms, converting from other units such as feet and inches, pounds or stone. Age is in years. Use 0 for a number, or unknown for a choice, for anything the note does not state. Never guess. If the note gives a detail more than once, the later one counts.

Activity is sedentary for mostly sitting, light for light exercise one to three days a week, moderate for exercise three to five days a week, and very for exercise six or more days a week or a physical job. The goal is what the note says they want for their weight or shape: lose for losing weight or fat, lean for getting lean, cutting or losing fat while keeping muscle, gain for bulking, building muscle or gaining weight, recomp for losing fat and building muscle at the same time, and maintain for staying as they are.

The note may be written in English or Swedish.`;
