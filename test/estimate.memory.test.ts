import { describe, expect, it, vi } from "vitest";
import { BODY_SYSTEM_PROMPT, type Body } from "../src/body";
import { createEstimator, type Estimator, type Memory } from "../src/estimate";
import { handleUpdate } from "../src/handler";
import type { Recipe } from "../src/recipe";
import type { Suggestions } from "../src/suggest";
import { createBot, estimateOf, OWNER, withRemember } from "./helpers";
import { stubFetch } from "./network";

const FOOD_LABEL =
  "What the user has told you about how they eat and cook (use it unless this message says otherwise)";
const PLACE_LABEL = "Where the user is and where they eat out";
const RECIPES_LABEL =
  "The user's standing preferences for recipes (this request overrides them where they differ)";
const LABELS = [FOOD_LABEL, PLACE_LABEL, RECIPES_LABEL];

const NOTES: Memory = { food: "plates are 27 cm", place: "Malmö, Sweden", recipes: "no pork" };
const EMPTY: Memory = { food: "", place: "", recipes: "" };
const FOOD = `${FOOD_LABEL}: ${NOTES.food}`;
const PLACE = `${PLACE_LABEL}: ${NOTES.place}`;
const RECIPES = `${RECIPES_LABEL}: ${NOTES.recipes}`;

const meal = estimateOf("Burger", 850, 48, 45, 52);
const followUp = { target: "previous_meal" as const, estimate: meal };
const recipe: Recipe = {
  is_recipe: true,
  title: "Rice",
  portions: 1,
  ingredients: [{ name: "Rice", grams: 100, measure: "", calories: 360, protein_g: 7, carbs_g: 79, fat_g: 1 }],
  steps: ["Boil the rice."],
  note: "",
  user_set_portions: false,
};
const change = { recipe, summary: "", alternatives: [], full: true };
const menu: Suggestions = {
  found: true,
  restaurant: "Diner",
  options: [{ name: "Salad", calories: 450, protein_g: 38, carbs_g: 20, fat_g: 24, carbs_fat_estimated: false, estimated: false, reason: "" }],
  note: "",
};
const readBodyAnswer: Body = {
  height_cm: 178,
  weight_kg: 74,
  age: 31,
  sex: "male",
  activity: "moderate",
  goal: "lose",
};
const image = { base64: "AQID", mediaType: "image/png" };

interface RequestBody {
  system: string;
  tools?: unknown[];
  output_config: { effort: string };
  messages: { role: string; content: { type: string; text?: string }[] }[];
}

const answer = (value: object) =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "test-model",
    content: [{ type: "text", text: JSON.stringify(withRemember(value)) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  });

const badRequest = () =>
  Response.json(
    { type: "error", error: { type: "invalid_request_error", message: "Nope." } },
    { status: 400 },
  );

/** Answer successive Messages API requests with `responses`, then repeat the last one. */
function stubMessages(...responses: (() => Response)[]) {
  let next = 0;
  return stubFetch((url) => {
    if (!url.startsWith("https://api.anthropic.com/v1/messages")) return undefined;
    return responses[Math.min(next++, responses.length - 1)]!();
  });
}

// Call only after stubbing, because the client keeps the fetch it was built with.
const estimatorWith = (webSearch: boolean) =>
  createEstimator({
    apiKey: "test",
    model: "test-model",
    effort: "high",
    webSearch,
    timeZone: "Europe/Stockholm",
  });

/** The text of the user message of a request. */
function userText(body: unknown): string {
  const [message] = (body as RequestBody).messages;
  return message!.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

type Call = [label: string, reply: object, run: (estimator: Estimator) => Promise<unknown>];

const mealCalls: Call[] = [
  ["a described meal", meal, (e) => e.estimate({ text: "a burger" })],
  ["a captioned photo", meal, (e) => e.estimate({ images: [image], text: "a burger" })],
  ["a correction", meal, (e) => e.revise(meal, "it was a single")],
  [
    "a follow-up message",
    followUp,
    (e) => e.interpret({ text: "it was a single", previous: meal, minutesAgo: 2 }),
  ],
];

const recipeCalls: Call[] = [
  ["recipe", recipe, (e) => e.recipe({ request: "rice", aim: null })],
  [
    "adjustRecipe",
    recipe,
    (e) =>
      e.adjustRecipe({
        request: "rice",
        recipe,
        portion: { calories: 360, protein_g: 7 },
        aim: { calories: 700, protein_g: 40 },
      }),
  ],
  ["reviseRecipe", change, (e) => e.reviseRecipe({ request: "rice", recipe, change: "no salt", aim: null })],
];

const suggestCall: Call = ["suggest", menu, (e) => e.suggest({ restaurant: "diner", budget: null })];

/** Run a call with notes and return the text it sent. */
async function sentText([, reply, run]: Call, webSearch: boolean, notes = NOTES) {
  const calls = stubMessages(() => answer(reply));
  await run(estimatorWith(webSearch).withMemory(notes));
  expect(calls).toHaveLength(1);
  return userText(calls[0]!.body);
}

describe("requests with no notes", () => {
  it.each([...mealCalls, ...recipeCalls, suggestCall])(
    "attach no note to %s",
    async (...call) => {
      const text = await sentText(call, true, EMPTY);

      for (const label of LABELS) expect(text).not.toContain(label);
    },
  );
});

describe("meal requests with notes", () => {
  it.each(mealCalls)("end %s with the food note when search is off", async (...call) => {
    const text = await sentText(call, false);

    expect(text.endsWith(`\n\n${FOOD}`)).toBe(true);
    expect(text).not.toContain(PLACE_LABEL);
    expect(text).not.toContain(RECIPES_LABEL);
  });

  it.each(mealCalls)("add the place after the food note to %s that may search", async (...call) => {
    const text = await sentText(call, true);

    expect(text.endsWith(`\n\n${FOOD}\n\n${PLACE}`)).toBe(true);
    expect(text).not.toContain(RECIPES_LABEL);
  });

  it("add the notes as paragraphs after what the user wrote, keeping the image", async () => {
    const calls = stubMessages(() => answer(meal));

    await estimatorWith(true).withMemory(NOTES).estimate({ images: [image], text: "a burger" });

    expect((calls[0]!.body as RequestBody).messages[0]!.content).toMatchObject([
      { type: "image" },
      { type: "text", text: `What the user wrote about this meal: a burger\n\n${FOOD}\n\n${PLACE}` },
    ]);
  });

  it("send the food note but not the place for a photo without a caption", async () => {
    const calls = stubMessages(() => answer(meal));

    await estimatorWith(true).withMemory(NOTES).estimate({ images: [image] });

    expect(userText(calls[0]!.body)).toBe(`Estimate this meal.\n\n${FOOD}`);
  });

  it("drop the place, but not the food note, when a rejected search is retried", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls = stubMessages(badRequest, () => answer(meal));

    await estimatorWith(true).withMemory(NOTES).estimate({ text: "a burger" });

    expect(calls).toHaveLength(2);
    expect(userText(calls[0]!.body)).toContain(PLACE);
    expect(userText(calls[1]!.body)).toBe(`What the user wrote about this meal: a burger\n\n${FOOD}`);
  });
});

