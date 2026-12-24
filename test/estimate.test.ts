import { describe, expect, it } from "vitest";
import { createEstimator } from "../src/estimate";
import { RECIPE_SYSTEM_PROMPT, type Recipe } from "../src/recipe";
import { stubFetch } from "./network";

const recipe: Recipe = {
  is_recipe: true,
  title: "Rice",
  portions: 1,
  ingredients: [{ name: "Rice", grams: 100, calories: 360, protein_g: 7 }],
  steps: ["Boil the rice."],
  note: "",
};

/** Answer the Messages API with `recipe`. */
const stubMessages = () =>
  stubFetch((url) =>
    url.startsWith("https://api.anthropic.com/v1/messages")
      ? Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "test-model",
          content: [{ type: "text", text: JSON.stringify(recipe) }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        })
      : undefined,
  );

describe("recipe request", () => {
  it.each([
    [{ calories: 733, protein_g: 50 }, "733 kcal and 50 g protein"],
    [null, "none"],
  ])("sends the recipe prompt and the aim %j as text only", async (aim, aimText) => {
    const calls = stubMessages();
    // Created after the stub, because the client keeps the fetch it was built with.
    const estimator = createEstimator({ apiKey: "test", model: "test-model", effort: "medium" });

    const result = await estimator.recipe({ request: "rice", aim });

    expect(result).toEqual(recipe);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({
      system: RECIPE_SYSTEM_PROMPT,
      messages: [
        { role: "user", content: [{ type: "text", text: `rice\nPer-portion aim: ${aimText}.` }] },
      ],
    });
  });
});
