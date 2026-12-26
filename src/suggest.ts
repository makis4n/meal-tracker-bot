import { z } from "zod";

// No min, max or integer constraints, as for estimates: the code limits what it shows.
export const SuggestionsSchema = z.object({
  // False when the restaurant or its menu could not be found.
  found: z.boolean(),
  // The restaurant's name as it writes it.
  restaurant: z.string(),
  options: z.array(
    z.object({
      // As on the menu, with any simple change that helps ("no fries").
      name: z.string(),
      calories: z.number(),
      protein_g: z.number(),
      // Not shown in the list, but stored when the option is logged.
      carbs_g: z.number(),
      fat_g: z.number(),
      // True when the carbs or fat are an estimate, which `estimated` does not cover.
      carbs_fat_estimated: z.boolean(),
      // True when the calories or protein are an estimate, false when published.
      estimated: z.boolean(),
      // One short phrase.
      reason: z.string(),
    }),
  ),
  // One short sentence, or "".
  note: z.string(),
});

export type Suggestions = z.infer<typeof SuggestionsSchema>;

export const SUGGEST_SYSTEM_PROMPT = `You help someone who tracks calories and protein choose what to order at a restaurant.

Search the web for the restaurant's menu and its published nutrition figures, using at most three searches, and prefer the restaurant's own site. Suggest up to four menu items or simple combinations. When a budget is given, suggest those that fit it best: close to its calories without going far over, with as much of its protein as possible. When no budget is given, suggest the items with the most protein for their calories. Name items as the menu does, including a simple change that helps, such as leaving out fries or a sauce. Use published figures where they exist and otherwise estimate them, and set estimated to true for estimates and false for published figures. Give carbs (as on a European label, so without fibre) and fat too, estimating them if they are not published: set carbs_fat_estimated to true if either is an estimate, and keep estimated for the calories and protein. The reason is one short phrase.

If you cannot find the restaurant or a menu, set found to false, leave options empty and say why in note, in one short sentence.

Always answer in English. Your final answer is only the JSON.`;
