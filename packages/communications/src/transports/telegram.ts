import {
  messageKindNames,
  telegramCredentialsSchema,
  type OutboundMessage,
  type TelegramCredentials,
} from "@ai-office/shared";

import {
  createTelegramApi,
  telegramTextLimit,
  type TelegramApi,
} from "../telegram-api.ts";
import {
  DeliveryError,
  DeliverySkippedError,
  type ConnectionTransport,
  type OutboundDelivery,
} from "./transport.ts";

// Telegram as a Connection (its PRD, FR-705, FR-712, FR-717): each message
// goes, as plain text, to the one account the Owner linked. Who that is,
// whether the Paid Feature is on, and whether a Notice is a question the
// Owner may answer by replying, is Telegram's own service's to say.

/** What a message becomes: its parts, and what a reply to one answers. */
export interface TelegramOutgoing {
  readonly parts: readonly string[];
  /** Told each sent message's id, so that a reply finds its question. */
  readonly sent?: (messageIds: readonly number[]) => Promise<void>;
}

/** What the transport asks of Telegram's service. */
export interface TelegramOutlet {
  /** The linked account's private chat; undefined while none is linked. */
  chat(connectionId: string): Promise<string | undefined>;
  /** Why nothing may be sent now, such as the feature being off. */
  refusal(): Promise<string | undefined>;
  /** A message as it is sent; undefined for the ordinary one. */
  outgoing(delivery: OutboundDelivery): Promise<TelegramOutgoing | undefined>;
}

/** An ordinary message: its Floor's name first (FR-715), then its links. */
export function telegramText(message: OutboundMessage, test: boolean): string {
  const kind = test ? "Test" : messageKindNames[message.kind];
  return [
    ...(message.floor === null ? [] : [message.floor.name]),
    message.title,
    ...(message.summary === undefined ? [] : ["", message.summary]),
    ...(test ? [] : ["", kind]),
    ...(message.githubUrl === null ? [] : [`GitHub: ${message.githubUrl}`]),
    `AI Office: ${message.aiOfficeUrl}`,
  ]
    .join("\n")
    .slice(0, telegramTextLimit);
}

export function telegramTransport(
  options: {
    readonly api?: TelegramApi;
    readonly outlet?: TelegramOutlet;
  } = {},
): ConnectionTransport<TelegramCredentials> {
  const api = options.api ?? createTelegramApi();
  const { outlet } = options;
  return {
    credentials: telegramCredentialsSchema,

    describe({ botToken }) {
      // The number before the colon names the bot, and is no secret.
      return { hint: `bot ${botToken.split(":")[0] ?? ""}`, settings: {} };
    },

    details() {
      return ["Telegram"];
    },

    async send(delivery, { credentials: { botToken } }) {
      if (!delivery.test) {
        const refused = await outlet?.refusal();
        if (refused !== undefined) {
          throw new DeliverySkippedError(refused);
        }
      }
      const chat = await outlet?.chat(delivery.connectionId);
      if (delivery.test) {
        // A test says whether the token works, linked or not (FR-705).
        const bot = await api.me(botToken);
        if (chat === undefined) {
          throw new DeliveryError(
            `The token works, for the bot @${bot.username}. No account is linked yet, so nothing was sent.`,
          );
        }
      }
      if (chat === undefined) {
        throw new DeliverySkippedError("No Telegram account is linked.");
      }
      const outgoing = (await outlet?.outgoing(delivery)) ?? {
        parts: [telegramText(delivery.message, delivery.test)],
      };
      const ids: number[] = [];
      for (const part of outgoing.parts) {
        ids.push(await api.send(botToken, chat, part));
      }
      await outgoing.sent?.(ids);
      return {};
    },
  };
}
