import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { rows } from "./helpers";

const insert = (chatId: number, name: string, number?: number) =>
  env.DB.prepare(
    `INSERT INTO saved_meals (chat_id, name, description, calories, protein_g, confidence,
       items_json, created_at${number === undefined ? "" : ", number"})
     VALUES (?, ?, 'Meal', 100, 5, 'medium', '[]', 0${number === undefined ? "" : `, ${number}`})`,
  )
    .bind(chatId, name)
    .run();

describe("0004_saved_meal_numbers", () => {
  it("numbers existing meals per chat in name order and keeps numbers unique in a chat", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0004_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await insert(1, "soup");
    await insert(2, "toast");
    await insert(1, "apple");
    await insert(1, "oats");
    await insert(2, "eggs");

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(
      await rows("SELECT chat_id, name, number FROM saved_meals ORDER BY chat_id, number"),
    ).toEqual([
      { chat_id: 1, name: "apple", number: 1 },
      { chat_id: 1, name: "oats", number: 2 },
      { chat_id: 1, name: "soup", number: 3 },
      { chat_id: 2, name: "eggs", number: 1 },
      { chat_id: 2, name: "toast", number: 2 },
    ]);
    await expect(insert(1, "bread", 2)).rejects.toThrow(/UNIQUE constraint failed/);
  });
});

describe("0006_plan", () => {
  it("leaves the number of meals unset and nothing daily on existing rows", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0006_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await insert(1, "shake", 1);
    await env.DB.prepare("INSERT INTO chat_settings (chat_id, summary_minutes) VALUES (1, 1230)").run();

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await rows("SELECT name, daily FROM saved_meals")).toEqual([
      { name: "shake", daily: 0 },
    ]);
    expect(await rows("SELECT summary_minutes, main_meals FROM chat_settings")).toEqual([
      { summary_minutes: 1230, main_meals: null },
    ]);
  });
});

describe("0007_recipe_revisions", () => {
  it("leaves the request and full recipe unset on existing recipes", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0007_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await env.DB.prepare(
      `INSERT INTO recipes (chat_id, request_message_id, reply_message_id, created_at, title,
         portions, calories, protein_g, items_json)
       VALUES (1, 1, 2, 0, 'Stew', 4, 500, 30, '[]')`,
    ).run();

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await rows("SELECT title, request, recipe_json FROM recipes")).toEqual([
      { title: "Stew", request: null, recipe_json: null },
    ]);
  });
});

describe("0009_meal_source", () => {
  it("leaves the source unset on existing meals", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0009_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await env.DB.prepare(
      `INSERT INTO meals (chat_id, local_date, logged_at, source, description, calories,
         protein_g, confidence, items_json)
       VALUES (1, '2026-12-21', 0, 'text', 'Stew', 500, 30, 'medium', '[]')`,
    ).run();

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await rows("SELECT description, source_url FROM meals")).toEqual([
      { description: "Stew", source_url: null },
    ]);
  });
});

describe("0011_asides", () => {
  it("adds an empty table for checks and suggestions", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0011_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await expect(rows("SELECT * FROM asides")).rejects.toThrow(/no such table/);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await rows("SELECT * FROM asides")).toEqual([]);
  });
});

describe("0012_memory", () => {
  it("adds empty tables for memory and weights", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0012_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await expect(rows("SELECT * FROM memory")).rejects.toThrow(/no such table/);
    await expect(rows("SELECT * FROM weights")).rejects.toThrow(/no such table/);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await rows("SELECT * FROM memory")).toEqual([]);
    expect(await rows("SELECT * FROM weights")).toEqual([]);
  });
});

describe("0015_carbs_and_fat", () => {
  it("leaves carbs and fat unknown on existing rows and changes nothing else", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0015_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO meals (chat_id, local_date, logged_at, source, description, calories,
           protein_g, confidence, items_json)
         VALUES (1, '2026-12-21', 0, 'text', 'Stew', 500, 30, 'medium', '[]')`,
      ),
      env.DB.prepare(
        `INSERT INTO saved_meals (chat_id, name, description, calories, protein_g, confidence,
           items_json, created_at, number)
         VALUES (1, 'stew', 'Stew', 500, 30, 'medium', '[]', 0, 1)`,
      ),
      env.DB.prepare(
        `INSERT INTO recipes (chat_id, request_message_id, reply_message_id, created_at, title,
           portions, calories, protein_g, items_json)
         VALUES (1, 1, 2, 0, 'Stew', 4, 500, 30, '[]')`,
      ),
    ]);
    const tables = ["meals", "saved_meals", "recipes"];
    const all = () => Promise.all(tables.map((table) => rows(`SELECT * FROM ${table}`)));
    const before = await all();

    // No further than this one, so that later columns do not show up here.
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split + 1));

    expect(await all()).toEqual(
      before.map(([row]) => [{ ...row, carbs_g: null, fat_g: null }]),
    );
  });
});

describe("0016_corrections_and_albums", () => {
  it("leaves existing meals uncorrected and changes nothing else about them", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0016_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await env.DB.prepare(
      `INSERT INTO meals (chat_id, local_date, logged_at, source, description, calories,
         protein_g, carbs_g, fat_g, confidence, items_json)
       VALUES (1, '2026-12-21', 0, 'text', 'Stew', 500, 30, 40, 20, 'medium', '[]')`,
    ).run();
    const [before] = await rows("SELECT * FROM meals");

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split + 1));

    expect(await rows("SELECT * FROM meals")).toEqual([
      { ...before, versions_json: null, corrected_at: null },
    ]);
    expect(await rows("SELECT * FROM album_photos")).toEqual([]);
  });
});

describe("0017_message_text", () => {
  it("leaves the text of existing messages unknown", async () => {
    const split = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0017_"));
    expect(split).toBeGreaterThan(0);
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split));
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO meals (id, chat_id, local_date, logged_at, source, description, calories,
           protein_g, confidence, items_json)
         VALUES (7, 1, '2026-12-21', 0, 'text', 'Stew', 500, 30, 'medium', '[]')`,
      ),
      env.DB.prepare("INSERT INTO meal_messages (chat_id, message_id, meal_id) VALUES (1, 2, 7)"),
    ]);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, split + 1));

    expect(await rows("SELECT * FROM meal_messages")).toEqual([
      { chat_id: 1, message_id: 2, meal_id: 7, text: null },
    ]);
  });
});
