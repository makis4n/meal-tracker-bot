import { describe, expect, it } from "vitest";
import type { Body } from "../src/body";
import { parseWeight } from "../src/commands";
import {
  formatMemory,
  formatMemorySection,
  formatTargetSuggestion,
  formatWeightLogged,
  helpText,
} from "../src/format";
import { addFact, cleanFact, noteIsFull } from "../src/learn";
import { suggestTargets, type Suggestion } from "../src/targets";

describe("parseWeight", () => {
  it.each([
    ["74", 74],
    ["74.2", 74.2],
    ["74,2", 74.2],
    ["74.2kg", 74.2],
    ["74.2 kg", 74.2],
    ["  74.2 Kg  ", 74.2],
    ["74.25", 74.3],
    ["74.24", 74.2],
    ["20", 20],
    ["400", 400],
  ])("reads %j as %s", (text, kg) => {
    expect(parseWeight(text)).toBe(kg);
  });

  it.each([
    "",
    "abc",
    "kg",
    "10",
    "19.9",
    "400.1",
    "500",
    "-74",
    "74.",
    "74..2",
    "1e2",
    "70 kg extra",
    "74 lb",
  ])("rejects %j", (text) => {
    expect(parseWeight(text)).toBeNull();
  });
});

describe("cleanFact", () => {
  it.each([
    ["  a  fact\n\non\tlines  ", "a fact on lines"],
    [" \n ", ""],
    ["", ""],
  ])("puts %j on one line", (fact, clean) => {
    expect(cleanFact(fact)).toBe(clean);
  });
});

describe("addFact", () => {
  it.each([null, ""])("starts a note from %j with the fact alone", (note) => {
    expect(addFact(note, " Uses oat milk. ")).toBe("Uses oat milk.");
  });

  it.each([".", "!", "?", ";"])("adds only a space after a note ending in %s", (end) => {
    expect(addFact(`Old${end}`, "New.")).toBe(`Old${end} New.`);
  });

  it("closes a note that lacks punctuation with a full stop", () => {
    expect(addFact("Old", "New.")).toBe("Old. New.");
  });

  it.each([
    ["empty", null, ""],
    ["blank", null, "  \n "],
    ["over 160 characters", null, "x".repeat(161)],
    ["already there", "Uses oat milk.", "Uses oat milk."],
    ["there in another case", "Uses oat milk.", "USES OAT MILK."],
    ["there without the full stop", "Uses oat milk.", "uses oat milk"],
    ["there, but the note has no full stop", "Uses oat milk", "Uses oat milk."],
  ])("adds nothing when the fact is %s", (_label, note, fact) => {
    expect(addFact(note, fact)).toBeNull();
    expect(noteIsFull(note, fact)).toBe(false);
  });

  it("adds a fact that only shares its opening words with one in the note", () => {
    expect(addFact("Never eats fish sauce.", "Never eats fish.")).toBe(
      "Never eats fish sauce. Never eats fish.",
    );
  });

  it("measures the fact after cleaning it", () => {
    expect(addFact(null, `   ${"x".repeat(160)}   `)).toBe("x".repeat(160));
  });

  it("allows a note of exactly 800 characters", () => {
    const note = `${"x".repeat(794)}.`;

    expect(addFact(note, "Four")).toBe(`${note} Four`);
    expect(noteIsFull(note, "Four")).toBe(false);
  });

  it("refuses a note of 801 characters as full", () => {
    const note = `${"x".repeat(795)}.`;

    expect(addFact(note, "Four")).toBeNull();
    expect(noteIsFull(note, "Four")).toBe(true);
  });

  it("counts the full stop it would add towards the limit", () => {
    const note = "x".repeat(795);

    expect(addFact(note, "Four")).toBeNull();
    expect(noteIsFull(note, "Four")).toBe(true);
  });

  it("does not call a note full for a fact it already holds", () => {
    const note = `Uses oat milk. ${"x".repeat(785)}`;

    expect(noteIsFull(note, "Uses oat milk.")).toBe(false);
  });
});

const body = (fields: Partial<Body> = {}): Body => ({
  height_cm: 180,
  weight_kg: 80,
  age: 30,
  sex: "male",
  activity: "moderate",
  goal: "maintain",
  ...fields,
});

