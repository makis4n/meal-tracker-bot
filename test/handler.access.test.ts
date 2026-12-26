import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { addMember, claimUpdate } from "../src/db";
import { handleUpdate } from "../src/handler";
import { createBot, estimateOf, meals, NOTHING_STORED, OWNER, rowCounts, rows } from "./helpers";

const FRIEND = 777;
const PASSWORD = "kimchi-waffle-42";
const ASK = "This bot is private. Send the password to use it.";
const WRONG = "That password isn't right.";

const from = (id: number, first_name?: string, username?: string) => ({
  from: { id, first_name, username },
  chat: { id, type: "private" },
});
const friend = from(FRIEND, "Anna", "anna_k");

/** A bot with a password, and a clock that the test moves. */
function createOpenBot(password = PASSWORD) {
  const clock = { ms: Date.parse("2026-12-21T11:00:00Z") };
  const bot = createBot(() => clock.ms);
  bot.deps.config.accessPassword = password;
  const sentTo = (id: number) =>
    bot.telegram.sent.filter((m) => m.chatId === id).map((m) => m.text);
  return { ...bot, clock, sentTo };
}

const members = () => rows("SELECT user_id, name FROM members ORDER BY user_id");

describe("joining with the password", () => {
  it.each(["/start", "/help", "/start now", "/today"])("asks for the password on %s", async (text) => {
    const { send, sentTo } = createOpenBot();

    await send({ ...friend, text });

    expect(sentTo(FRIEND)).toEqual([ASK]);
    expect(await members()).toEqual([]);
  });

  it("lets in whoever sends it, shows the help and tells the owner", async () => {
    const { send, sentTo, telegram } = createOpenBot();

    await send({ ...friend, text: PASSWORD });

    expect(await members()).toEqual([{ user_id: FRIEND, name: "Anna (@anna_k)" }]);
    expect(sentTo(FRIEND)).toHaveLength(1);
    expect(sentTo(FRIEND)[0]).toMatch(/^You're in\.\n\nNew here\? Send \/targets first .+\n\n<b>Log a meal<\/b>/);
    expect(sentTo(FRIEND)[0]).not.toContain("/users");
    expect(telegram.sent.find((m) => m.chatId === FRIEND)?.html).toBe(true);
    expect(sentTo(OWNER)).toEqual([
      "Anna (@anna_k), ID 777 joined with the password. /users lists everyone.",
    ]);
  });

  it("ignores the capital and the space that phone keyboards add", async () => {
    const { send } = createOpenBot();

    await send({ ...friend, text: "Kimchi-waffle-42 " });

    expect(await members()).toHaveLength(1);
  });

  it.each([
    ["a first name only", from(FRIEND, "Anna"), "Anna"],
    ["a username only", from(FRIEND, undefined, "anna_k"), "@anna_k"],
    ["no name", from(FRIEND), "No name"],
    ["line breaks in the name", from(FRIEND, "An\nna"), "An na"],
  ])("names someone with %s", async (_label, who, name) => {
    const { send } = createOpenBot();

    await send({ ...who, text: PASSWORD });

    expect(await members()).toEqual([{ user_id: FRIEND, name }]);
  });

  it("still lets them in when the owner cannot be told", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, telegram } = createOpenBot();
    const original = telegram.sendMessage.bind(telegram);
    telegram.sendMessage = async (chatId, ...rest) => {
      if (chatId === OWNER) throw new Error("blocked");
      return original(chatId, ...rest);
    };

    await send({ ...friend, text: PASSWORD });

    expect(await members()).toHaveLength(1);
  });

  it("tells the owner even when the friend's welcome cannot be sent, and welcomes them later", async () => {
    const { send, sentTo, telegram, estimator } = createOpenBot();
    const original = telegram.sendMessage.bind(telegram);
    telegram.sendMessage = async (chatId, ...rest) => {
      if (chatId === FRIEND) throw new Error("too many requests");
      return original(chatId, ...rest);
    };
    await expect(send({ ...friend, text: PASSWORD })).rejects.toThrow("too many requests");
    expect(await members()).toHaveLength(1);
    expect(sentTo(OWNER)).toHaveLength(1);

    telegram.sendMessage = original;
    await send({ ...friend, text: PASSWORD });

    expect(sentTo(FRIEND)).toHaveLength(1);
    expect(sentTo(FRIEND)[0]).toMatch(/^You're in\./);
    expect(sentTo(OWNER)).toHaveLength(1);
    expect(estimator.estimates).toEqual([]);
  });

  it.each(["/kimchi-42", "//kimchi", "/today"])("accepts %s as the password", async (password) => {
    const { send, sentTo } = createOpenBot(password);

    await send({ ...friend, text: "/start" });
    expect(sentTo(FRIEND)).toEqual([ASK]);
    await send({ ...friend, text: password });

    expect(await members()).toHaveLength(1);
  });

  it("counts other commands as tries, so a password with a slash cannot be guessed freely", async () => {
    const { send, sentTo } = createOpenBot("/kimchi-42");

    for (let i = 0; i < 5; i++) await send({ ...friend, text: `/guess${i}` });
    await send({ ...friend, text: "/kimchi-42" });

    expect(sentTo(FRIEND)).toHaveLength(5);
    expect(await members()).toEqual([]);
  });

  it("does not let in a wrong password, or use the model for it", async () => {
    const { send, sentTo, estimator } = createOpenBot();

    await send({ ...friend, text: "a burger" });

    expect(sentTo(FRIEND)).toEqual([WRONG]);
    expect(await members()).toEqual([]);
    expect(estimator.estimates).toEqual([]);
  });

  it.each([
    ["a photo", { photo: [{ file_id: "p", width: 1, height: 1 }], caption: PASSWORD }],
    ["the password in a group", { text: PASSWORD, chat: { id: -100, type: "group" } }],
    ["the password with no sender", { text: PASSWORD, from: undefined }],
  ])("ignores %s", async (_label, fields) => {
    const { send, telegram } = createOpenBot();

    await send({ ...friend, ...fields });

    expect(telegram.sent).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });

  it.each(["", "  "])("stays silent and closed when the password is %j", async (password) => {
    const { send, telegram } = createOpenBot(password);

    await send({ ...friend, text: "/start" });
    await send({ ...friend, text: password });
    await send({ ...friend, text: "hello" });

    expect(telegram.sent).toEqual([]);
    expect(await rowCounts()).toEqual(NOTHING_STORED);
  });
});

