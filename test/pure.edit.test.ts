import { describe, expect, it } from "vitest";
import { parseYesNo, splitSavedMeal } from "../src/commands";

describe("splitSavedMeal", () => {
  const saved = [
    { name: "oats", number: 1 },
    { name: "oats with banana", number: 2 },
    { name: "sunday: roast", number: 3 },
  ];

  it.each([
    ["a name and a change", "oats No Sugar", "oats", "No Sugar"],
    ["the longest name", "oats with banana no sugar", "oats with banana", "no sugar"],
    ["a name in capitals with extra spaces", "  OATS  with   Banana  ", "oats with banana", ""],
    ["a colon after the name", "oats: no sugar", "oats", "no sugar"],
    ["a comma after the name", "oats, no sugar", "oats", "no sugar"],
    ["a colon set apart from the name", "oats : no sugar", "oats", "no sugar"],
    ["a colon inside the name", "Sunday: roast no gravy", "sunday: roast", "no gravy"],
    ["a number", "2 no sugar", "oats with banana", "no sugar"],
    ["a number with a colon", "2: no sugar", "oats with banana", "no sugar"],
  ])("reads %s", (_label, text, name, change) => {
    expect(splitSavedMeal(text, saved)).toMatchObject({ meal: { name }, change });
  });

  it.each([
    ["empty text", ""],
    ["an unknown name", "lunch no sugar"],
    ["a name that is not first", "no sugar in oats"],
    ["part of a word", "oatsmeal no sugar"],
    ["an unknown number", "9 no sugar"],
  ])("finds nothing in %s", (_label, text) => {
    expect(splitSavedMeal(text, saved)).toBeNull();
  });

  it("finds nothing without saved meals", () => {
    expect(splitSavedMeal("oats", [])).toBeNull();
  });
});

describe("parseYesNo", () => {
  it.each(["yes", "Y", " Yes. ", "yes please", "yep", "sure", "ja tack", "Ja!"])("takes %j for yes", (text) => {
    expect(parseYesNo(text)).toBe(true);
  });

  it.each(["no", "N", "No thanks.", "nope", "nej tack"])("takes %j for no", (text) => {
    expect(parseYesNo(text)).toBe(false);
  });

  it.each(["", "yes and a banana", "no butter", "ok", "/yes"])("takes %j for neither", (text) => {
    expect(parseYesNo(text)).toBeNull();
  });
});
