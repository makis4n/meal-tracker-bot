import { describe, expect, it } from "vitest";
import {
  isLogRequest,
  normaliseMealName,
  parseCommand,
  isOnlyGoal,
  parseGoalNumbers,
  parseMealNumber,
  parseOptionChoice,
} from "../src/commands";
import {
  formatCheckReply,
  formatEstimateReply,
  formatRecipeChangeReply,
  formatSuggestions,
  formatTotalsLine,
  formatWeightTrend,
  formatWeek,
  helpText,
} from "../src/format";
import {
  aimError,
  mealAim,
  mealBudget,
  portionRecipe,
  type Recipe,
  readStoredRecipe,
} from "../src/recipe";
import { addDays, formatClock, localDate, localHour, localMinutes, parseClock, describeInstant, mealDate } from "../src/time";
import { weightTrend } from "../src/weight";
import { nameDay, parseDay, splitDay } from "../src/day";
import { sourceUrl } from "../src/estimate";
import type { Suggestions } from "../src/suggest";
import { at } from "./helpers";

const ZONE = "Europe/Stockholm";

describe("localDate", () => {
  it.each([
    ["winter, just before midnight", "2026-12-21T22:59:59Z", "2026-12-21"],
    ["winter, at midnight", "2026-12-21T23:00:00Z", "2026-12-22"],
    ["summer, just before midnight", "2027-06-21T21:59:59Z", "2027-06-21"],
    ["summer, at midnight", "2027-06-21T22:00:00Z", "2027-06-22"],
    ["new year", "2026-12-31T23:00:00Z", "2027-01-01"],
  ])("gives the Stockholm date in %s", (_label, iso, date) => {
    expect(localDate(at(iso), ZONE)).toBe(date);
  });
});

describe("localHour", () => {
  it.each([
    ["midnight", "2026-12-21T23:00:00Z", 0],
    ["before the clocks go forward", "2027-03-28T00:59:59Z", 1],
    ["after the clocks go forward", "2027-03-28T01:00:00Z", 3],
    ["the first 02:00 when clocks go back", "2026-10-25T00:00:00Z", 2],
    ["the repeated 02:00 when clocks go back", "2026-10-25T01:00:00Z", 2],
  ])("gives the Stockholm hour at %s", (_label, iso, hour) => {
    expect(localHour(new Date(iso), ZONE)).toBe(hour);
  });
});

