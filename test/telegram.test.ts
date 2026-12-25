import { describe, expect, it } from "vitest";
import { createTelegramApi } from "../src/telegram";
import { stubFetch } from "./network";

const TOKEN = "123456:dummy-token";
const api = createTelegramApi(TOKEN);
const API = `https://api.telegram.org/bot${TOKEN}`;
const FILES = `https://api.telegram.org/file/bot${TOKEN}`;

const sendOk = (url: string) =>
  url === `${API}/sendMessage`
    ? Response.json({ ok: true, result: { message_id: 7 } })
    : undefined;

/** The message of the error a promise rejects with. */
async function errorOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: Error) => error,
  );
}

describe("errors", () => {
  it("reports the method, code and description of an API failure without the token", async () => {
    stubFetch(() =>
      Response.json({ ok: false, error_code: 403, description: "Forbidden: blocked" }),
    );

    const error = await errorOf(api.sendMessage(1, "hi"));

    expect(error.message).toBe("Telegram sendMessage failed: 403 Forbidden: blocked");
    expect(error.message).not.toContain(TOKEN);
  });

  it("drops the underlying fetch error, which can quote the token", async () => {
    stubFetch((url) => {
      throw new TypeError(`Network error fetching ${url}`);
    });

    const error = await errorOf(api.sendMessage(1, "hi"));

    expect(error.message).toContain("sendMessage");
    expect(`${error.message} ${error.stack} ${String(error.cause)}`).not.toContain(TOKEN);
  });

  it("reports a failed file download without the token", async () => {
    stubFetch((url) =>
      url === `${API}/getFile`
        ? Response.json({ ok: true, result: { file_path: "photos/a.jpg" } })
        : new Response("gone", { status: 404 }),
    );

    const error = await errorOf(api.downloadFile("f1"));

    expect(error.message).toBe("Telegram file download failed: 404");
  });
});

describe("sendMessage", () => {
  it("sends a 4096 character text unchanged", async () => {
    const calls = stubFetch(sendOk);

    await api.sendMessage(1, "a".repeat(4096));

    expect(calls[0]?.body).toEqual({ chat_id: 1, text: "a".repeat(4096) });
  });

  it("truncates a longer text to 4096 characters ending in an ellipsis", async () => {
    const calls = stubFetch(sendOk);

    await api.sendMessage(1, "a".repeat(4097));

    expect(calls[0]?.body).toEqual({ chat_id: 1, text: `${"a".repeat(4095)}…` });
  });

  it("sends reply_parameters when replying and returns the new message id", async () => {
    const calls = stubFetch(sendOk);

    const sent = await api.sendMessage(1, "hi", { replyToMessageId: 55 });

    expect(sent.message_id).toBe(7);
    expect(calls[0]?.body).toEqual({
      chat_id: 1,
      text: "hi",
      reply_parameters: { message_id: 55, allow_sending_without_reply: true },
    });
  });
});

describe("sendMessage formatting", () => {
  it("asks for HTML only when told to", async () => {
    const calls = stubFetch(sendOk);

    await api.sendMessage(1, "<b>hi</b>", { html: true });
    await api.sendMessage(1, "hi");

    expect(calls.map((call) => call.body)).toEqual([
      { chat_id: 1, text: "<b>hi</b>", parse_mode: "HTML" },
      { chat_id: 1, text: "hi" },
    ]);
  });
});

describe("sendDocument", () => {
  const file = { name: "meals.csv", content: "\uFEFFMeal\r\nKöttbullar\r\n", mediaType: "text/csv" };

  it("uploads the file as a form, leaving the content type to fetch", async () => {
    const calls = stubFetch((url) =>
      url === `${API}/sendDocument`
        ? Response.json({ ok: true, result: { message_id: 7 } })
        : undefined,
    );

    await api.sendDocument(1, file, "Every meal");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.uploadHeaders).toBeNull();
    const form = calls[0]?.body as FormData;
    expect(form.get("chat_id")).toBe("1");
    expect(form.get("caption")).toBe("Every meal");
    const sent = form.get("document") as unknown as File;
    expect(sent.name).toBe("meals.csv");
    expect(sent.type).toBe("text/csv");
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(
      new TextEncoder().encode(file.content),
    );
  });

  it("reports a rejected upload without the token", async () => {
    stubFetch(() => Response.json({ ok: false, error_code: 400, description: "Bad Request" }));

    const error = await errorOf(api.sendDocument(1, file, ""));

    expect(error.message).toBe("Telegram sendDocument failed: 400 Bad Request");
  });
});

describe("downloadFile", () => {
  it.each([
    ["photos/a.jpg", "image/jpeg"],
    ["photos/a.jpeg", "image/jpeg"],
    ["documents/a.PNG", "image/png"],
    ["documents/a.webp", "image/webp"],
    ["documents/a.gif", "image/gif"],
    ["documents/a.heic", "image/jpeg"],
    ["documents/noextension", "image/jpeg"],
  ])("returns the bytes of %s as %s", async (file_path, mediaType) => {
    stubFetch((url) => {
      if (url === `${API}/getFile`) return Response.json({ ok: true, result: { file_path } });
      if (url === `${FILES}/${file_path}`) return new Response(new Uint8Array([9, 8]));
      return undefined;
    });

    const file = await api.downloadFile("f1");

    expect(file.mediaType).toBe(mediaType);
    expect([...new Uint8Array(file.bytes)]).toEqual([9, 8]);
  });
});
