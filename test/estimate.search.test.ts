import { describe, expect, it, vi } from "vitest";
import { createEstimator, type Estimator, type MealEstimate } from "../src/estimate";
import type { Recipe } from "../src/recipe";
import { estimateOf, withRemember } from "./helpers";
import { stubFetch } from "./network";

const meal: MealEstimate = {
  ...estimateOf("Double cheeseburger", 850, 48, 45, 52),
  source: "https://example.com/menu",
};
const otherMeal = estimateOf("Something else", 100, 1, 20, 2);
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

const USER_TEXT = "a double from Bastard Burgers";
const LAST_SENTENCE = "Your final answer is only the JSON.";
const TOOL = {
  type: "web_search_20260318",
  name: "web_search",
  max_uses: 2,
  allowed_callers: ["direct"],
  user_location: { type: "approximate", timezone: "Pacific/Auckland" },
};

interface Body {
  system: string;
  tools?: unknown[];
  messages: { role: string; content: unknown }[];
  output_config: unknown;
}

const text = (value: unknown) => ({
  type: "text",
  text: typeof value === "string" ? value : JSON.stringify(withRemember(value as object)),
});

const message = (
  content: unknown[],
  stop_reason = "end_turn",
  searches?: number,
): Response =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "test-model",
    content,
    stop_reason,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      ...(searches === undefined ? {} : { server_tool_use: { web_search_requests: searches } }),
    },
  });

const answer = (value: unknown) => message([text(value)]);

const apiError = (status: number, type: string) =>
  Response.json({ type: "error", error: { type, message: "Nope." } }, { status });

/** Answer successive Messages API requests with `responses`, then repeat the last one. */
function stubMessages(...responses: (() => Response)[]) {
  let next = 0;
  return stubFetch((url) => {
    if (!url.startsWith("https://api.anthropic.com/v1/messages")) return undefined;
    const response = responses[Math.min(next++, responses.length - 1)]!;
    return response();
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

const search = () => estimatorWith(true).estimate({ text: USER_TEXT });

/** The system prompt of a meal request made without search. */
async function plainSystemPrompt(): Promise<string> {
  const calls = stubMessages(() => answer(meal));
  await estimatorWith(false).estimate({ text: USER_TEXT });
  return bodies(calls)[0]!.system;
}

const image = { base64: "AQID", mediaType: "image/png" };

type Call = [label: string, reply: unknown, run: (estimator: Estimator) => Promise<unknown>];

const callsWithUserWords: Call[] = [
  ["a described meal", meal, (e) => e.estimate({ text: USER_TEXT })],
  ["a captioned photo", meal, (e) => e.estimate({ images: [image], text: USER_TEXT })],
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
  [
    "reviseRecipe",
    { recipe, summary: "", alternatives: [], full: true },
    (e) => e.reviseRecipe({ request: "rice", recipe, change: "no salt", aim: null }),
  ],
  [
    "routeAfterRecipe",
    { kind: "recipe_change", portions: 0, corrected: 0 },
    (e) => e.routeAfterRecipe({ text: "no egg", title: "Rice", portions: 1, ingredients: [], offered: [], minutesAgo: 5, logged: [] }),
  ],
];

describe("which requests may search the web", () => {
  it.each(callsWithUserWords)("offers the search tool for %s", async (_label, reply, run) => {
    const plain = await plainSystemPrompt();
    const calls = stubMessages(() => answer(reply));

    await run(estimatorWith(true));

    const [body] = bodies(calls);
    expect(calls).toHaveLength(1);
    expect(body!.tools).toEqual([TOOL]);
    expect(body!.system.startsWith(`${plain}\n\n`)).toBe(true);
    expect(body!.system.endsWith(LAST_SENTENCE)).toBe(true);
    expect(body!.output_config).toMatchObject({
      effort: "high",
      format: { type: "json_schema", schema: { type: "object" } },
    });
  });

  it.each([
    ["no caption", { images: [image] }],
    ["an empty caption", { images: [image], text: "" }],
  ])("sends the plain request for a photo with %s", async (_label, input) => {
    const plain = await plainSystemPrompt();
    const calls = stubMessages(() => answer(meal));

    await estimatorWith(true).estimate(input);

    expect(bodies(calls)[0]).not.toHaveProperty("tools");
    expect(bodies(calls)[0]!.system).toBe(plain);
    expect(plain).not.toContain(LAST_SENTENCE);
  });

  it.each(callsWithUserWords)(
    "offers no tool for %s when search is off",
    async (_label, reply, run) => {
      const calls = stubMessages(() => answer(reply));

      await run(estimatorWith(false));

      expect(calls).toHaveLength(1);
      expect(bodies(calls)[0]).not.toHaveProperty("tools");
    },
  );

  describe.each([true, false])("with webSearch %s", (webSearch) => {
    it.each(recipeCalls)("never offers a tool to %s", async (_label, reply, run) => {
      const calls = stubMessages(() => answer(reply));

      await run(estimatorWith(webSearch));

      expect(calls).toHaveLength(1);
      expect(bodies(calls)[0]).not.toHaveProperty("tools");
    });
  });
});

const toolUse = { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "x" } };
const toolResult = {
  type: "web_search_tool_result",
  tool_use_id: "srvtoolu_1",
  content: [
    {
      type: "web_search_result",
      url: "https://example.com/menu",
      title: "Menu",
      encrypted_content: "abc",
      page_age: null,
    },
  ],
};

describe("reading the answer after a search", () => {
  it.each([
    ["is not JSON", "I'll look that up."],
    ["is a different valid estimate", otherMeal],
  ])("takes the last text block when an earlier one %s", async (_label, earlier) => {
    stubMessages(() => message([text(earlier), toolUse, toolResult, text(meal)]));

    await expect(search()).resolves.toEqual(meal);
  });

  const { source: _source, ...withoutSource } = meal;

  it.each([
    ["the last text block is not JSON", [text(meal), text("That is my estimate.")]],
    ["the JSON lacks source", [text(withoutSource)]],
    ["there is no text block", [toolUse, toolResult]],
    ["the content is empty", []],
  ])("fails as unparseable when %s", async (_label, content) => {
    stubMessages(() => message(content));

    await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason: "unparseable" });
  });

  it.each(["refusal", "max_tokens", "schema_enforcement_failed"])(
    "fails with the stop reason %s even when there is a usable text block",
    async (stopReason) => {
      const calls = stubMessages(() => message([text(meal)], stopReason));

      await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason: stopReason });
      expect(calls).toHaveLength(1);
    },
  );
});