describe("guessing the password", () => {
  it("stops after five wrong tries, even for the right one, until an hour has passed", async () => {
    const { send, sentTo, clock } = createOpenBot();

    for (let i = 0; i < 5; i++) await send({ ...friend, text: `guess ${i}` });
    expect(sentTo(FRIEND)).toEqual([
      WRONG,
      WRONG,
      WRONG,
      WRONG,
      `${WRONG} Try again in an hour.`,
    ]);

    clock.ms += 59 * 60 * 1000;
    await send({ ...friend, text: PASSWORD });
    expect(sentTo(FRIEND)).toHaveLength(5);
    expect(await members()).toEqual([]);

    clock.ms += 60 * 1000;
    await send({ ...friend, text: PASSWORD });
    expect(await members()).toHaveLength(1);
    expect(await rows("SELECT * FROM join_attempts")).toEqual([]);
  });

  it("does not check more than five of many sent at once", async () => {
    const { send, sentTo } = createOpenBot();

    await Promise.all(Array.from({ length: 12 }, (_, i) => send({ ...friend, text: `g${i}` })));

    expect(sentTo(FRIEND)).toHaveLength(5);
  });

  it("counts each person separately", async () => {
    const { send } = createOpenBot();

    for (let i = 0; i < 6; i++) await send({ ...from(888), text: `guess ${i}` });
    await send({ ...friend, text: PASSWORD });

    expect(await members()).toMatchObject([{ user_id: FRIEND }]);
  });

  it("does not count a repeated delivery", async () => {
    const { deps, telegram } = createOpenBot();
    await claimUpdate(env.DB, 50, 0);

    await handleUpdate(
      { update_id: 50, message: { message_id: 1, date: 0, ...friend, text: "guess" } },
      deps,
    );

    expect(telegram.sent).toEqual([]);
    expect(await rows("SELECT * FROM join_attempts")).toEqual([]);
  });
});