describe("addDays", () => {
  it.each([
    ["2026-12-31", 1, "2027-01-01"],
    ["2027-01-01", -1, "2026-12-31"],
    ["2027-03-01", -1, "2027-02-28"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2027-01-03", -6, "2026-12-28"],
    ["2027-03-27", 1, "2027-03-28"],
  ])("shifts %s by %i to %s", (date, n, expected) => {
    expect(addDays(date, n)).toBe(expected);
  });
});

describe("parseCommand", () => {
  it("strips the bot suffix, lowercases the name and splits arguments on any whitespace", () => {
    expect(parseCommand("  /Goal@MyBot   2200\n150 ")).toEqual({
      name: "goal",
      args: ["2200", "150"],
    });
  });

  it.each(["", "hello /today", "/", "/@MyBot"])("returns null for %j", (text) => {
    expect(parseCommand(text)).toBeNull();
  });
});

describe("normaliseMealName", () => {
  it.each([
    ["oats", "oats"],
    ["  Chicken \t  RICE\n", "chicken rice"],
    ["ÄGG och Ål", "ägg och ål"],
    ["a/b", "a/b"],
    ["oats 2", "oats 2"],
    ["2 eggs", "2 eggs"],
    ["a".repeat(40), "a".repeat(40)],
    [`  ${"a".repeat(40)}  `, "a".repeat(40)],
  ])("normalises %j to %j", (text, name) => {
    expect(normaliseMealName(text)).toBe(name);
  });

  it.each(["", "   ", "a".repeat(41), "/oats", "  /oats", "2", " 007 "])("rejects %j", (text) => {
    expect(normaliseMealName(text)).toBeNull();
  });
});

describe("parseMealNumber", () => {
  it.each([
    ["1", 1],
    [" 12 ", 12],
    ["007", 7],
    ["9999", 9999],
  ])("parses %j as %i", (text, number) => {
    expect(parseMealNumber(text)).toBe(number);
  });

  it.each(["0", "000", "10000", "-1", "1.5", "2a", "two", ""])("rejects %j", (text) => {
    expect(parseMealNumber(text)).toBeNull();
  });
});

describe("isLogRequest", () => {
  it.each(["log", "log it", " Log it. ", "log this", "log that", "add it", "ate it", "I ate it!", '"log it"'])(
    "accepts %j",
    (text) => {
      expect(isLogRequest(text)).toBe(true);
    },
  );

  it.each(["", "log it please", "yes", "logs", "log 2", "2"])("rejects %j", (text) => {
    expect(isLogRequest(text)).toBe(false);
  });
});

describe("parseOptionChoice", () => {
  it.each([
    ["log 2", 2],
    ["Log option 2", 2],
    ["option 2.", 2],
    ['"log 9"', 9],
  ])("reads %j as %i with or without bare numbers", (text, number) => {
    expect(parseOptionChoice(text)).toBe(number);
    expect(parseOptionChoice(text, false)).toBe(number);
  });

  it.each([
    ["1", 1],
    ["2", 2],
    ["2.", 2],
  ])("reads a bare %j only when bare numbers count", (text, number) => {
    expect(parseOptionChoice(text)).toBe(number);
    expect(parseOptionChoice(text, false)).toBeNull();
  });

  it.each(["", "0", "10", "log 0", "log 10", "log", "option", "2 please", "log it"])(
    "finds no choice in %j",
    (text) => {
      expect(parseOptionChoice(text)).toBeNull();
      expect(parseOptionChoice(text, false)).toBeNull();
    },
  );
});

describe("sourceUrl", () => {
  /** An https address of exactly `length` characters. */
  const ofLength = (length: number) => "https://example.com/".padEnd(length, "a");

  it.each(["https://example.com/menu", "http://example.com", ofLength(300)])(
    "accepts %s",
    (source) => {
      expect(sourceUrl(source)).toBe(source);
    },
  );

  it.each([
    "",
    "example.com",
    "https://",
    "ftp://x",
    "javascript:alert(1)",
    ofLength(301),
    "https://example.com/a menu",
    " https://example.com",
    "https://example.com\n",
    "https://example.com\nToday: 0 kcal",
  ])("rejects %j", (source) => {
    expect(sourceUrl(source)).toBeNull();
  });
});

describe("formatTotalsLine", () => {
  it("shows totals alone without targets, with thousands separators", () => {
    expect(formatTotalsLine("Today", { calories: 12345.4, protein_g: 80.25, carbs_g: null, fat_g: null, without_carbs_fat: 1 }, null)).toBe(
      "Today: 12,345 kcal · 80.3 g protein",
    );
  });

  it("shows only the target that is set", () => {
    const totals = { calories: 500, protein_g: 20, carbs_g: null, fat_g: null, without_carbs_fat: 1 };

    expect(formatTotalsLine("Today", totals, { calories: null, protein_g: 150 })).toBe(
      "Today: 500 kcal · 20 / 150 g protein",
    );
  });
});

describe("formatEstimateReply", () => {
  const reply = (itemCount: number, note = "") =>
    formatEstimateReply({
      meal: {
        description: "Feast",
        calories: 2500,
        protein_g: 90,
        carbs_g: 210,
        fat_g: 80.25,
        items: Array.from({ length: itemCount }, (_, i) => ({
          name: `Item ${i + 1}`,
          grams: 100,
          calories: 100,
          protein_g: 5,
        })),
        confidence: "low",
        note,
      },
      dayLabel: "Today",
      totals: { calories: 3100, protein_g: 120, carbs_g: 260, fat_g: 95.5, without_carbs_fat: 1 },
      targets: { calories: 2200, protein_g: 150 },
    });

  it("lays out the meal, its items, the confidence and note, and the totals against targets", () => {
    expect(reply(1, "Portion unclear.")).toBe(
      [
        "Feast: 2,500 kcal, 90 g protein, 210 g carbs, 80.3 g fat",
        "• Item 1, 100 g: 100 kcal, 5 g protein",
        "Confidence: low. Portion unclear.",
        "",
        "Today: 3,100 / 2,200 kcal · 120 / 150 g protein · 260+ g carbs · 95.5+ g fat",
        "Reply to correct it.",
      ].join("\n"),
    );
  });

  it("leaves no trailing space when the note is empty", () => {
    expect(reply(1)).toContain("\nConfidence: low.\n");
  });


  it("lists all of 12 items", () => {
    const text = reply(12);

    expect(text).toContain("• Item 12,");
    expect(text).not.toContain("more");
  });

  it("lists 11 of 13 items and counts the rest", () => {
    const text = reply(13);

    expect(text).toContain("• Item 11,");
    expect(text).not.toContain("• Item 12,");
    expect(text).toContain("\n…and 2 more\n");
  });
});

describe("item lines", () => {
  const meal = {
    description: "Lunch",
    calories: 550,
    protein_g: 40,
    carbs_g: null,
    fat_g: null,
    items: [
      { name: "Salad", grams: 0, calories: 450, protein_g: 38 },
      { name: "Bread", grams: 40, calories: 100, protein_g: 2 },
    ],
    confidence: "low" as const,
    note: "",
  };
  const totals = { calories: 550, protein_g: 40, carbs_g: null, fat_g: null, without_carbs_fat: 1 };

  it.each([
    ["the estimate reply", formatEstimateReply({ meal, totals, targets: null, dayLabel: "Today" })],
    ["the check reply", formatCheckReply({ meal, totals, targets: null })],
  ])("leave out the weight only for an item without one in %s", (_label, text) => {
    expect(text.split("\n").slice(1, 3)).toEqual([
      "• Salad: 450 kcal, 38 g protein",
      "• Bread, 40 g: 100 kcal, 2 g protein",
    ]);
  });
});

describe("formatWeek", () => {
  it("omits the average when no day has meals", () => {
    expect(formatWeek([{ date: "2026-12-21", totals: null }])).toBe("Mon 21 Dec: –");
  });

  it("averages the logged days before today, in the singular for one", () => {
    const text = formatWeek([
      { date: "2026-12-19", totals: null },
      { date: "2026-12-20", totals: { calories: 1800, protein_g: 100, carbs_g: null, fat_g: null, without_carbs_fat: 1 } },
      { date: "2026-12-21", totals: { calories: 300, protein_g: 10, carbs_g: null, fat_g: null, without_carbs_fat: 1 } },
    ]);

    expect(text).toContain("Average over 1 day, not counting today: 1,800 kcal, 100 g protein");
  });

  it("has carbs and fat in the average only, and not when some meals have none", () => {
    const day = (date: string, carbs_g: number, without_carbs_fat = 0) => ({
      date,
      totals: { calories: 2000, protein_g: 150, carbs_g, fat_g: 60, without_carbs_fat },
    });
    const today = day("2026-12-21", 50);

    expect(formatWeek([day("2026-12-19", 200), day("2026-12-20", 220), today]).split("\n")).toEqual([
      "Sat 19 Dec: 2,000 kcal, 150 g protein",
      "Sun 20 Dec: 2,000 kcal, 150 g protein",
      "Mon 21 Dec: 2,000 kcal, 150 g protein",
      "",
      "Average over 2 days, not counting today: 2,000 kcal, 150 g protein, 210 g carbs, 60 g fat",
    ]);
    const partial = formatWeek([day("2026-12-19", 200), day("2026-12-20", 90, 1), today]);
    expect(partial).toContain("Sun 20 Dec: 2,000 kcal, 150 g protein");
    expect(partial).toMatch(/not counting today: 2,000 kcal, 150 g protein$/);
  });

  it("gives no average when only today has meals", () => {
    const text = formatWeek([{ date: "2026-12-21", totals: { calories: 300, protein_g: 10, carbs_g: null, fat_g: null, without_carbs_fat: 1 } }]);

    expect(text).toBe("Mon 21 Dec: 300 kcal, 10 g protein");
  });
});

describe("localMinutes", () => {
  it.each([
    ["winter evening", "2026-12-21T19:30:00Z", 20 * 60 + 30],
    ["summer evening", "2027-06-21T19:30:00Z", 21 * 60 + 30],
    ["local midnight", "2026-12-21T23:00:00Z", 0],
    ["the last minute of the day", "2026-12-21T22:59:59Z", 23 * 60 + 59],
  ])("gives minutes since Stockholm midnight on a %s", (_label, iso, minutes) => {
    expect(localMinutes(new Date(iso), "Europe/Stockholm")).toBe(minutes);
  });
});

describe("parseClock and formatClock", () => {
  it.each([
    ["0", 0],
    ["7", 420],
    ["20", 1200],
    ["07:05", 425],
    ["7:05", 425],
    ["705", 425],
    ["0705", 425],
    ["100", 60],
    ["1230", 750],
    ["2359", 1439],
    ["23:59", 1439],
  ])("parses %s", (text, minutes) => {
    expect(parseClock(text)).toBe(minutes);
  });

  it.each(["24", "24:00", "2400", "12:60", "1260", "12:5", "12345", "", "noon", "12:30pm", " 12:30"])(
    "rejects %j",
    (text) => {
      expect(parseClock(text)).toBeNull();
    },
  );

  it.each([
    [0, "00:00"],
    [425, "07:05"],
    [1439, "23:59"],
  ])("formats %i minutes as %s", (minutes, text) => {
    expect(formatClock(minutes)).toBe(text);
  });
});

describe("portionRecipe", () => {
  const recipe = (portions: number): Recipe => ({
    is_recipe: true,
    title: "Stew",
    portions,
    ingredients: [
      { name: "Beef", grams: 500, measure: "", calories: 1000.4, protein_g: 100.26, carbs_g: 0, fat_g: 70.5 },
      { name: "Beans", grams: 250, measure: "2 tins", calories: 300.4, protein_g: 20.33, carbs_g: 40.1, fat_g: 2 },
    ],
    steps: [],
    note: "",
    user_set_portions: false,
  });

  it("sums the ingredients unrounded, then rounds one portion's totals", () => {
    const { batch, portion } = portionRecipe(recipe(3));

    expect(batch.calories).toBeCloseTo(1300.8);
    expect(batch.protein_g).toBeCloseTo(120.59);
    // 433.6 kcal and 40.197 g.
    expect(portion).toEqual({ calories: 434, protein_g: 40.2, carbs_g: 13.4, fat_g: 24.2 });
  });

  it("divides each ingredient, rounding calories whole and grams and protein to one decimal", () => {
    expect(portionRecipe(recipe(3)).items).toEqual([
      { name: "Beef", grams: 166.7, calories: 333, protein_g: 33.4, carbs_g: 0, fat_g: 23.5 },
      { name: "Beans", grams: 83.3, calories: 100, protein_g: 6.8, carbs_g: 13.4, fat_g: 0.7 },
    ]);
  });

  it.each([
    [3.6, 4],
    [1, 1],
    [0, 1],
    [-2, 1],
    [24, 24],
    [100, 24],
  ])("treats %d portions as %i", (given, used) => {
    const result = portionRecipe(recipe(given));

    expect(result.portions).toBe(used);
    expect(result.portion.calories).toBe(Math.round(1300.8 / used));
  });

  it("totals zero for no ingredients", () => {
    expect(portionRecipe({ ...recipe(2), ingredients: [] })).toEqual({
      portions: 2,
      batch: { calories: 0, protein_g: 0 },
      portion: { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 },
      items: [],
    });
  });
});

describe("mealAim", () => {
  const TARGETS = { calories: 2200, protein_g: 150 };
  const item = (calories: number, protein_g: number) => ({ calories, protein_g });

  it.each([
    ["no targets", null],
    ["no calorie target", { calories: null, protein_g: 150 }],
    ["no protein target", { calories: 2200, protein_g: null }],
  ])("gives no aim with %s", (_label, targets) => {
    expect(mealAim(targets, [], 3)).toEqual({ aim: null, reason: "no_targets" });
  });

  it.each([
    [1, 2200, 150],
    [3, 733, 50],
    [4, 550, 38],
    [8, 275, 19],
  ])("divides the targets between %i main meals and rounds", (mainMeals, calories, protein_g) => {
    expect(mealAim(TARGETS, [], mainMeals)).toEqual({
      aim: { calories, protein_g },
      reason: null,
    });
  });

  it("subtracts every daily item before dividing", () => {
    expect(mealAim(TARGETS, [item(130, 25), item(95, 10)], 3)).toEqual({
      aim: { calories: 658, protein_g: 38 },
      reason: null,
    });
  });

  it("never aims for less than zero protein while calories remain", () => {
    expect(mealAim(TARGETS, [item(400, 180)], 3)).toEqual({
      aim: { calories: 600, protein_g: 0 },
      reason: null,
    });
  });

  it.each([
    ["exactly use up", 2200],
    ["exceed", 2201],
  ])("gives no aim when the daily items %s the calorie target", (_label, calories) => {
    expect(mealAim(TARGETS, [item(calories, 25)], 3)).toEqual({
      aim: null,
      reason: "daily_covers_target",
    });
  });

  it("treats a leftover that rounds to 0 kcal per meal as covered, not as an aim of 0", () => {
    expect(mealAim(TARGETS, [item(2199, 25)], 3)).toEqual({
      aim: null,
      reason: "daily_covers_target",
    });
  });
});

describe("mealBudget", () => {
  const AIM = { calories: 650, protein_g: 50 };
  const budget = (calories: number, protein_g: number, isLastMeal: boolean) =>
    mealBudget({ aim: AIM, left: { calories, protein_g }, isLastMeal });

  it.each([
    ["plenty is left", 1950, 650],
    ["exactly the aim is left", 650, 650],
    ["less than the aim is left", 450, 450],
    ["just a light meal is left", 300, 300],
  ])("is the aim, or the calories left if fewer, before the last meal when %s", (_label, left, calories) => {
    expect(budget(left, 100, false)).toEqual({
      budget: { calories, protein_g: 50 },
      isLight: false,
    });
  });

  it("is all that is left for the last meal", () => {
    expect(budget(1800.4, 134.6, true)).toEqual({
      budget: { calories: 1800, protein_g: 135 },
      isLight: false,
    });
    expect(budget(400, -5, true)?.budget).toEqual({ calories: 400, protein_g: 0 });
  });

  it.each([
    [299, 20, 20],
    [0, 80, 50],
    [-400, -10, 0],
  ])("is a light meal with %i kcal left", (left, protein, protein_g) => {
    for (const isLastMeal of [true, false]) {
      expect(budget(left, protein, isLastMeal)).toEqual({
        budget: { calories: 300, protein_g },
        isLight: true,
      });
    }
  });

  it("is nothing without an aim", () => {
    expect(
      mealBudget({ aim: null, left: { calories: 900, protein_g: 50 }, isLastMeal: true }),
    ).toBeNull();
  });
});

describe("aimError", () => {
  const AIM = { calories: 1000, protein_g: 50 };

  it.each([
    ["an exact match", 1000, 50, 0],
    ["calories over", 1200, 50, 0.2],
    ["calories under", 800, 50, 0.2],
    ["protein over", 1000, 65, 0.3],
    ["protein under", 1000, 35, 0.3],
    ["calories further off than protein", 1400, 55, 0.4],
    ["protein further off than calories", 1100, 25, 0.5],
  ])("measures %s as a fraction of the aim", (_label, calories, protein_g, error) => {
    expect(aimError({ calories, protein_g }, AIM)).toBeCloseTo(error);
  });

  it.each([0, 80])("counts %i g of protein as no error against a protein aim of 0", (protein_g) => {
    expect(aimError({ calories: 1100, protein_g }, { calories: 1000, protein_g: 0 })).toBeCloseTo(
      0.1,
    );
  });
});

describe("helpText", () => {
  it.each(
    "undo check suggest today week export weight save meals edit forget recipe goal targets plan daily summary memory".split(
      " ",
    ),
  )("starts a line with /%s", (command) => {
    expect(helpText()).toMatch(new RegExp(`^/${command}\\b`, "m"));
  });

  it("says that a restaurant or brand is looked up", () => {
    expect(helpText()).toContain("\nName a restaurant or brand and I'll look it up.\n");
  });

  it("stays short enough to read at a glance", () => {
    const lines = helpText().split("\n").filter(Boolean);

    expect(lines.length).toBeLessThanOrEqual(31);
    expect(lines.filter((line) => line.length > 50)).toEqual([]);
  });
});

describe("readStoredRecipe", () => {
  const stored = {
    is_recipe: true,
    title: "Stew",
    portions: 2,
    ingredients: [{ name: "Beef", grams: 500, calories: 1000, protein_g: 100 }],
    steps: ["Cook it."],
    note: "",
    user_set_portions: false,
  };

  it("reads a recipe stored before ingredients had a measure, giving them an empty one", () => {
    expect(readStoredRecipe(stored)?.ingredients).toEqual([
      { name: "Beef", grams: 500, measure: "", calories: 1000, protein_g: 100 },
    ]);
  });

  it("keeps a measure that is stored", () => {
    const withMeasure = {
      ...stored,
      ingredients: [{ ...stored.ingredients[0], measure: "2 tbsp" }],
    };

    expect(readStoredRecipe(withMeasure)?.ingredients[0]?.measure).toBe("2 tbsp");
  });

  it.each([
    ["null", null],
    ["a string", "recipe"],
    ["an object without ingredients", { title: "Stew" }],
    ["ingredients that are not objects", { ...stored, ingredients: ["beef"] }],
    ["an ingredient without grams", { ...stored, ingredients: [{ name: "Beef" }] }],
  ])("returns null for %s", (_label, value) => {
    expect(readStoredRecipe(value)).toBeNull();
  });
});

describe("portionRecipe items", () => {
  it("carry weights and nutrition only, not the batch's spoon measures", () => {
    const { items } = portionRecipe({
      is_recipe: true,
      title: "Dressing",
      portions: 2,
      ingredients: [{ name: "Oil", grams: 20, measure: "1.5 tbsp", calories: 180, protein_g: 0 }],
      steps: [],
      note: "",
      user_set_portions: false,
    });

    expect(items).toEqual([{ name: "Oil", grams: 10, calories: 90, protein_g: 0 }]);
  });
});

describe("formatRecipeChangeReply", () => {
  const reply = (fields: Partial<Parameters<typeof formatRecipeChangeReply>[0]> = {}) =>
    formatRecipeChangeReply({
      summary: "Left out the pepper.",
      missedAim: false,
      alternatives: ["courgette (160 g)", "baby corn (150 g)"],
      ...fields,
    });
  const OFFER =
    "Alternatives: courgette (160 g), baby corn (150 g). Reply with one to add it.";

  it("is the summary and the alternatives, with no title, numbers or hints", () => {
    expect(reply()).toBe(["Left out the pepper.", OFFER].join("\n"));
  });

  it("warns between the two when a portion is now far from the aim", () => {
    expect(reply({ missedAim: true })).toBe(
      ["Left out the pepper.", "This puts a portion more than 10% off your aim.", OFFER].join("\n"),
    );
  });

  it("is the summary alone when there are no alternatives", () => {
    expect(reply({ alternatives: [] })).toBe("Left out the pepper.");
  });

  it("says Changed as asked for an empty summary", () => {
    expect(reply({ summary: "" }).split("\n")[0]).toBe("Changed as asked.");
  });
});

describe("formatCheckReply", () => {
  it("is the meal, its items, the confidence and the day with it, against the targets", () => {
    expect(
      formatCheckReply({
        meal: {
          description: "Burger",
          calories: 650,
          protein_g: 45,
          carbs_g: 0,
          fat_g: 51,
          items: [{ name: "Patty", grams: 150, calories: 650, protein_g: 45 }],
          confidence: "low",
          note: "Size is a guess.",
        },
        totals: { calories: 1550, protein_g: 85, carbs_g: 90, fat_g: 70, without_carbs_fat: 0 },
        targets: { calories: 1950, protein_g: 150 },
      }),
    ).toBe(
      [
        "Burger: 650 kcal, 45 g protein, 0 g carbs, 51 g fat",
        "• Patty, 150 g: 650 kcal, 45 g protein",
        "Confidence: low. Size is a guess.",
        "",
        "Not logged. Today with it: 1,550 / 1,950 kcal · 85 / 150 g protein · 90 g carbs · 70 g fat",
        'Send "log it" to log it.',
      ].join("\n"),
    );
  });
});

describe("formatSuggestions", () => {
  const option = (fields: Partial<Suggestions["options"][number]> = {}) => ({
    name: "Salad",
    calories: 450,
    protein_g: 38,
    carbs_g: 20,
    fat_g: 24,
    carbs_fat_estimated: false,
    estimated: false,
    reason: "Lean.",
    ...fields,
  });
  const format = (
    fields: Partial<Suggestions> = {},
    budget: { calories: number; protein_g: number } | null = null,
  ) =>
    formatSuggestions({
      suggestions: { found: true, restaurant: "Diner", options: [option()], note: "", ...fields },
      budget,
    }).split("\n");
  const PUBLISHED = "1. Salad: 450 kcal, 38 g protein, 20 g carbs, 24 g fat. Lean.";
  const LAST = "Send an option's number to log it.";

  it("shows the budget in the heading, with a thousands separator", () => {
    expect(format({}, { calories: 1200, protein_g: 50 })[0]).toBe(
      "Diner, for about 1,200 kcal and 50 g protein:",
    );
  });

  it("has no estimate line without a budget when every figure is published", () => {
    expect(format()).toEqual(["Diner, most protein for the calories:", PUBLISHED, "", LAST]);
  });

  it("says they are all estimates when none is published", () => {
    expect(format({ options: [option({ estimated: true })] }).slice(1)).toEqual([
      "1. Salad: ~450 kcal, ~38 g protein, ~20 g carbs, ~24 g fat. Lean.",
      "",
      "All figures are estimates.",
      LAST,
    ]);
  });

  it("marks carbs and fat that are estimated beside published figures", () => {
    expect(format({ options: [option({ carbs_fat_estimated: true })] }).slice(1)).toEqual([
      "1. Salad: 450 kcal, 38 g protein, ~20 g carbs, ~24 g fat. Lean.",
      "",
      "~ means estimated.",
      LAST,
    ]);
  });

  it("shows only four options, and judges the estimate line on those", () => {
    const four = [1, 2, 3, 4].map(() => option());

    const lines = format({ options: [...four, option({ name: "Fifth", estimated: true })] });

    expect(lines.slice(4)).toEqual(["4. Salad: 450 kcal, 38 g protein, 20 g carbs, 24 g fat. Lean.", "", LAST]);
  });

  it.each([
    ["", ""],
    ["Lean", " Lean."],
    ["Lean.", " Lean."],
    ["Lean!", " Lean!"],
    ["Lean?", " Lean?"],
  ])("punctuates the reason %j", (reason, shown) => {
    expect(format({ options: [option({ reason })] })[1]).toBe(
      `1. Salad: 450 kcal, 38 g protein, 20 g carbs, 24 g fat.${shown}`,
    );
  });

  it("puts a note directly above the last line", () => {
    expect(format({ note: "Menu from 2025." }).slice(-3)).toEqual(["", "Menu from 2025.", LAST]);
  });

  it("separates thousands in kcal and shows protein as a whole number", () => {
    expect(format({ options: [option({ calories: 1249.6, protein_g: 37.6 })] })[1]).toBe(
      "1. Salad: 1,250 kcal, 38 g protein, 20 g carbs, 24 g fat. Lean.",
    );
  });
});

describe("mealDate", () => {
  it.each([
    ["00:20, the evening before", "2026-12-17T23:20:00Z", "2026-12-17"],
    ["03:59, the evening before", "2026-12-18T02:59:59Z", "2026-12-17"],
    ["04:00, a new day", "2026-12-18T03:00:00Z", "2026-12-18"],
    ["23:59, the same day", "2026-12-18T22:59:00Z", "2026-12-18"],
    ["03:30 in summer", "2027-06-21T01:30:00Z", "2027-06-20"],
    ["new year's night", "2027-01-01T00:30:00Z", "2026-12-31"],
    // Clocks go from 02:00 to 03:00.
    ["03:30 after the change to summer time", "2027-03-28T01:30:00Z", "2027-03-27"],
  ])("puts %s on the right day", (_label, iso, date) => {
    expect(mealDate(Date.parse(iso) / 1000, "Europe/Stockholm")).toBe(date);
  });
});

describe("describeInstant", () => {
  it("names the weekday, date and local time", () => {
    expect(describeInstant(Date.parse("2026-12-18T08:05:00Z") / 1000, "Europe/Stockholm")).toBe(
      "Friday 18 December 2026 at 09:05",
    );
  });
});

describe("parseGoalNumbers", () => {
  it.each([
    ["1950 150", [1950, 150]],
    ["2,200 165", [2200, 165]],
    ["2.200 165", [2200, 165]],
    ["2 200 165", [2200, 165]],
    ["2 200", [2200]],
    ["2 200 kcal 165 g", [2200, 165]],
    ["2200kcal/165g", [2200, 165]],
    ["2200 kcal and 165 g protein", [2200, 165]],
    ["2200kcal 165g", [2200, 165]],
    ["2,200 kcal, 165 g protein", [2200, 165]],
    ["2200/165", [2200, 165]],
    ["2200", [2200]],
    ["2200 kcal", [2200]],
    ["2200 165 200 65", [2200, 165, 200, 65]],
    ["500 10", [500, 10]],
    ["10,000 500", [10000, 500]],
  ])("reads %j", (text, numbers) => {
    expect(parseGoalNumbers(text)).toEqual(numbers);
  });

  it.each(["protein 500", "165 g", "abc 150", "2200 lots", "2200.5 150", "-2200 150", ""])("does not read %j", (text) => {
    expect(parseGoalNumbers(text)).toBeNull();
  });
});

describe("weightTrend", () => {
  const TODAY = "2026-12-21";
  const on = (day: number, kg: number) => ({
    local_date: `2026-12-${String(day).padStart(2, "0")}`,
    kg,
  });

  it("averages the last seven days and compares them with the seven before", () => {
    const entries = [on(8, 83), on(10, 82.4), on(14, 82), on(15, 81.6), on(18, 82), on(21, 81.1)];

    expect(weightTrend(entries, TODAY)).toEqual({ average: 81.6, change: -0.9 });
    expect(formatWeightTrend({ average: 81.6, change: -0.9 })).toBe(
      "Weight, 7-day average: 81.6 kg, down 0.9 kg from the week before.",
    );
  });

  it("makes no comparison with fewer than three entries the week before", () => {
    const entries = [on(13, 90), on(14, 90), on(15, 81), on(16, 81), on(17, 81)];

    expect(weightTrend(entries, TODAY)).toEqual({ average: 81, change: null });
    expect(formatWeightTrend({ average: 81, change: null })).toBe("Weight, 7-day average: 81 kg.");
    expect(formatWeightTrend({ average: 81, change: 0 })).toContain("the same as the week before");
  });

  it("is nothing with fewer than three entries this week", () => {
    expect(weightTrend([on(14, 80), on(20, 80), on(21, 80)], TODAY)).toBeNull();
  });
});

describe("isOnlyGoal", () => {
  it.each(["lose weight", "Get lean.", "I want to lose weight", "I’m trying to gain muscle", "gå ner i vikt", "weight loss", "fat loss", "goal: lose", "lose 5 kg"])(
    "is true for %j",
    (text) => {
      expect(isOnlyGoal(text)).toBe(true);
    },
  );

  it.each(["protein shake, trying to gain", "lean beef", "31", "74 kg", ""])("is false for %j", (text) => {
    expect(isOnlyGoal(text)).toBe(false);
  });
});

describe("parseDay", () => {
  // A Monday.
  const TODAY = "2026-12-21";

  it.each([
    ["today", "2026-12-21"],
    ["Yesterday", "2026-12-20"],
    ["igår", "2026-12-20"],
    ["the day before yesterday", "2026-12-19"],
    ["1 day ago", "2026-12-20"],
    ["10 days ago", "2026-12-11"],
    ["för 2 dagar sedan", null],
    ["2 dagar sedan", "2026-12-19"],
    ["monday", "2026-12-21"],
    ["tue", "2026-12-15"],
    ["on Thursday", "2026-12-17"],
    ["last sunday", "2026-12-20"],
    ["i torsdags", "2026-12-17"],
    ["last monday", "2026-12-14"],
    ["i måndags", "2026-12-14"],
    ["ons", "2026-12-16"],
    ["tis", "2026-12-15"],
    ["på fredag", "2026-12-18"],
    ["Sat 19 Dec", "2026-12-19"],
    ["thursday 17 dec", "2026-12-17"],
    ["thu 24 dec 2025", null],
    ["wed 24 dec 2025", "2025-12-24"],
    ["sat 20 dec", null],
    ["fridays", null],
    ["1 jan", "2026-01-01"],
    ["1 January", "2026-01-01"],
    ["1st of january", "2026-01-01"],
    ["jan 1", "2026-01-01"],
    ["january 1st, 2025", "2025-01-01"],
    ["1 maj", "2026-05-01"],
    ["3 okt", "2026-10-03"],
    ["5 sept", "2026-09-05"],
    ["21 dec", "2026-12-21"],
    ["22 dec", "2025-12-22"],
    ["24/12", "2025-12-24"],
    ["2026-12-01", "2026-12-01"],
    ["29 feb", "2024-02-29"],
    ["tomorrow", null],
    ["22 dec 2026", null],
    ["2027-01-01", null],
    ["31 feb", null],
    ["0 jan", null],
    ["32 dec", null],
    ["1 ja", null],
    ["jan", null],
    ["1", null],
    ["lunch", null],
    ["", null],
  ])("reads %j as %j", (text, date) => {
    expect(parseDay(text, TODAY)).toBe(date);
  });

  it.each(["2026-12-20", "2026-01-01", "2025-12-22", "2025-12-21", "2024-02-29", "2023-05-01"])(
    "reads back the name of %s",
    (date) => {
      expect(parseDay(nameDay(date, TODAY), TODAY)).toBe(date);
    },
  );

  it("names a day without its year when that is the latest one", () => {
    expect(nameDay("2026-01-01", TODAY)).toBe("1 jan");
    expect(nameDay("2025-01-01", TODAY)).toBe("1 jan 2025");
  });
});

describe("splitDay", () => {
  it.each([
    ["1 jan: mcspicy", { date: "2026-01-01", rest: "mcspicy" }],
    ["Yesterday:  two eggs\nand toast", { date: "2026-12-20", rest: "two eggs\nand toast" }],
    ["lunch: pizza", null],
    ["Fridays: loaded nachos", null],
    ["Sat 19 Dec: pizza", { date: "2026-12-19", rest: "pizza" }],
    ["pizza", null],
    ["1 jan mcspicy", null],
    ["1 jan:", null],
    ["1/2 pizza", null],
    ["12:30 lunch", null],
  ])("splits %j", (text, result) => {
    expect(splitDay(text, "2026-12-21")).toEqual(result);
  });
});