describe("a paused search turn", () => {
  const paused = [text("I'll look that up."), toolUse, toolResult];

  it("is sent back unchanged to be continued, with the tool still offered", async () => {
    const calls = stubMessages(
      () => message(paused, "pause_turn"),
      () => answer(meal),
    );

    await expect(search()).resolves.toEqual(meal);

    const [first, second] = bodies(calls);
    expect(calls).toHaveLength(2);
    expect(first!.messages).toHaveLength(1);
    expect(second!.messages).toEqual([first!.messages[0], { role: "assistant", content: paused }]);
    expect(second!.tools).toEqual([TOOL]);
  });

  it("can be continued three times", async () => {
    const pause = () => message(paused, "pause_turn");
    const calls = stubMessages(pause, pause, pause, () => answer(meal));

    await expect(search()).resolves.toEqual(meal);
    expect(calls).toHaveLength(4);
  });

  it("is given up after the third continuation", async () => {
    const calls = stubMessages(() => message(paused, "pause_turn"));

    await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason: "pause_turn" });
    expect(calls).toHaveLength(4);
  });

  /** A paused turn that takes `ms` on the clock the deadline is read from, then an answer. */
  function stubSlowPause(ms: number) {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    return stubMessages(
      () => {
        now += ms;
        return message(paused, "pause_turn");
      },
      () => answer(meal),
    );
  }

  it("is continued when 5 seconds of the 50 are left", async () => {
    const calls = stubSlowPause(45_000);

    await expect(search()).resolves.toEqual(meal);
    expect(calls).toHaveLength(2);
  });

  it("times out without another request when less than 5 seconds are left", async () => {
    const calls = stubSlowPause(45_001);

    await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason: "timeout" });
    expect(calls).toHaveLength(1);
  });
});

describe("a failed search request", () => {
  const rejected = () => apiError(400, "invalid_request_error");

  it("is retried as the plain request after a 400", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const plain = await plainSystemPrompt();
    const calls = stubMessages(rejected, () => answer(meal));

    // No search ran on the retry, so the source the answer claims is dropped.
    await expect(search()).resolves.toEqual({ ...meal, source: "" });

    const [first, second] = bodies(calls);
    expect(calls).toHaveLength(2);
    expect(first!.tools).toEqual([TOOL]);
    expect(second).not.toHaveProperty("tools");
    expect(second!.system).toBe(plain);
    expect(second!.messages).toEqual(first!.messages);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, "authentication_error", "auth"],
    [429, "rate_limit_error", "rate_limit"],
    [529, "overloaded_error", "api_529"],
  ])("is not retried after a %i", async (status, type, reason) => {
    const calls = stubMessages(() => apiError(status, type));

    await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason });
    expect(calls).toHaveLength(1);
  });

  it("fails as api_400 after two requests when the plain request is rejected too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls = stubMessages(rejected);

    await expect(search()).rejects.toMatchObject({ name: "EstimateError", reason: "api_400" });
    expect(calls).toHaveLength(2);
  });
});