describe("a friend who is in", () => {
  it("logs meals that stay apart from the owner's", async () => {
    const { send, sentTo, estimator } = createOpenBot();
    await addMember(env.DB, FRIEND, "Anna", 0);
    estimator.willReturn(estimateOf("Soup", 300, 10), estimateOf("Steak", 700, 60));

    await send({ ...friend, text: "soup" });
    await send({ text: "steak" });
    await send({ ...friend, text: "/today" });
    await send({ text: "/today" });

    expect(await meals()).toMatchObject([
      { chat_id: FRIEND, description: "Soup" },
      { chat_id: OWNER, description: "Steak" },
    ]);
    expect(sentTo(FRIEND).at(-1)).toContain("Today: 300 kcal");
    expect(sentTo(FRIEND).at(-1)).not.toContain("Steak");
    expect(sentTo(OWNER).at(-1)).toContain("Today: 700 kcal");
    expect(sentTo(OWNER).at(-1)).not.toContain("Soup");
  });

  it("keeps access when the password is taken away", async () => {
    const { send, sentTo } = createOpenBot("");
    await addMember(env.DB, FRIEND, "Anna", 0);

    await send({ ...friend, text: "/meals" });

    expect(sentTo(FRIEND)).toHaveLength(1);
  });

  it.each(["/users", "/remove 1"])("cannot use %s", async (text) => {
    const { send, sentTo } = createOpenBot();
    await addMember(env.DB, FRIEND, "Anna", 0);

    await send({ ...friend, text });

    expect(sentTo(FRIEND)).toEqual(["Unknown command. Send /help for the list."]);
    expect(await members()).toHaveLength(1);
  });
});

describe("the owner's commands", () => {
  it("are left out of the help, which is the same for everyone", async () => {
    const { send, sentTo } = createOpenBot();
    await addMember(env.DB, FRIEND, "Anna", 0);

    await send({ text: "/help" });
    await send({ ...friend, text: "/help" });

    expect(sentTo(OWNER)[0]).not.toMatch(/Friends|\/users|\/remove/);
    expect(sentTo(FRIEND)).toEqual(sentTo(OWNER));
  });

  it.each([
    [PASSWORD, "Nobody else uses the bot. Anyone you give the password to can join."],
    ["", "Nobody else uses the bot. Nobody can join, because no ACCESS_PASSWORD is set."],
  ])("/users says who can join when nobody has (password %j)", async (password, text) => {
    const { send, telegram } = createOpenBot(password);

    await send({ text: "/users" });

    expect(telegram.lastText).toBe(text);
  });

  it("/remove takes away access but keeps the meals", async () => {
    const { send, sentTo, telegram, estimator } = createOpenBot();
    await addMember(env.DB, 888, "Bo", 1);
    await addMember(env.DB, FRIEND, "Anna", 2);
    estimator.willReturn(estimateOf("Soup", 300, 10));
    await send({ ...friend, text: "soup" });

    await send({ text: "/users" });
    expect(telegram.lastText).toBe("1. Bo, ID 888\n2. Anna, ID 777\n\n/remove 1 removes number 1.");
    await send({ text: "/remove 2" });
    expect(telegram.lastText).toBe(
      "Removed Anna, ID 777. They can rejoin with the password, so change ACCESS_PASSWORD to keep them out.\n\nThe list is now:\n1. Bo, ID 888",
    );
    await send({ ...friend, text: "/today" });

    expect(await members()).toEqual([{ user_id: 888, name: "Bo" }]);
    expect(sentTo(FRIEND).at(-1)).toBe(ASK);
    expect(await meals()).toHaveLength(1);
  });

  it("/remove says so when nobody is left", async () => {
    const { send, telegram } = createOpenBot();
    await addMember(env.DB, FRIEND, "Anna", 0);

    await send({ text: "/remove 1" });

    expect(telegram.lastText).toMatch(/\n\nNobody else uses the bot\.$/);
  });

  it("tells apart two people with the same name", async () => {
    const { send, sentTo } = createOpenBot();

    await send({ ...friend, text: PASSWORD });
    await send({ ...from(888, "Anna (@anna_k)"), text: PASSWORD });
    await send({ text: "/users" });

    expect(new Set(sentTo(OWNER).slice(0, 2)).size).toBe(2);
    expect(sentTo(OWNER).at(-1)).toContain("1. Anna (@anna_k), ID 777\n2. Anna (@anna_k), ID 888");
  });

  it.each([
    ["/remove", "Usage: /remove 2 removes number 2 in /users."],
    ["/remove anna", "Usage: /remove 2 removes number 2 in /users."],
    ["/remove 2", "No user number 2. Send /users for the list."],
  ])("%s removes nobody", async (text, answer) => {
    const { send, telegram } = createOpenBot();
    await addMember(env.DB, FRIEND, "Anna", 0);

    await send({ text });

    expect(telegram.lastText).toBe(answer);
    expect(await members()).toHaveLength(1);
  });
});
