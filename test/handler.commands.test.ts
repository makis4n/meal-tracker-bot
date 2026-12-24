import { describe, expect, it } from "vitest";
import { at, createBot, estimateOf, links, meals, rows } from "./helpers";

const GOAL_USAGE = "Usage: /goal <kcal 500-10000> <protein 10-500>";
const targets = () => rows("SELECT calories, protein_g FROM targets");

/** Log one meal on the given instant. Sent as a photo, which is always a new meal. */
async function log(
  bot: ReturnType<typeof createBot>,
  name: string,
  calories: number,
  protein: number,
  iso = "2026-12-21T11:00:00Z",
) {
  bot.estimator.willReturn(estimateOf(name, calories, protein));
  await bot.send({ photo: [{ file_id: name, width: 800, height: 600 }], date: at(iso) });
}

describe("/today", () => {
  it("says nothing is logged on an empty day", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/today" });

    expect(telegram.lastText).toBe("Nothing logged today.\n\nToday: 0 kcal · 0 g protein");
  });

  it("lists only today's meals in the order eaten with their totals", async () => {
    const bot = createBot();
    await log(bot, "Yesterday's pizza", 900, 35, "2026-12-20T18:00:00Z");
    await log(bot, "Lunch", 600, 30.5, "2026-12-21T11:00:00Z");
    await log(bot, "Breakfast", 300, 15, "2026-12-21T07:00:00Z");

    await bot.send({ text: "/today" });

    expect(bot.telegram.lastText).toBe(
      "• Breakfast: 300 kcal, 15 g\n• Lunch: 600 kcal, 30.5 g\n\nToday: 900 kcal · 45.5 g protein",
    );
  });

  it("shows totals against the targets once set", async () => {
    const bot = createBot();
    await log(bot, "Lunch", 600, 30);
    await bot.send({ text: "/goal 2200 150" });

    await bot.send({ text: "/today" });

    expect(bot.telegram.lastText).toContain("Today: 600 / 2,200 kcal · 30 / 150 g protein");
  });

  it("accepts the /today@BotName form", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/today@SomeBot" });

    expect(telegram.lastText).toContain("Nothing logged today.");
  });
});

describe("/goal", () => {
  it("explains that no targets are set", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/goal" });

    expect(telegram.lastText).toBe(`No targets set. ${GOAL_USAGE}`);
  });

  it("sets targets, replaces them, and shows the current ones", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/goal 2000 120" });
    await send({ text: "/goal 2200 150" });
    expect(telegram.lastText).toBe("Daily targets set: 2,200 kcal, 150 g protein.");

    await send({ text: "/goal" });
    expect(telegram.lastText).toBe("Daily targets: 2,200 kcal, 150 g protein.");
    expect(await targets()).toEqual([{ calories: 2200, protein_g: 150 }]);
  });

  it.each([
    ["500 10", { calories: 500, protein_g: 10 }],
    ["10000 500", { calories: 10000, protein_g: 500 }],
  ])("accepts the boundary values %s", async (args, stored) => {
    const { send } = createBot();

    await send({ text: `/goal ${args}` });

    expect(await targets()).toEqual([stored]);
  });

  it.each([
    "abc 150",
    "2200 lots",
    "2200.5 150",
    "-2200 150",
    "499 150",
    "10001 150",
    "2200 9",
    "2200 501",
    "2200 150 70",
    "2200",
  ])("rejects '/goal %s' with the usage line and keeps the old targets", async (args) => {
    const { send, telegram } = createBot();
    await send({ text: "/goal 1800 100" });

    await send({ text: `/goal ${args}` });

    expect(telegram.lastText).toBe(GOAL_USAGE);
    expect(await targets()).toEqual([{ calories: 1800, protein_g: 100 }]);
  });
});

describe("/undo", () => {
  it("removes the latest meal with its message links and shows the new total", async () => {
    const bot = createBot();
    await log(bot, "Breakfast", 300, 15);
    await log(bot, "Lunch", 600, 30);
    const [breakfast] = await meals();

    await bot.send({ text: "/undo" });

    expect(await meals()).toEqual([breakfast]);
    expect((await links()).map((l) => l.meal_id)).toEqual([breakfast?.id, breakfast?.id]);
    expect(bot.telegram.lastText).toBe(
      "Removed: Lunch (600 kcal, 30 g protein).\n\nToday: 300 kcal · 15 g protein",
    );
  });

  it("totals the removed meal's own day when that was not today", async () => {
    const bot = createBot();
    await log(bot, "Dinner", 700, 40, "2026-12-20T18:00:00Z");

    await bot.send({ text: "/undo" });

    expect(bot.telegram.lastText).toContain("Sun 20 Dec: 0 kcal · 0 g protein");
  });

  it("says there is nothing to undo", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/undo" });

    expect(telegram.lastText).toBe("Nothing to undo.");
  });
});

