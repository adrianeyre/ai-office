import {
  DeliveryError,
  retryAfterMs,
  unreachable,
} from "./transports/transport.ts";

// Telegram's Bot API (Telegram PRD, FR-705, FR-709): the four calls AI
// Office makes of it. The bot's token is part of each address, so no
// address is ever logged or put in an error, and nothing Telegram sends
// back in one is repeated. AI Office asks Telegram for messages and opens
// no address of its own.

/** Telegram's own limit is 4096; the rest is room for a heading. */
export const telegramTextLimit = 4000;

export interface TelegramBot {
  readonly id: string;
  readonly username: string;
}

/** Who wrote a message, as Telegram says: only `id` is ever believed. */
export interface TelegramSender {
  readonly id: string;
  readonly isBot: boolean;
  readonly name: string;
}

/** One message Telegram holds for the bot. */
export interface TelegramUpdate {
  readonly updateId: number;
  /** Null when the update is not a message, or cannot be read. */
  readonly message: {
    readonly from: TelegramSender | null;
    readonly chatId: string;
    readonly privateChat: boolean;
    /** When it was sent. */
    readonly sentAt: Date;
    /** Its text; null for a voice note, a picture, a file and the like. */
    readonly text: string | null;
    /** The bot's own message it replies to, if it replies to one. */
    readonly replyTo: number | null;
    /** Whether somebody else's words were passed on. */
    readonly forwarded: boolean;
  } | null;
}

export interface TelegramApi {
  /** The bot the token is for. */
  me(token: string): Promise<TelegramBot>;
  /** Sends plain text to a chat; resolves with the message's id. */
  send(token: string, chatId: string, text: string): Promise<number>;
  /**
   * The messages from `from` on, waiting up to `waitSeconds` for one. What
   * comes before `from` is never sent again.
   */
  updates(
    token: string,
    from: number,
    waitSeconds: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]>;
}

export interface TelegramApiOptions {
  /** Telegram's API; a test's fake Telegram in tests. */
  readonly apiUrl?: string;
  /** How long one request may take, beyond what it was asked to wait. */
  readonly timeoutMs?: number;
}

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";
/** A Telegram id, which may be longer than 32 bits, as text. */
const idOf = (value: unknown): string | undefined =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : undefined;

function senderOf(value: unknown): TelegramSender | null {
  const from = recordOf(value);
  const id = idOf(from["id"]);
  if (id === undefined) {
    return null;
  }
  const username = textOf(from["username"]);
  const name = [textOf(from["first_name"]), textOf(from["last_name"])]
    .filter((part) => part !== "")
    .join(" ");
  return {
    id,
    isBot: from["is_bot"] === true,
    // Shown to the Owner to recognise, on one line and never long.
    name:
      [name, username === "" ? "" : `(@${username})`]
        .filter((part) => part !== "")
        .join(" ")
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
        .trim()
        .slice(0, 100) || "No name",
  };
}

/** An update as Telegram sends it, read with nothing taken on trust. */
export function readTelegramUpdate(value: unknown): TelegramUpdate | undefined {
  const update = recordOf(value);
  const updateId = update["update_id"];
  if (typeof updateId !== "number" || !Number.isSafeInteger(updateId)) {
    return undefined;
  }
  const message = recordOf(update["message"]);
  const chat = recordOf(message["chat"]);
  const chatId = idOf(chat["id"]);
  const date = message["date"];
  if (chatId === undefined || typeof date !== "number") {
    return { updateId, message: null };
  }
  const replied = recordOf(message["reply_to_message"])["message_id"];
  const text = message["text"];
  return {
    updateId,
    message: {
      from: senderOf(message["from"]),
      chatId,
      privateChat: chat["type"] === "private",
      sentAt: new Date(date * 1000),
      text: typeof text === "string" ? text.slice(0, 4096) : null,
      replyTo: typeof replied === "number" ? replied : null,
      // Another's words, or a bot's: `forward_*` is the older form.
      forwarded:
        message["forward_origin"] !== undefined ||
        message["forward_from"] !== undefined ||
        message["forward_sender_name"] !== undefined ||
        message["forward_date"] !== undefined ||
        message["via_bot"] !== undefined,
    },
  };
}

export function createTelegramApi(
  options: TelegramApiOptions = {},
): TelegramApi {
  const apiUrl = (options.apiUrl ?? "https://api.telegram.org").replace(
    /\/+$/,
    "",
  );
  const timeoutMs = options.timeoutMs ?? 10_000;

  const call = async (
    token: string,
    method: string,
    body: Record<string, unknown>,
    waitMs = 0,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs + waitMs);
    let response: Response;
    try {
      response = await fetch(`${apiUrl}/bot${token}/${method}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "AI-Office",
        },
        body: JSON.stringify(body),
        redirect: "manual",
        signal:
          signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
      });
    } catch (error) {
      throw unreachable("Telegram", error);
    }
    const answer = recordOf(await response.json().catch(() => ({})));
    if (response.ok && answer["ok"] === true) {
      return answer["result"];
    }
    const status = response.status;
    if (status === 401 || status === 404) {
      // Telegram answers 404 to a token of a shape it does not know.
      throw new DeliveryError(
        `Telegram refused the bot's token (${String(status)}).`,
      );
    }
    if (status === 403) {
      throw new DeliveryError(
        "Telegram refused the message (403): the bot was blocked, or its chat was never opened.",
      );
    }
    if (status === 409) {
      throw new DeliveryError(
        "Something else is collecting this bot's messages (409): use a bot of AI Office's own, without a webhook.",
      );
    }
    if (status === 429) {
      const seconds = recordOf(answer["parameters"])["retry_after"];
      const wait =
        typeof seconds === "number"
          ? seconds * 1000
          : retryAfterMs(response.headers.get("retry-after"));
      throw new DeliveryError(
        "Telegram asked AI Office to wait (429).",
        wait === undefined ? {} : { retryAfterMs: wait },
      );
    }
    throw new DeliveryError(
      status >= 500
        ? `Telegram answered ${String(status)}.`
        : `Telegram refused the request (${String(status)}).`,
    );
  };

  return {
    async me(token) {
      const bot = recordOf(await call(token, "getMe", {}));
      const id = idOf(bot["id"]);
      if (id === undefined) {
        throw new DeliveryError("Telegram did not say which bot it is.");
      }
      return { id, username: textOf(bot["username"]).slice(0, 64) };
    },
    async send(token, chatId, text) {
      const sent = recordOf(
        await call(token, "sendMessage", {
          chat_id: Number(chatId),
          text,
          // Plain text: nothing in it is read as a format or a preview.
          link_preview_options: { is_disabled: true },
        }),
      );
      const id = sent["message_id"];
      return typeof id === "number" ? id : 0;
    },
    async updates(token, from, waitSeconds, signal) {
      const answer = await call(
        token,
        "getUpdates",
        {
          offset: from,
          limit: 50,
          timeout: waitSeconds,
          allowed_updates: ["message"],
        },
        waitSeconds * 1000,
        signal,
      );
      return (Array.isArray(answer) ? answer : []).flatMap((value) => {
        const update = readTelegramUpdate(value);
        return update === undefined ? [] : [update];
      });
    },
  };
}
