export interface TelegramPhotoSize {
  file_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: { id: number; first_name?: string; username?: string };
  chat: { id: number; type: string };
  /** Unix seconds. */
  date: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: { file_id: string; mime_type?: string; file_size?: number };
  reply_to_message?: TelegramMessage;
  /** Shared by the messages of photos or files that were sent together. */
  media_group_id?: string;
  /** Unix seconds of the last edit, on an edited message. */
  edit_date?: number;
  voice?: object;
  audio?: object;
  video?: object;
  video_note?: object;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  /** Only sent if the webhook was registered for it. */
  edited_message?: TelegramMessage;
}

export interface TelegramApi {
  sendMessage(
    chatId: number,
    text: string,
    opts?: { replyToMessageId?: number; html?: boolean },
  ): Promise<{ message_id: number }>;
  /** Send a text file, with a plain text caption under it. */
  sendDocument(
    chatId: number,
    file: { name: string; content: string; mediaType: string },
    caption: string,
  ): Promise<void>;
  sendChatAction(chatId: number, action: "typing"): Promise<void>;
  downloadFile(fileId: string): Promise<{ bytes: ArrayBuffer; mediaType: string }>;
}

interface ApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

const MAX_MESSAGE_LENGTH = 4096;

const MEDIA_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * Create a Telegram Bot API client.
 *
 * @param botToken Bot token from BotFather.
 * @returns The client. Its methods throw Error on network or API failure; the
 *   messages never contain the token or request URL.
 */
export function createTelegramApi(botToken: string): TelegramApi {
  async function call<T>(method: string, body: object): Promise<T> {
    let data: ApiResponse<T>;
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: "POST",
        // A form sets its own content type, which holds the boundary between its parts.
        ...(body instanceof FormData
          ? { body }
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      data = await response.json<ApiResponse<T>>();
    } catch {
      // The underlying error is dropped because it can quote the URL, which holds the token.
      throw new Error(`Telegram ${method} failed: request or response error`);
    }
    if (!data.ok || data.result === undefined) {
      throw new Error(`Telegram ${method} failed: ${data.error_code} ${data.description}`);
    }
    return data.result;
  }

  return {
    sendMessage(chatId, text, opts) {
      return call<{ message_id: number }>("sendMessage", {
        chat_id: chatId,
        text:
          text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : text,
        // Plain text unless asked: model and user text is never escaped for HTML.
        parse_mode: opts?.html ? "HTML" : undefined,
        reply_parameters:
          opts?.replyToMessageId === undefined
            ? undefined
            : { message_id: opts.replyToMessageId, allow_sending_without_reply: true },
      });
    },

    async sendDocument(chatId, file, caption) {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append("caption", caption);
      form.append("document", new Blob([file.content], { type: file.mediaType }), file.name);
      await call<object>("sendDocument", form);
    },

    async sendChatAction(chatId, action) {
      await call<boolean>("sendChatAction", { chat_id: chatId, action });
    },

    async downloadFile(fileId) {
      const { file_path } = await call<{ file_path?: string }>("getFile", { file_id: fileId });
      if (!file_path) throw new Error("Telegram getFile returned no file_path");

      let response: Response;
      let bytes: ArrayBuffer;
      try {
        response = await fetch(`https://api.telegram.org/file/bot${botToken}/${file_path}`);
        bytes = await response.arrayBuffer();
      } catch {
        throw new Error("Telegram file download failed: request error");
      }
      if (!response.ok) throw new Error(`Telegram file download failed: ${response.status}`);

      const extension = file_path.split(".").pop()?.toLowerCase() ?? "";
      return { bytes, mediaType: MEDIA_TYPES[extension] ?? "image/jpeg" };
    },
  };
}