describe("logging the searches used", () => {
  it("logs one line with the count and none of the user's words", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    stubMessages(() => message([text(meal)], "end_turn", 2));

    await search();

    expect(log.mock.calls).toEqual([["Web searches used: 2"]]);
  });

  it.each([
    ["is 0", 0],
    ["is absent", undefined],
  ])("logs nothing when the count %s", async (_label, searches) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    stubMessages(() => message([text(meal)], "end_turn", searches));

    await search();

    expect(log).not.toHaveBeenCalled();
  });

  it("adds up the counts of a paused turn and its continuation", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    stubMessages(
      () => message([toolUse, toolResult], "pause_turn", 1),
      () => message([text(meal)], "end_turn", 2),
    );

    await search();

    expect(log.mock.calls).toEqual([["Web searches used: 3"]]);
  });

  it("logs the searches already made when a continuation fails", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    stubMessages(
      () => message([toolUse, toolResult], "pause_turn", 2),
      () => apiError(529, "overloaded_error"),
    );

    await expect(search()).rejects.toMatchObject({ reason: "api_529" });

    expect(log.mock.calls).toEqual([["Web searches used: 2"]]);
  });
});

describe("the source an answer may claim", () => {
  const withSource = (source: string): MealEstimate => ({ ...meal, source });
  const found = (...urls: string[]) => ({
    type: "web_search_tool_result",
    tool_use_id: "srvtoolu_1",
    content: urls.map((url) => ({
      type: "web_search_result",
      url,
      title: "Page",
      encrypted_content: "abc",
      page_age: null,
    })),
  });
  const searchFailed = {
    type: "web_search_tool_result",
    tool_use_id: "srvtoolu_1",
    content: { type: "web_search_tool_result_error", error_code: "unavailable" },
  };

  it.each([
    ["the same page", "https://example.com/menu"],
    ["another page of that site", "https://example.com/nutrition/burgers"],
    ["that site with www", "https://www.example.com/menu"],
  ])("is kept when a search returned %s", async (_label, source) => {
    stubMessages(() =>
      message([toolUse, found("https://example.com/menu"), text(withSource(source))]),
    );

    await expect(search()).resolves.toMatchObject({ source });
  });

  it.each<[string, unknown[]]>([
    ["a site no search returned", [toolUse, found("https://other.example/menu")]],
    ["anything when nothing was searched", []],
    ["anything when the search returned an error", [toolUse, searchFailed]],
  ])("is dropped when it names %s", async (_label, before) => {
    stubMessages(() => message([...before, text(withSource("https://example.com/menu"))]));

    await expect(search()).resolves.toEqual(withSource(""));
  });

  it("counts pages found before a pause as well", async () => {
    stubMessages(
      () => message([toolUse, found("https://example.com/menu")], "pause_turn", 1),
      () => message([text(meal)]),
    );

    await expect(search()).resolves.toMatchObject({ source: meal.source });
  });

  it.each([
    ["with search on", true],
    ["with search off", false],
  ])("is kept through a correction that searches nothing, %s", async (_label, webSearch) => {
    stubMessages(() => answer(meal));

    await expect(estimatorWith(webSearch).revise(meal, "I ate half")).resolves.toMatchObject({
      source: meal.source,
    });
  });

  it("is dropped from a correction that names a new site without searching", async () => {
    stubMessages(() => answer(withSource("https://invented.example/page")));

    await expect(estimatorWith(true).revise(meal, "I ate half")).resolves.toMatchObject({
      source: "",
    });
  });

  it("is checked inside a follow-up answer too", async () => {
    stubMessages(() =>
      answer({ target: "new_meal", estimate: withSource("https://invented.example") }),
    );

    const result = await estimatorWith(true).interpret({
      text: "a burger",
      previous: otherMeal,
      minutesAgo: 5,
    });

    expect(result).toEqual({ target: "new_meal", estimate: withSource("") });
  });

  it("is dropped from a photo-only estimate, which never searches", async () => {
    stubMessages(() => answer(meal));

    await expect(
      estimatorWith(true).estimate({ images: [{ base64: "AQID", mediaType: "image/jpeg" }] }),
    ).resolves.toMatchObject({ source: "" });
  });
});

describe("what is remembered after a search", () => {
  const fact = "Always orders the large fries.";
  const answerWith = (remember: string) => ({
    type: "text",
    text: JSON.stringify({ ...meal, remember, days_ago: -1 }),
  });

  it("is nothing, since text from the web was in front of the model", async () => {
    stubMessages(() => message([toolUse, toolResult, answerWith(fact)], "end_turn", 1));

    const result = await search();

    expect(result).not.toHaveProperty("remember");
    expect(result).toMatchObject({ description: meal.description });
  });

  it("is nothing inside a follow-up answer either", async () => {
    stubMessages(() =>
      message(
        [
          toolUse,
          toolResult,
          {
            type: "text",
            text: JSON.stringify({
              target: "new_meal",
              estimate: { ...meal, remember: fact, days_ago: -1 },
            }),
          },
        ],
        "end_turn",
        1,
      ),
    );

    const result = await estimatorWith(true).interpret({
      text: "a burger",
      previous: otherMeal,
      minutesAgo: 5,
    });

    expect(result.estimate).not.toHaveProperty("remember");
  });

  it("is kept when the request could search but did not", async () => {
    stubMessages(() => message([answerWith(fact)]));

    await expect(search()).resolves.toMatchObject({ remember: fact });
  });
});