describe("other requests with notes", () => {
  it("attach the place alone to a suggestion", async () => {
    const text = await sentText(suggestCall, true);

    expect(text).toBe(`Restaurant: diner\nBudget for this meal: none.\n\n${PLACE}`);
  });

  it.each(recipeCalls)("attach the recipe preferences alone to %s", async (...call) => {
    const text = await sentText(call, true);

    expect(text.endsWith(`\n\n${RECIPES}`)).toBe(true);
    expect(text).not.toContain(FOOD_LABEL);
    expect(text).not.toContain(PLACE_LABEL);
  });

  it("attach no note to routing after a recipe", async () => {
    const text = await sentText(
      [
        "route",
        { kind: "meal", portions: 0, corrected: 0 },
        (e) => e.routeAfterRecipe({ text: "no egg", title: "Rice", portions: 1, ingredients: [], offered: [], minutesAgo: 5, logged: [] }),
      ],
      true,
    );

    for (const label of LABELS) expect(text).not.toContain(label);
  });

  it("leave the estimator they were made from without notes", async () => {
    const calls = stubMessages(() => answer(meal));
    const plain = estimatorWith(false);
    plain.withMemory(NOTES);

    await plain.estimate({ text: "a burger" });

    expect(userText(calls[0]!.body)).toBe("What the user wrote about this meal: a burger");
  });
});

describe("reading a body note", () => {
  it("sends the note alone at low effort with the body prompt and no tools", async () => {
    const calls = stubFetch((url) =>
      url.startsWith("https://api.anthropic.com/v1/messages")
        ? Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "test-model",
            content: [{ type: "text", text: JSON.stringify(readBodyAnswer) }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : undefined,
    );

    const result = await estimatorWith(true).withMemory(NOTES).readBody("178 cm, 74 kg");

    expect(result).toEqual(readBodyAnswer);
    expect(calls).toHaveLength(1);
    const body = calls[0]!.body as RequestBody;
    expect(body.system).toBe(BODY_SYSTEM_PROMPT);
    expect(body.output_config.effort).toBe("low");
    expect(body.tools).toBeUndefined();
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "178 cm, 74 kg" }] },
    ]);
  });
});

describe("the body note and weights", () => {
  it("are sent only to read the note, never with a meal, recipe or suggestion", async () => {
    const calls = stubMessages(
      () => answer(readBodyAnswer),
      () => answer(meal),
      () => answer(recipe),
      () => answer(menu),
    );
    const { telegram, deps } = createBot();
    const real = { ...deps, estimator: estimatorWith(true) };
    let id = 0;
    const send = (text: string) =>
      handleUpdate(
        {
          update_id: ++id,
          message: {
            message_id: id,
            from: { id: OWNER },
            chat: { id: OWNER, type: "private" },
            date: 1_797_850_800,
            text,
          },
        },
        real,
      );
    await send("/memory body zebra-tall 178 cm");
    await send("/weight 83.7");
    await send("/memory food plates are 27 cm");

    await send("a burger");
    await send("/recipe rice");
    await send("/suggest diner");

    expect(calls).toHaveLength(4);
    expect(JSON.stringify(calls[0]!.body)).toContain("zebra-tall");
    for (const { body } of calls.slice(1)) {
      expect(JSON.stringify(body)).not.toContain("zebra-tall");
      expect(JSON.stringify(body)).not.toContain("83.7");
    }
    expect(telegram.sent).toHaveLength(6);
  });
});

describe("the notes the handler attaches", () => {
  it("are those stored for the chat, with empty strings for unset ones", async () => {
    const { send, estimator } = createBot();
    await send({ text: "/memory food big plates" });
    await send({ text: "/memory recipes no pork" });
    estimator.willReturn(meal);

    await send({ text: "a burger" });

    expect(estimator.memories.at(-1)).toEqual({
      food: "big plates",
      place: "",
      recipes: "no pork",
    });
  });

  it("never come from another chat", async () => {
    const { send, estimator, deps } = createBot();
    await deps.db
      .prepare("INSERT INTO memory (chat_id, food, place, recipes) VALUES (1, 'a', 'b', 'c')")
      .run();
    estimator.willReturn(meal);

    await send({ text: "a burger" });

    expect(estimator.memories).toEqual([EMPTY]);
  });
});
