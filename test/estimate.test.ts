import { describe, expect, it } from "vitest";
import { createEstimator } from "../src/estimate";
import { AFTER_RECIPE_SYSTEM_PROMPT, RECIPE_SYSTEM_PROMPT, type Recipe } from "../src/recipe";
import { withRemember } from "./helpers";
import { stubFetch } from "./network";

const recipe: Recipe = {
  is_recipe: true,
  title: "Rice",
  portions: 1,
  ingredients: [{ name: "Rice", grams: 100, measure: "", calories: 360, protein_g: 7, carbs_g: 79, fat_g: 1 }],
  steps: ["Boil the rice."],
  note: "",
  user_set_portions: false,
};

/** Answer the Messages API with `answer`. */
const stubMessages = (answer: object = recipe) =>
  stubFetch((url) =>
    url.startsWith("https://api.anthropic.com/v1/messages")
      ? Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "test-model",
          content: [{ type: "text", text: JSON.stringify(withRemember(answer)) }],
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
    const estimator = createEstimator({ apiKey: "test", model: "test-model", effort: "medium", webSearch: false, timeZone: "Europe/Stockholm" });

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

describe("recipe adjustment and change requests", () => {
  const estimator = () =>
    createEstimator({ apiKey: "test", model: "test-model", effort: "high", webSearch: false, timeZone: "Europe/Stockholm" });
  const aim = { calories: 733, protein_g: 50 };

  /** The text of a request body that has exactly one user message with one text block. */
  function onlyText(body: unknown): string {
    const { messages } = body as {
      messages: { role: string; content: { type: string; text: string }[] }[];
    };
    expect(messages).toMatchObject([{ role: "user", content: [{ type: "text" }] }]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content).toHaveLength(1);
    return messages[0]!.content[0]!.text;
  }

  it("asks for an adjustment at low effort with the request, aim, recipe and portion", async () => {
    const calls = stubMessages();

    const result = await estimator().adjustRecipe({
      request: "rice",
      recipe,
      portion: { calories: 360, protein_g: 7 },
      aim,
    });

    expect(result).toEqual(recipe);
    expect(calls[0]?.body).toMatchObject({
      system: RECIPE_SYSTEM_PROMPT,
      output_config: { effort: "low" },
    });
    const text = onlyText(calls[0]?.body);
    expect(text).toContain("The user's request: rice\n");
    expect(text).toContain("Per-portion aim: 733 kcal and 50 g protein.");
    expect(text).toContain(JSON.stringify(recipe));
    expect(text).toContain(
      "Summed by the app, one portion currently comes to 360 kcal and 7 g protein.",
    );
  });

  it.each([
    [aim, "733 kcal and 50 g protein"],
    [null, "none"],
  ])("asks for a change at the configured effort with the aim %j", async (given, aimText) => {
    const calls = stubMessages({ recipe, summary: "", alternatives: [], full: true });

    await estimator().reviseRecipe({ request: "rice", recipe, change: "no salt", aim: given });

    expect(calls[0]?.body).toMatchObject({
      system: RECIPE_SYSTEM_PROMPT,
      output_config: { effort: "high" },
    });
    const text = onlyText(calls[0]?.body);
    expect(text).toContain("The user's request: rice\n");
    expect(text).toContain(`Per-portion aim: ${aimText}.`);
    expect(text).toContain(JSON.stringify(recipe));
    expect(text).toContain("The user asks for this change: no salt\n");
  });

  it("asks for a summary, alternatives and full, and returns them with the recipe", async () => {
    const change = {
      recipe,
      summary: "Left out the salt.",
      alternatives: ["soy sauce (15 g)"],
      full: false,
    };
    const calls = stubMessages(change);

    const result = await estimator().reviseRecipe({ request: "rice", recipe, change: "no salt", aim });

    expect(result).toEqual(change);
    const text = onlyText(calls[0]?.body);
    expect(text).toContain("In summary, say");
    expect(text).toContain("list in alternatives up to three");
    expect(text).toContain("Set full to true only when");
  });
});

describe("routing a message sent after a recipe", () => {
  it("asks at low effort what the message is about and returns the answer", async () => {
    const calls = stubFetch((url) =>
      url.startsWith("https://api.anthropic.com/v1/messages")
        ? Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "test-model",
            content: [{ type: "text", text: JSON.stringify({ kind: "recipe_change", portions: 0, corrected: 0 }) }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : undefined,
    );
    const estimator = createEstimator({ apiKey: "test", model: "test-model", effort: "high", webSearch: false, timeZone: "Europe/Stockholm" });

    const answer = await estimator.routeAfterRecipe({
      text: "no egg",
      title: "Kimchi fried rice",
      portions: 4,
      ingredients: ["Rice", "Eggs"],
      offered: [],
      minutesAgo: 5,
      logged: [],
    });

    expect(answer).toEqual({ kind: "recipe_change", portions: 0, corrected: 0 });
    expect(calls[0]?.body).toMatchObject({
      system: AFTER_RECIPE_SYSTEM_PROMPT,
      output_config: { effort: "low" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "The recipe, given 5 minutes ago: Kimchi fried rice, which makes 4 portions. Its ingredients: Rice, Eggs.\n\nThe user's message: no egg",
            },
          ],
        },
      ],
    });
  });
});