// Resting energy of body(): 1780 male, 1614 female.
describe("suggestTargets", () => {
  it.each<[string, Partial<Body>, number, number, number]>([
    // label, fields, calories, protein, maintenance
    ["male, sedentary", { activity: "sedentary" }, 2150, 130, 2150],
    ["male, light", { activity: "light" }, 2450, 130, 2450],
    ["male, moderate", {}, 2750, 130, 2750],
    ["male, very", { activity: "very" }, 3050, 130, 3050],
    ["female, moderate", { sex: "female" }, 2500, 130, 2500],
    ["losing", { goal: "lose" }, 2200, 160, 2750],
    ["gaining", { goal: "gain" }, 3050, 145, 2750],
  ])("works out %s", (_label, fields, calories, protein_g, maintenance) => {
    expect(suggestTargets(body(fields), null).suggestion).toMatchObject({
      calories,
      protein_g,
      maintenance,
    });
  });

  it("treats an unknown goal as maintaining", () => {
    expect(suggestTargets(body({ goal: "unknown" }), null)).toEqual(
      suggestTargets(body({ goal: "maintain" }), null),
    );
  });

  it("uses the logged weight in place of the note's", () => {
    expect(suggestTargets(body({ weight_kg: 120 }), 80)).toEqual(suggestTargets(body(), null));
  });

  it.each<[Partial<Body>, string]>([
    [{ height_cm: 0 }, "height"],
    [{ weight_kg: 0 }, "weight"],
    [{ age: 0 }, "age"],
    [{ sex: "unknown" }, "sex"],
    [{ activity: "unknown" }, "activity level"],
  ])("names %j as %s", (fields, name) => {
    expect(suggestTargets(body(fields), null)).toEqual({ suggestion: null, missing: [name] });
  });

  it("names everything missing, in order", () => {
    const nothing = body({
      height_cm: 0,
      weight_kg: 0,
      age: 0,
      sex: "unknown",
      activity: "unknown",
    });

    expect(suggestTargets(nothing, null).missing).toEqual([
      "height",
      "weight",
      "age",
      "sex",
      "activity level",
    ]);
  });

  it("caps a huge body at 10,000 kcal and 500 g protein", () => {
    expect(suggestTargets(body({ weight_kg: 2000 }), null).suggestion).toMatchObject({
      calories: 10_000,
      protein_g: 500,
    });
  });

  it("keeps a tiny body at 500 kcal and 10 g protein at least", () => {
    const tiny = body({ height_cm: 50, weight_kg: 2, age: 100, sex: "female" });

    expect(suggestTargets(tiny, null).suggestion).toMatchObject({ calories: 500, protein_g: 10 });
  });
});

describe("memory formatting", () => {
  it.each([
    ["Stockholm", "Place: Stockholm"],
    [null, "Place: not set"],
  ])("labels the note %j", (text, shown) => {
    expect(formatMemorySection("place", text)).toBe(shown);
  });

  it("lists every note in order, then how to change them", () => {
    expect(formatMemory({ food: "a", place: null, recipes: "c", body: null })).toBe(
      [
        "Food: a",
        "Place: not set",
        "Recipes: c",
        "Body: not set",
        "",
        'Change one with /memory food, /memory place, /memory recipes or /memory body, followed by the text. Add "clear" to remove it.',
      ].join("\n"),
    );
  });
});

describe("formatWeightLogged", () => {
  const on = (kg: number) => ({ kg, local_date: "2026-12-14" });

  it.each([
    ["no earlier entry", 74.2, null, "Weight logged: 74.2 kg."],
    ["a loss", 74.2, on(74.8), "Weight logged: 74.2 kg. That is 0.6 kg down from 74.8 kg on Mon 14 Dec."],
    ["a gain", 75, on(74.2), "Weight logged: 75 kg. That is 0.8 kg up from 74.2 kg on Mon 14 Dec."],
    ["floating-point dust", 0.1 + 0.2, on(0.3), "Weight logged: 0.3 kg. The same as on Mon 14 Dec."],
  ])("reports %s", (_label, kg, previous, message) => {
    expect(formatWeightLogged(kg, previous)).toBe(message);
  });
});

describe("formatTargetSuggestion", () => {
  const suggestion: Suggestion = {
    calories: 2100,
    protein_g: 150,
    maintenance: 2650,
    kg: 74.2,
    cm: 178,
    age: 31,
    activity: "moderate",
    goal: "lose",
  };

  it.each([
    ["lose", "losing weight"],
    ["maintain", "maintaining your weight"],
    ["gain", "gaining weight"],
  ] as const)("words the goal %s", (goal, words) => {
    expect(formatTargetSuggestion({ ...suggestion, goal })).toContain(`Suggested for ${words}: `);
  });

  it.each([
    ["sedentary", "mostly sitting"],
    ["light", "lightly active"],
    ["moderate", "moderately active"],
    ["very", "very active"],
  ] as const)("words the activity %s", (activity, words) => {
    expect(formatTargetSuggestion({ ...suggestion, activity })).toContain(`age 31, ${words}.\n`);
  });

  it("separates thousands in the text but not in the /goal command", () => {
    const text = formatTargetSuggestion(suggestion);

    expect(text).toContain("2,100 kcal");
    expect(text).toContain("Send /goal 2100 150 to use them.");
  });
});

describe("help text", () => {
  it("lists what the bot remembers under its own heading", () => {
    const lines = helpText().split("\n");

    expect(lines.slice(lines.indexOf("<b>What I remember</b>"))).toEqual([
      "<b>What I remember</b>",
      "/memory - show what you have told me",
      "/memory food my plates are 27 cm - how you eat and cook, for estimates",
      "/memory place Stockholm, Sweden - for restaurant lookups",
      "/memory recipes no pork, air fryer - for recipes",
      "/memory body 178 cm, 74 kg, 31, male - for /targets",
      "/weight 74.2 - log your weight",
      "/targets - suggested daily targets",
    ]);
  });

  it("has no markup other than bold tags", () => {
    expect(helpText().replace(/<\/?b>/g, "")).not.toMatch(/[<>&]/);
  });
});
