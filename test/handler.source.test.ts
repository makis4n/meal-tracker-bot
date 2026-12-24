import { describe, expect, it } from "vitest";
import type { MealEstimate } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import { at, createBot, estimateOf, meals } from "./helpers";

const URL = "https://example.com/menu";
const LATER = at("2026-12-21T14:00:00Z");

const burger = (source: string): MealEstimate => ({
  ...estimateOf("Cheeseburger", 850, 48),
  note: "Fries not included.",
  source,
});

/** A bot with one logged meal: owner message 1, bot reply 1000. */
async function withMeal(source: string) {
  const bot = createBot();
  bot.estimator.willReturn(burger(source));
  await bot.send({ text: "a burger" });
  return bot;
}

const sourceUrls = async () => (await meals()).map((m) => m.source_url);

describe("the source of a logged meal", () => {
  it("is stored and shown directly after the confidence line", async () => {
    const { telegram } = await withMeal(URL);

    expect(await sourceUrls()).toEqual([URL]);
    expect(telegram.lastText).toContain(
      `\nConfidence: medium. Fries not included.\nSource: ${URL}\n\n`,
    );
  });

  it.each(["", "not a url"])("is neither stored nor shown when it is %j", async (source) => {
    const { telegram } = await withMeal(source);

    expect(await sourceUrls()).toEqual([null]);
    expect(telegram.lastText).not.toContain("Source:");
  });
});

describe("correcting a meal that has a source", () => {
  it.each([
    ["keeps", URL, URL],
    ["replaces", "https://example.com/other", "https://example.com/other"],
    ["clears", "", null],
    ["clears, when invalid,", "not a url", null],
  ])("by reply passes the stored source on and %s it", async (_label, revised, stored) => {
    const { send, replyTo, estimator, telegram } = await withMeal(URL);
    estimator.willReturn(burger(revised));

    await send({ text: "half of it", reply_to_message: replyTo(1000) });

    expect(estimator.revisions[0]?.previous.source).toBe(URL);
    expect(await sourceUrls()).toEqual([stored]);
    if (stored) expect(telegram.lastText).toContain(`\nSource: ${stored}\n`);
    else expect(telegram.lastText).not.toContain("Source:");
  });

  it("by a follow-up message passes the stored source on", async () => {
    const { send, estimator } = await withMeal(URL);
    estimator.willInterpret({ target: "previous_meal", estimate: burger(URL) });

    await send({ text: "half of it" });

    expect(estimator.interpretations[0]?.previous.source).toBe(URL);
    expect(await sourceUrls()).toEqual([URL]);
  });
});

describe("meals logged from stored values", () => {
  it.each(["usual", "1"])("have no source when a sourced meal is logged as %j", async (typed) => {
    const { send, telegram } = await withMeal(URL);
    await send({ text: "/save usual" });

    await send({ text: typed, date: LATER });

    expect(await sourceUrls()).toEqual([URL, null]);
    expect(telegram.lastText).toContain("Cheeseburger: 850 kcal");
    expect(telegram.lastText).not.toContain("Source:");
  });

  it("have no source when a saved recipe portion is logged", async () => {
    const recipe: Recipe = {
      is_recipe: true,
      title: "Rice",
      portions: 1,
      ingredients: [{ name: "Rice", grams: 100, measure: "", calories: 360, protein_g: 7 }],
      steps: ["Boil the rice."],
      note: "",
      user_set_portions: false,
    };
    const { send, estimator, telegram } = createBot();
    estimator.willCook(recipe);
    await send({ text: "/recipe rice" });
    await send({ text: "/save rice" });

    await send({ text: "rice", date: LATER });

    expect(await sourceUrls()).toEqual([null]);
    expect(telegram.lastText).not.toContain("Source:");
  });
});
