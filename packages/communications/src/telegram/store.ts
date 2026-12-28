import {
  telegramBots,
  telegramMessages,
  telegramQuestions,
  type Database,
} from "@ai-office/db";
import { and, asc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";

// Where the Telegram bot's state is kept, beside its Connection (Telegram
// PRD, FR-705 to FR-719): the code to link with, the account linked, each
// of its messages until it is acted on, and what the bot asked. In the
// `telegram_bots`, `telegram_messages` and `telegram_questions` tables, or
// memory for tests.

/** The one account that may be read, by Telegram's own numbers. */
export interface TelegramAccount {
  readonly userId: string;
  readonly chatId: string;
  /** What Telegram calls it: shown, never believed. */
  readonly name: string;
}

export interface TelegramBotRecord {
  readonly nextUpdateId: number;
  /** How many messages from anyone else were dropped (FR-707). */
  readonly ignored: number;
  /** The code to link with, as a hash; null for none. */
  readonly code: { readonly hash: string; readonly expiresAt: Date } | null;
  readonly codeTries: number;
  /** The account that sent the code, for the Owner to confirm. */
  readonly offered: TelegramAccount | null;
  readonly linked: (TelegramAccount & { readonly at: Date }) | null;
  /** The Floor it talks to; null until one is chosen. */
  readonly floorId: string | null;
}

export const newTelegramBot: TelegramBotRecord = {
  nextUpdateId: 0,
  ignored: 0,
  code: null,
  codeTries: 0,
  offered: null,
  linked: null,
  floorId: null,
};

/** One of the linked account's messages. */
export interface TelegramMessageRecord {
  readonly updateId: number;
  readonly state: "received" | "acting" | "done";
  /** Sealed; null once it is acted on. */
  readonly text: string | null;
  readonly replyTo: number | null;
  readonly sentAt: Date;
  readonly reachedModel: boolean;
  readonly chatMessageId: number | null;
  readonly answeredAt: Date | null;
}

/** One as it is kept first; its text sealed. */
export type ReceivedTelegramMessage = Pick<
  TelegramMessageRecord,
  "updateId" | "replyTo" | "sentAt"
> & { readonly text: string };

export type TelegramMessageChanges = Partial<
  Omit<TelegramMessageRecord, "updateId" | "sentAt" | "replyTo">
>;

/** What one of the bot's messages asked, or which Floor it was about. */
export interface TelegramQuestionRecord {
  readonly messageId: number;
  readonly floorId: string;
  /** `issue:41`, `round:5:2`, or `chat` for no question. */
  readonly subject: string;
  readonly fingerprint: string;
  readonly askedAt: Date;
}

export interface TelegramStore {
  /** The bot's state; a new one's before anything is kept. */
  bot(connectionId: string): Promise<TelegramBotRecord>;
  saveBot(
    connectionId: string,
    changes: Partial<TelegramBotRecord>,
  ): Promise<void>;
  /**
   * Keeps what one collection brought, all or nothing: the messages, once
   * each whatever Telegram repeats, and what is asked for next.
   */
  receive(
    connectionId: string,
    brought: {
      readonly messages: readonly ReceivedTelegramMessage[];
      readonly nextUpdateId: number;
      readonly ignored: number;
    },
  ): Promise<void>;
  /** Those kept and not finished, oldest first. */
  unfinished(connectionId: string): Promise<TelegramMessageRecord[]>;
  /** Takes a received message to act on it; false when it is not there. */
  claim(connectionId: string, updateId: number): Promise<boolean>;
  updateMessage(
    connectionId: string,
    updateId: number,
    changes: TelegramMessageChanges,
  ): Promise<void>;
  /** Those the Manager was asked whose answer was never sent. */
  unanswered(connectionId: string): Promise<TelegramMessageRecord[]>;
  /** How many reached a Model that were sent after `after` (FR-718). */
  reachedSince(connectionId: string, after: Date): Promise<number>;
  addQuestions(
    connectionId: string,
    questions: readonly TelegramQuestionRecord[],
  ): Promise<void>;
  question(
    connectionId: string,
    messageId: number,
  ): Promise<TelegramQuestionRecord | undefined>;
  /** Whether that question was sent already. */
  asked(
    connectionId: string,
    question: Pick<
      TelegramQuestionRecord,
      "floorId" | "subject" | "fingerprint"
    >,
  ): Promise<boolean>;
  /** Forgets every message and question, as when the account is unlinked. */
  forget(connectionId: string): Promise<void>;
  /** Forgets finished messages and questions from before `before`. */
  prune(connectionId: string, before: Date): Promise<void>;
}

export function memoryTelegramStore(): TelegramStore {
  const bots = new Map<string, TelegramBotRecord>();
  const messages = new Map<string, TelegramMessageRecord[]>();
  const questions = new Map<string, TelegramQuestionRecord[]>();
  const messagesOf = (id: string) => messages.get(id) ?? [];
  return {
    bot: (id) => Promise.resolve(bots.get(id) ?? newTelegramBot),
    saveBot(id, changes) {
      bots.set(id, { ...(bots.get(id) ?? newTelegramBot), ...changes });
      return Promise.resolve();
    },
    receive(id, { messages: brought, nextUpdateId, ignored }) {
      const kept = messagesOf(id);
      messages.set(id, [
        ...kept,
        ...brought
          .filter(
            ({ updateId }) => !kept.some((each) => each.updateId === updateId),
          )
          .map((each) => ({
            ...each,
            state: "received" as const,
            reachedModel: false,
            chatMessageId: null,
            answeredAt: null,
          })),
      ]);
      const bot = bots.get(id) ?? newTelegramBot;
      bots.set(id, {
        ...bot,
        nextUpdateId: Math.max(bot.nextUpdateId, nextUpdateId),
        ignored: bot.ignored + ignored,
      });
      return Promise.resolve();
    },
    unfinished: (id) =>
      Promise.resolve(
        messagesOf(id)
          .filter(({ state }) => state !== "done")
          .sort((a, b) => a.updateId - b.updateId),
      ),
    claim(id, updateId) {
      const found = messagesOf(id).find((each) => each.updateId === updateId);
      if (found?.state !== "received") {
        return Promise.resolve(false);
      }
      messages.set(
        id,
        messagesOf(id).map((each) =>
          each === found ? { ...each, state: "acting" } : each,
        ),
      );
      return Promise.resolve(true);
    },
    updateMessage(id, updateId, changes) {
      messages.set(
        id,
        messagesOf(id).map((each) =>
          each.updateId === updateId ? { ...each, ...changes } : each,
        ),
      );
      return Promise.resolve();
    },
    unanswered: (id) =>
      Promise.resolve(
        messagesOf(id).filter(
          (each) => each.chatMessageId !== null && each.answeredAt === null,
        ),
      ),
    reachedSince: (id, after) =>
      Promise.resolve(
        messagesOf(id).filter(
          (each) => each.reachedModel && each.sentAt > after,
        ).length,
      ),
    addQuestions(id, added) {
      questions.set(id, [...(questions.get(id) ?? []), ...added]);
      return Promise.resolve();
    },
    question: (id, messageId) =>
      Promise.resolve(
        questions.get(id)?.find((each) => each.messageId === messageId),
      ),
    asked: (id, question) =>
      Promise.resolve(
        (questions.get(id) ?? []).some(
          (each) =>
            each.floorId === question.floorId &&
            each.subject === question.subject &&
            each.fingerprint === question.fingerprint,
        ),
      ),
    forget(id) {
      messages.delete(id);
      questions.delete(id);
      return Promise.resolve();
    },
    prune(id, before) {
      messages.set(
        id,
        messagesOf(id).filter(
          ({ state, sentAt }) => state !== "done" || sentAt >= before,
        ),
      );
      questions.set(
        id,
        (questions.get(id) ?? []).filter(({ askedAt }) => askedAt >= before),
      );
      return Promise.resolve();
    },
  };
}

type BotRow = typeof telegramBots.$inferSelect;

const toBot = (row: BotRow): TelegramBotRecord => ({
  nextUpdateId: row.nextUpdateId,
  ignored: row.ignored,
  code:
    row.codeHash === null || row.codeExpiresAt === null
      ? null
      : { hash: row.codeHash, expiresAt: row.codeExpiresAt },
  codeTries: row.codeTries,
  offered:
    row.offeredUserId === null ||
    row.offeredChatId === null ||
    row.offeredName === null
      ? null
      : {
          userId: row.offeredUserId,
          chatId: row.offeredChatId,
          name: row.offeredName,
        },
  linked:
    row.linkedUserId === null ||
    row.linkedChatId === null ||
    row.linkedName === null ||
    row.linkedAt === null
      ? null
      : {
          userId: row.linkedUserId,
          chatId: row.linkedChatId,
          name: row.linkedName,
          at: row.linkedAt,
        },
  floorId: row.floorId,
});

/** The columns `changes` sets, and only those. */
const botColumns = (
  changes: Partial<TelegramBotRecord>,
): Partial<Omit<BotRow, "connectionId">> => ({
  ...(changes.nextUpdateId === undefined
    ? {}
    : { nextUpdateId: changes.nextUpdateId }),
  ...(changes.ignored === undefined ? {} : { ignored: changes.ignored }),
  ...(changes.codeTries === undefined ? {} : { codeTries: changes.codeTries }),
  ...(changes.floorId === undefined ? {} : { floorId: changes.floorId }),
  ...(changes.code === undefined
    ? {}
    : {
        codeHash: changes.code?.hash ?? null,
        codeExpiresAt: changes.code?.expiresAt ?? null,
      }),
  ...(changes.offered === undefined
    ? {}
    : {
        offeredUserId: changes.offered?.userId ?? null,
        offeredChatId: changes.offered?.chatId ?? null,
        offeredName: changes.offered?.name ?? null,
      }),
  ...(changes.linked === undefined
    ? {}
    : {
        linkedUserId: changes.linked?.userId ?? null,
        linkedChatId: changes.linked?.chatId ?? null,
        linkedName: changes.linked?.name ?? null,
        linkedAt: changes.linked?.at ?? null,
      }),
});

const messageStates = ["received", "acting", "done"] as const;

const toMessage = (
  row: typeof telegramMessages.$inferSelect,
): TelegramMessageRecord => ({
  updateId: row.updateId,
  state: messageStates.find((state) => state === row.state) ?? "done",
  text: row.text,
  replyTo: row.replyTo,
  sentAt: row.sentAt,
  reachedModel: row.reachedModel,
  chatMessageId: row.chatMessageId,
  answeredAt: row.answeredAt,
});

export function databaseTelegramStore(db: Database): TelegramStore {
  const oneOf = (connectionId: string, updateId: number) =>
    and(
      eq(telegramMessages.connectionId, connectionId),
      eq(telegramMessages.updateId, updateId),
    );
  return {
    async bot(connectionId) {
      const [row] = await db
        .select()
        .from(telegramBots)
        .where(eq(telegramBots.connectionId, connectionId));
      return row === undefined ? newTelegramBot : toBot(row);
    },
    async saveBot(connectionId, changes) {
      const set = botColumns(changes);
      if (Object.keys(set).length === 0) {
        return;
      }
      await db
        .insert(telegramBots)
        .values({ connectionId, ...set })
        .onConflictDoUpdate({ target: telegramBots.connectionId, set });
    },
    async receive(connectionId, { messages, nextUpdateId, ignored }) {
      await db.transaction(async (tx) => {
        if (messages.length > 0) {
          await tx
            .insert(telegramMessages)
            .values(
              messages.map(({ updateId, text, replyTo, sentAt }) => ({
                connectionId,
                updateId,
                text,
                replyTo,
                sentAt,
                state: "received",
              })),
            )
            .onConflictDoNothing();
        }
        await tx
          .insert(telegramBots)
          .values({ connectionId, nextUpdateId, ignored })
          .onConflictDoUpdate({
            target: telegramBots.connectionId,
            set: {
              nextUpdateId: sql`greatest(${telegramBots.nextUpdateId}, ${nextUpdateId})`,
              ignored: sql`${telegramBots.ignored} + ${ignored}`,
            },
          });
      });
    },
    async unfinished(connectionId) {
      const rows = await db
        .select()
        .from(telegramMessages)
        .where(
          and(
            eq(telegramMessages.connectionId, connectionId),
            sql`${telegramMessages.state} <> 'done'`,
          ),
        )
        .orderBy(asc(telegramMessages.updateId));
      return rows.map(toMessage);
    },
    async claim(connectionId, updateId) {
      const rows = await db
        .update(telegramMessages)
        .set({ state: "acting" })
        .where(
          and(
            oneOf(connectionId, updateId),
            eq(telegramMessages.state, "received"),
          ),
        )
        .returning({ updateId: telegramMessages.updateId });
      return rows.length === 1;
    },
    async updateMessage(connectionId, updateId, changes) {
      await db
        .update(telegramMessages)
        .set(changes)
        .where(oneOf(connectionId, updateId));
    },
    async unanswered(connectionId) {
      const rows = await db
        .select()
        .from(telegramMessages)
        .where(
          and(
            eq(telegramMessages.connectionId, connectionId),
            isNotNull(telegramMessages.chatMessageId),
            isNull(telegramMessages.answeredAt),
          ),
        );
      return rows.map(toMessage);
    },
    async reachedSince(connectionId, after) {
      return db.$count(
        telegramMessages,
        and(
          eq(telegramMessages.connectionId, connectionId),
          eq(telegramMessages.reachedModel, true),
          gt(telegramMessages.sentAt, after),
        ),
      );
    },
    async addQuestions(connectionId, questions) {
      if (questions.length > 0) {
        await db
          .insert(telegramQuestions)
          .values(questions.map((question) => ({ connectionId, ...question })))
          .onConflictDoNothing();
      }
    },
    async question(connectionId, messageId) {
      const [row] = await db
        .select({
          messageId: telegramQuestions.messageId,
          floorId: telegramQuestions.floorId,
          subject: telegramQuestions.subject,
          fingerprint: telegramQuestions.fingerprint,
          askedAt: telegramQuestions.askedAt,
        })
        .from(telegramQuestions)
        .where(
          and(
            eq(telegramQuestions.connectionId, connectionId),
            eq(telegramQuestions.messageId, messageId),
          ),
        );
      return row;
    },
    async asked(connectionId, { floorId, subject, fingerprint }) {
      const [row] = await db
        .select({ messageId: telegramQuestions.messageId })
        .from(telegramQuestions)
        .where(
          and(
            eq(telegramQuestions.connectionId, connectionId),
            eq(telegramQuestions.floorId, floorId),
            eq(telegramQuestions.subject, subject),
            eq(telegramQuestions.fingerprint, fingerprint),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    async forget(connectionId) {
      await db.transaction(async (tx) => {
        await tx
          .delete(telegramMessages)
          .where(eq(telegramMessages.connectionId, connectionId));
        await tx
          .delete(telegramQuestions)
          .where(eq(telegramQuestions.connectionId, connectionId));
      });
    },
    async prune(connectionId, before) {
      await db
        .delete(telegramMessages)
        .where(
          and(
            eq(telegramMessages.connectionId, connectionId),
            eq(telegramMessages.state, "done"),
            lt(telegramMessages.sentAt, before),
          ),
        );
      await db
        .delete(telegramQuestions)
        .where(
          and(
            eq(telegramQuestions.connectionId, connectionId),
            lt(telegramQuestions.askedAt, before),
          ),
        );
    },
  };
}
