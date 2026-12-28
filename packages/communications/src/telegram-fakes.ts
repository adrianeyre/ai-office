import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// A fake Telegram for tests: one bot, whose messages the test writes as
// anyone it likes, and everything the bot sends, kept. It answers as
// Telegram does: an update is given again until a later one is asked for.

export const fakeBotToken = `123456789:AA${"fakeTelegramToken".repeat(2).slice(0, 33)}`;

export interface FakeSender {
  readonly id: number;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly username?: string;
  readonly is_bot?: boolean;
}

export interface FakeTelegram {
  readonly url: string;
  /** What the bot sent, oldest first. */
  readonly sent: {
    readonly messageId: number;
    readonly chatId: number;
    readonly text: string;
  }[];
  /** Every request's method, such as `getUpdates`. */
  readonly calls: string[];
  /** Somebody writes to the bot; resolves with the update's number. */
  writes(
    from: FakeSender,
    text: string | undefined,
    more?: {
      readonly chat?: { readonly id: number; readonly type: string };
      readonly at?: Date;
      readonly replyTo?: number;
      readonly extra?: Record<string, unknown>;
    },
  ): number;
  /** Gives everything again from the start, as after a lost answer. */
  repeat(): void;
  /** Answers the next request with this instead. */
  failNext(status: number, body?: Record<string, unknown>): void;
  readonly close: () => Promise<void>;
}

export async function serveFakeTelegram(
  options: { readonly now?: () => Date } = {},
): Promise<FakeTelegram> {
  const now = options.now ?? (() => new Date());
  const sent: FakeTelegram["sent"] = [];
  const calls: string[] = [];
  let updates: { readonly update_id: number }[] = [];
  let all: { readonly update_id: number }[] = [];
  let nextUpdate = 1000;
  let nextMessage = 1;
  let failure:
    | { readonly status: number; readonly body: Record<string, unknown> }
    | undefined;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}",
      ) as Record<string, unknown>;
      const [, token, method = ""] =
        /^\/bot([^/]+)\/(\w+)$/.exec(request.url ?? "") ?? [];
      const answer = (status: number, value: Record<string, unknown>) => {
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(value));
      };
      calls.push(method);
      if (token !== fakeBotToken) {
        answer(401, { ok: false, description: `Unauthorized ${token ?? ""}` });
        return;
      }
      if (failure !== undefined) {
        const { status, body: said } = failure;
        failure = undefined;
        answer(status, { ok: false, ...said });
        return;
      }
      switch (method) {
        case "getMe":
          answer(200, {
            ok: true,
            result: { id: 123456789, is_bot: true, username: "office_bot" },
          });
          return;
        case "sendMessage": {
          const messageId = nextMessage;
          nextMessage += 1;
          sent.push({
            messageId,
            chatId: Number(body["chat_id"]),
            text: String(body["text"]),
          });
          answer(200, { ok: true, result: { message_id: messageId } });
          return;
        }
        case "getUpdates": {
          const from = Number(body["offset"] ?? 0);
          updates = updates.filter(({ update_id }) => update_id >= from);
          answer(200, { ok: true, result: updates });
          return;
        }
        default:
          answer(404, { ok: false });
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    sent,
    calls,
    writes(from, text, more = {}) {
      const update = {
        update_id: nextUpdate,
        message: {
          message_id: nextMessage,
          from: { is_bot: false, ...from },
          chat: more.chat ?? { id: from.id, type: "private" },
          date: Math.floor((more.at ?? now()).getTime() / 1000),
          ...(text === undefined ? { voice: { file_id: "x" } } : { text }),
          ...(more.replyTo === undefined
            ? {}
            : { reply_to_message: { message_id: more.replyTo } }),
          ...more.extra,
        },
      };
      nextUpdate += 1;
      nextMessage += 1;
      updates.push(update);
      all = [...all, update];
      return update.update_id;
    },
    repeat() {
      updates = [...all];
    },
    failNext(status, body = {}) {
      failure = { status, body };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