describe("routing a message sent after a short answer", () => {
  it("tells the model what was offered, so a bare name can be read as a change", async () => {
    const calls = stubFetch((url) =>
      url.startsWith("https://api.anthropic.com/v1/messages")
        ? Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "test-model",
            content: [{ type: "text", text: JSON.stringify({ kind: "recipe_change", portions: 0, corrected: 0 }) }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : undefined,
    );
    const estimator = createEstimator({ apiKey: "test", model: "test-model", effort: "high", webSearch: false, timeZone: "Europe/Stockholm" });

    await estimator.routeAfterRecipe({
      text: "courgette",
      title: "Curry",
      portions: 1,
      ingredients: ["Chicken"],
      offered: ["courgette (160 g)", "baby corn (150 g)"],
      minutesAgo: 5,
      logged: [],
    });

    const { messages } = calls[0]?.body as { messages: { content: { text: string }[] }[] };
    expect(messages[0]!.content[0]!.text).toBe(
      "The recipe, given 5 minutes ago: Curry, which makes 1 portion. Its ingredients: Chicken.\nThe bot then offered these in place of an ingredient the user removed: courgette (160 g), baby corn (150 g).\n\nThe user's message: courgette",
    );
  });
});

describe("what the model is told about a recipe that was eaten", () => {
  const answerWith = (value: object) => stubMessages(value);
  const textOf = (body: unknown) =>
    (body as { messages: { content: { type: string; text?: string }[] }[] }).messages[0]!.content.at(-1)!.text;
  const make = () =>
    createEstimator({ apiKey: "test", model: "test-model", effort: "high", webSearch: false, timeZone: "Europe/Stockholm" });
  const meal = {
    is_meal: true,
    description: "Chili",
    items: [{ name: "Chili", grams: 300, calories: 725, protein_g: 55, carbs_g: 62, fat_g: 16 }],
    confidence: "high",
    note: "",
    source: "",
  };

  it("includes its numbers in a meal with it", async () => {
    const calls = answerWith(meal);

    await make().estimate({ text: "chili and milk", recipe: "Turkey chili, 725 kcal, 55 g protein" });

    expect(textOf(calls[0]?.body)).toBe(
      "What the user wrote about this meal: chili and milk\n\nThis meal includes a recipe of theirs. One portion of it is: Turkey chili, 725 kcal, 55 g protein. Use these figures for it, scaled to what they ate, as one item.",
    );
  });

  it("includes what was logged after the recipe when asking what a message is about", async () => {
    const calls = answerWith({ kind: "meal", portions: 0, corrected: 0 });

    await make().routeAfterRecipe({
      text: "had the chili",
      title: "Turkey chili",
      portions: 4,
      ingredients: ["Turkey"],
      offered: [],
      minutesAgo: 90,
      logged: ["Rice, 200 kcal, 5 minutes ago", "Turkey chili, 725 kcal, 30 minutes ago"],
      checked: "Burger",
    });

    expect(textOf(calls[0]?.body)).toContain("\nMeals logged today after the recipe:\n1. Rice, 200 kcal, 5 minutes ago\n2. Turkey chili, 725 kcal, 30 minutes ago\nChecked after that, but not logged: Burger\n");
  });

  it("says that several photos are of one meal", async () => {
    const calls = answerWith(meal);
    const image = { base64: "AQID", mediaType: "image/png" };

    await make().estimate({ images: [image, image] });

    const { content } = (calls[0]?.body as { messages: { content: { type: string }[] }[] }).messages[0]!;
    expect(content.map((block) => block.type)).toEqual(["image", "image", "text"]);
    expect(textOf(calls[0]?.body)).toContain("Count each food once.");
  });
});
