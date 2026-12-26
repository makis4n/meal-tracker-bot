import { describe, expect, it } from "vitest";
import { createEstimator } from "../src/estimate";
import { SUGGEST_SYSTEM_PROMPT, type Suggestions } from "../src/suggest";
import { stubFetch } from "./network";

const menu: Suggestions = {
  found: true,
  restaurant: "Bastard Burgers",
  options: [
    { name: "Single", calories: 520, protein_g: 28, carbs_g: 40, fat_g: 27, carbs_fat_estimated: false, estimated: false, reason: "Lean" },
  ],
  note: "",
};

interface Body {
  system: string;
  tools?: unknown[];
  messages: { role: string; content: unknown }[];
}

const text = (value: string) => ({ type: "text", text: value });

const message = (content: unknown[], stop_reason = "end_turn"): Response =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "test-model",
    content,
    stop_reason,
    usage: { input_tokens: 1, output_tokens: 1 },
  });

/** Answer successive Messages API requests with `responses`, then repeat the last one. */
function stubMessages(...responses: (() => Response)[]) {
  let next = 0;
  return stubFetch((url) => {
    if (!url.startsWith("https://api.anthropic.com/v1/messages")) return undefined;
    return responses[Math.min(next++, responses.length - 1)]!();
  });
}

const bodies = (calls: { body: unknown }[]) => calls.map((call) => call.body as Body);

// Call only after stubbing, because the client keeps the fetch it was built with.
const estimatorWith = (webSearch: boolean) =>
  createEstimator({
    apiKey: "test",
    model: "test-model",
    effort: "high",
    webSearch,
    timeZone: "Pacific/Auckland",
  });

const input = { restaurant: "bastard burgers", budget: { calories: 650, protein_g: 50 } };
const suggest = () => estimatorWith(true).suggest(input);
const answer = () => message([text(JSON.stringify(menu))]);

describe("a suggestion request", () => {
  it("offers one web search tool with three uses and the suggestion prompt alone", async () => {
    const calls = stubMessages(answer);

    await suggest();

    const [body] = bodies(calls);
    expect(calls).toHaveLength(1);
    expect(body!.tools).toEqual([
      {
        type: "web_search_20260318",
        name: "web_search",
        max_uses: 3,
        allowed_callers: ["direct"],
        user_location: { type: "approximate", timezone: "Pacific/Auckland" },
      },
    ]);
    expect(body!.system).toBe(SUGGEST_SYSTEM_PROMPT);
  });

  it.each([
    ["a budget", input.budget, "650 kcal and 50 g protein"],
    ["no budget", null, "none"],
  ])("sends the restaurant and %s", async (_label, budget, amount) => {
    const calls = stubMessages(answer);

    await estimatorWith(true).suggest({ restaurant: "bastard burgers", budget });

    expect(bodies(calls)[0]!.messages).toEqual([
      {
        role: "user",
        content: [text(`Restaurant: bastard burgers\nBudget for this meal: ${amount}.`)],
      },
    ]);
  });

  it("returns the value in the last text block", async () => {
    stubMessages(() => message([text("Looking it up."), text(JSON.stringify(menu))]));

    await expect(suggest()).resolves.toEqual(menu);
  });

  it("fails as search_off without a request when web search is off", async () => {
    const calls = stubMessages(answer);

    await expect(estimatorWith(false).suggest(input)).rejects.toMatchObject({
      name: "EstimateError",
      reason: "search_off",
    });
    expect(calls).toEqual([]);
  });

  it("is not retried without search after a 400", async () => {
    const calls = stubMessages(() =>
      Response.json(
        { type: "error", error: { type: "invalid_request_error", message: "Nope." } },
        { status: 400 },
      ),
    );

    await expect(suggest()).rejects.toMatchObject({ name: "EstimateError", reason: "api_400" });
    expect(calls).toHaveLength(1);
  });

  it("continues a paused turn", async () => {
    const paused = [text("Looking it up.")];
    const calls = stubMessages(() => message(paused, "pause_turn"), answer);

    await expect(suggest()).resolves.toEqual(menu);

    const [first, second] = bodies(calls);
    expect(calls).toHaveLength(2);
    expect(second!.messages).toEqual([first!.messages[0], { role: "assistant", content: paused }]);
    expect(second!.tools).toEqual(first!.tools);
  });
});