describe("/week", () => {
  it("shows the seven days ending today and averages only the logged ones", async () => {
    const bot = createBot();
    await log(bot, "Too old", 5000, 200, "2026-12-14T11:00:00Z");
    await log(bot, "First day", 1000, 50, "2026-12-15T11:00:00Z");
    await log(bot, "Today breakfast", 800, 40);
    await log(bot, "Today lunch", 1200, 61);

    await bot.send({ text: "/week" });

    expect(bot.telegram.lastText).toBe(
      [
        "Tue 15 Dec: 1,000 kcal, 50 g",
        "Wed 16 Dec: –",
        "Thu 17 Dec: –",
        "Fri 18 Dec: –",
        "Sat 19 Dec: –",
        "Sun 20 Dec: –",
        "Mon 21 Dec: 2,000 kcal, 101 g",
        "",
        "Average over 2 days: 1,500 kcal, 75.5 g",
      ].join("\n"),
    );
  });
});

describe("/summary", () => {
  const USAGE =
    "Usage: /summary 2030 sets the time (24-hour clock; 20:30 works too). /summary alone turns it off or on.";
  const settings = () =>
    rows("SELECT summary_minutes, summary_enabled, last_summary_date FROM chat_settings");

  it.each([
    ["20:30", 1230, "20:30"],
    ["2030", 1230, "20:30"],
    ["730", 450, "07:30"],
    ["7", 420, "07:00"],
    ["2359", 1439, "23:59"],
  ])("sets a later time today from %s", async (input, minutes, shown) => {
    const { send, telegram } = createBot();

    await send({ text: `/summary ${input}`, date: at("2026-12-21T04:00:00Z") });

    expect(telegram.lastText).toBe(`Daily summary set to ${shown}.`);
    expect(await settings()).toEqual([
      { summary_minutes: minutes, summary_enabled: 1, last_summary_date: null },
    ]);
  });

  it("starts tomorrow when the chosen time has already passed today", async () => {
    const { send, telegram } = createBot();

    // Sent at 12:00 Stockholm time.
    await send({ text: "/summary 1130" });

    expect(telegram.lastText).toBe("Daily summary set to 11:30, starting tomorrow.");
    expect(await settings()).toMatchObject([
      { summary_minutes: 690, last_summary_date: "2026-12-21" },
    ]);
  });

  it("turns the summary off when sent alone, since it is on by default", async () => {
    const { send, telegram } = createBot();

    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary off. Send /summary to turn it back on.");
    expect(await settings()).toMatchObject([{ summary_enabled: 0 }]);
  });

  it("turns it back on when sent again, at the default time", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/summary" });

    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary on, at 21:00 (Europe/Stockholm time).");
    expect(await settings()).toMatchObject([{ summary_enabled: 1 }]);
  });

  it("keeps the chosen time across off and on", async () => {
    const { send, telegram } = createBot();
    await send({ text: "/summary 2030" });

    await send({ text: "/summary" });
    await send({ text: "/summary" });

    expect(telegram.lastText).toBe("Daily summary on, at 20:30 (Europe/Stockholm time).");
    expect(await settings()).toMatchObject([{ summary_minutes: 1230, summary_enabled: 1 }]);
  });

  it("turns the summary back on when a time is set while it is off", async () => {
    const { send } = createBot();
    await send({ text: "/summary" });

    await send({ text: "/summary 2030" });

    expect(await settings()).toMatchObject([{ summary_minutes: 1230, summary_enabled: 1 }]);
  });

  it.each(["2400", "24:00", "2060", "8pm", "20.30", "-1", "12345", "off", "on", "2030 extra"])(
    "rejects %s with the usage line and stores nothing",
    async (input) => {
      const { send, telegram } = createBot();

      await send({ text: `/summary ${input}` });

      expect(telegram.lastText).toBe(USAGE);
      expect(await settings()).toEqual([]);
    },
  );
});

describe("other commands", () => {
  it.each(["/help", "/start"])("answers %s with the help text", async (command) => {
    const { send, telegram } = createBot();

    await send({ text: command });

    expect(telegram.lastText).toContain("/undo - remove the last logged meal");
  });

  it.each(["/dance", "/"])("answers %j as an unknown command without estimating", async (text) => {
    const { send, telegram, estimator } = createBot();

    await send({ text });

    expect(telegram.lastText).toBe("Unknown command. Send /help for the list.");
    expect(estimator.estimates).toEqual([]);
  });
});
