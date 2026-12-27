import { parseCommand, parseMealNumber } from "./commands";
import * as store from "./db";
import { helpText } from "./format";
import type { Deps } from "./handler";
import { createKey, hashKey, secretsMatch } from "./secret";
import type { TelegramMessage } from "./telegram";

// Wrong passwords one person may send within the window before the bot stops checking them.
const MAX_TRIES = 5;
const TRY_WINDOW_SECONDS = 60 * 60;

const ASK_PASSWORD = "This bot is private. Send the password to use it.";
const WRONG_PASSWORD = "That password isn't right.";
const TOO_MANY_TRIES = `${WRONG_PASSWORD} Try again in an hour.`;
const NO_USERS = "Nobody else uses the bot.";
// Telegram sends these itself or suggests them, so they are never a guess at the password.
const GREETINGS = ["start", "help"];
const REMOVE_USAGE = "Usage: /remove 2 removes number 2 in /users.";

/** Whether a message is from the owner, who needs no password. */
export function isOwner(message: TelegramMessage, deps: Deps): boolean {
  return message.from?.id === deps.config.allowedUserId;
}

/** Case and outer spaces are ignored, because phone keyboards capitalise and add them. */
const tidy = (password: string) => password.trim().toLowerCase();

/**
 * Handle a private message from someone who may not use the bot yet: let them in if it is the
 * password. Without a configured password the bot stays silent.
 *
 * @param message The message.
 * @param updateId Telegram update id, so that a repeated delivery is not a second try.
 * @param deps Database, Telegram client and config.
 */
export async function handleGuest(
  message: TelegramMessage,
  updateId: number,
  deps: Deps,
): Promise<void> {
  const { db, telegram, config } = deps;
  const password = tidy(config.accessPassword);
  const { from, text } = message;
  if (!password || !from || !text) return;
  const now = Math.floor((deps.now ?? Date.now)() / 1000);
  if (!(await store.claimUpdate(db, updateId, now))) return;

  // Any other command is taken as a try, because the password may start with a slash.
  const command = parseCommand(text);
  if (command && GREETINGS.includes(command.name)) {
    await telegram.sendMessage(from.id, ASK_PASSWORD);
    return;
  }
  // Counted before it is checked, so that sending many at once gives no extra tries.
  const tries = await store.countJoinAttempt(db, from.id, now, TRY_WINDOW_SECONDS);
  if (tries > MAX_TRIES) return;
  if (!(await secretsMatch(tidy(text), password))) {
    // Someone sending a command most likely does not know yet that a password is needed.
    const answer = command ? ASK_PASSWORD : WRONG_PASSWORD;
    await telegram.sendMessage(from.id, tries === MAX_TRIES ? TOO_MANY_TRIES : answer);
    return;
  }

  const name = displayName(from);
  await store.addMember(db, from.id, name, now);
  // The owner is told first, so that a welcome that cannot be sent does not keep it from them.
  if (config.allowedUserId > 0) {
    // They are in whether or not the owner can be told.
    await telegram
      .sendMessage(
        config.allowedUserId,
        `${labelled(name, from.id)} joined with the password. /users lists everyone.`,
      )
      .catch((error: unknown) => console.error("Telling the owner about a new user failed", error));
  }
  await sendWelcome(from.id, deps);
}

async function sendWelcome(userId: number, deps: Deps): Promise<void> {
  await deps.telegram.sendMessage(userId, `You're in.\n\n${helpText(true)}`, { html: true });
}

/**
 * Welcome someone who already has access and sends the password again, as they do when the
 * first welcome never arrived. Otherwise it would be estimated as a meal.
 *
 * @returns False if the message is not the password.
 */
export async function welcomeAgain(message: TelegramMessage, deps: Deps): Promise<boolean> {
  const password = tidy(deps.config.accessPassword);
  if (!password || !message.text) return false;
  if (!(await secretsMatch(tidy(message.text), password))) return false;
  await sendWelcome(message.chat.id, deps);
  return true;
}

/** People choose their own names, so only the id tells two of them apart for certain. */
const labelled = (name: string, userId: number) => `${name}, ID ${userId}`;

const memberLines = (members: store.MemberRow[]) =>
  members.map((member, i) => `${i + 1}. ${labelled(member.name, member.user_id)}`);

function displayName({ first_name, username }: NonNullable<TelegramMessage["from"]>): string {
  const first = first_name?.replace(/\s+/g, " ").trim();
  const handle = username ? `@${username}` : "";
  if (first && handle) return `${first} (${handle})`;
  return first || handle || "No name";
}

/**
 * Handle a command that only the owner has.
 *
 * @returns False if the command is not one of them.
 */
export async function handleOwnerCommand(
  command: ReturnType<typeof parseCommand>,
  message: TelegramMessage,
  deps: Deps,
): Promise<boolean> {
  const { db, telegram, config } = deps;
  const send = (text: string) => telegram.sendMessage(message.chat.id, text);

  switch (command?.name) {
    case "users": {
      const members = await store.listMembers(db);
      const joining = config.accessPassword.trim()
        ? "Anyone you give the password to can join."
        : "Nobody can join, because no ACCESS_PASSWORD is set.";
      await send(
        members.length === 0
          ? `${NO_USERS} ${joining}`
          : [...memberLines(members), "", "/remove 1 removes number 1."].join("\n"),
      );
      return true;
    }
    case "remove": {
      const number = parseMealNumber(command.args.join(" "));
      if (number === null) {
        await send(REMOVE_USAGE);
        return true;
      }
      const member = (await store.listMembers(db))[number - 1];
      if (!member) {
        await send(`No user number ${number}. Send /users for the list.`);
        return true;
      }
      await store.removeMember(db, member.user_id);
      const remaining = await store.listMembers(db);
      // The list is shown again, because the people after this one have moved up.
      await send(
        [
          `Removed ${labelled(member.name, member.user_id)}. They can rejoin with the password, so change ACCESS_PASSWORD to keep them out.`,
          "",
          ...(remaining.length === 0 ? [NO_USERS] : ["The list is now:", ...memberLines(remaining)]),
        ].join("\n"),
      );
      return true;
    }
    case "key": {
      const key = createKey();
      await store.setLogKey(db, message.chat.id, await hashKey(key), message.date);
      await telegram.sendMessage(
        message.chat.id,
        [
          `Your key: <code>${key}</code>`,
          "",
          "A shortcut on your phone can log your saved meals with it, and nothing else. Any key from before has stopped working. If someone else gets this one, send /key again.",
        ].join("\n"),
        { html: true },
      );
      return true;
    }
    default:
      return false;
  }
}
