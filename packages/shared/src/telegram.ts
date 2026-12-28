import { z } from "zod";

// Telegram (its PRD, FR-705 to FR-719): what the server and the web app
// share of the Linked Chat. The bot itself is a Connection
// (`connections.ts`); these are who it is linked to, and what its messages
// came to, which an event says without ever holding their text.

/** What one of the Owner's Telegram messages came to (FR-719). */
export const telegramDids = [
  "status",
  "floors",
  "floor_chosen",
  "helped",
  "asked_manager",
  "answered_question",
  "answered_round",
  "not_changed",
  "sent_to_office",
  "refused",
  "not_read",
  "too_old",
] as const;
export type TelegramDid = (typeof telegramDids)[number];

export const telegramDidText: Record<TelegramDid, string> = {
  status: "a status report was sent",
  floors: "the Floors were listed",
  floor_chosen: "a Floor was chosen",
  helped: "what it can do was sent",
  asked_manager: "the Manager was asked",
  answered_question: "a question was answered",
  answered_round: "a Grilling round was answered",
  not_changed: "nothing was changed, as the question no longer waited",
  sent_to_office:
    "nothing was changed: a link to AI Office was sent, as only it does that",
  refused:
    "it was not read by the Manager, as Telegram's limit was reached or it was off",
  not_read: "it was not acted on, as it was forwarded or was not text",
  too_old: "it was not acted on, as it was over an hour old",
};

/** The body of `GET /api/connections/:connectionId/telegram`. */
export const telegramLinkSchema = z.object({
  linked: z
    .object({ name: z.string(), since: z.iso.datetime({ offset: true }) })
    .nullable(),
  /** The account that sent the code, waiting for the Owner to confirm. */
  offered: z.object({ userId: z.string(), name: z.string() }).nullable(),
  /** When the code there is stops working; null for none. */
  codeExpiresAt: z.iso.datetime({ offset: true }).nullable(),
  /** How many messages from anyone else were dropped. */
  ignored: z.number().int().min(0),
  /** Why messages cannot be collected now; null when they can. */
  problem: z.string().nullable(),
});
export type TelegramLink = z.infer<typeof telegramLinkSchema>;

/** The body of `POST …/telegram/code`: shown once, and never again. */
export const telegramCodeSchema = z.object({
  code: z.string(),
  expiresAt: z.iso.datetime({ offset: true }),
  /** The bot to send it to, without its `@`. */
  bot: z.string(),
});
export type TelegramCode = z.infer<typeof telegramCodeSchema>;

/** The body of `POST …/telegram/confirm`: the account the Owner was shown. */
export const confirmTelegramRequestSchema = z.strictObject({
  userId: z
    .string({ error: "Say which account." })
    .regex(/^\d{1,20}$/, { error: "Say which account." }),
});
