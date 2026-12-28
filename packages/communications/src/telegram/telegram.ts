import { createHash, randomInt, timingSafeEqual } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  connectionErrorCodes,
  createRedactor,
  telegramCredentialsSchema,
  type NewNotice,
  type Redactor,
  type TelegramDid,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import {
  CommunicationsError,
  connectionCredentialsContext,
} from "../communications.ts";
import { connectionPath, officeUrl, passesFloors } from "../messages.ts";
import type { OutsideOffice, OutsideQuestion } from "../outside.ts";
import { isQuiet } from "../schedule.ts";
import type { CommunicationsStore, ConnectionRecord } from "../store.ts";
import type {
  TelegramApi,
  TelegramSender,
  TelegramUpdate,
} from "../telegram-api.ts";
import type { TelegramOutlet } from "../transports/telegram.ts";
import { DeliveryError } from "../transports/transport.ts";
import { outsideParts } from "./contents.ts";
import type {
  TelegramAccount,
  TelegramBotRecord,
  TelegramMessageRecord,
  TelegramStore,
} from "./store.ts";

// The Owner's Linked Chat (Telegram PRD, FR-705 to FR-719; ADR 0042): AI
// Office asks Telegram for its bot's messages, opening no address of its
// own, and acts on those of one account alone: the one the Owner linked,
// with a code from AI Office, and confirmed there. Anybody else's message is
// dropped without an answer, before any Model, and only counted.
//
// What a message may do is what `OutsideOffice` has, and it has no way to
// approve, merge, deploy, release, allow a tool call or change a setting.
// Asked for one of those, this answers with the link to it in AI Office.
//
// Each message is kept, sealed, before Telegram is told that it was read;
// taken before it is acted on; and finished after. So a restart loses none
// and acts on none twice: one found half done is told to the Owner, never
// done again. A reply to something the bot asked answers that question, on
// the Floor that asked it, whichever Floor is chosen now.

/** The context a message's text is sealed with: Telegram's number for it. */
export const telegramMessageContext = (updateId: string): string =>
  `telegram.message:${updateId}`;

/** A code to link with works this long. */
export const telegramCodeMs = 10 * 60 * 1000;
/** After this many wrong ones, a code is dropped. */
export const telegramCodeTries = 5;
/** A message older than this when it is read is not acted on (FR-709). */
export const telegramOldMs = 60 * 60 * 1000;
/** At most this many messages an hour reach a Model (FR-718). */
export const telegramModelMessagesAnHour = 30;
/** What was asked is remembered this long, so a late reply finds it. */
const keptMs = 30 * 24 * 60 * 60 * 1000;
/** How long one collection waits at Telegram for a message. */
const defaultWaitSeconds = 25;

/** Letters and digits that are not taken for one another. */
const codeLetters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codeLength = 8;
const codePattern = new RegExp(`^[${codeLetters}]{${String(codeLength)}}$`);

const hashOf = (code: string): string =>
  createHash("sha256").update(code).digest("hex");
const sameHash = (a: string, b: string): boolean =>
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** A Telegram Connection's link, as the Owner is shown it. */
export interface TelegramLinkInfo {
  readonly connectionId: string;
  readonly linked: { readonly name: string; readonly since: Date } | null;
  /** The account that sent the code, waiting for the Owner to confirm. */
  readonly offered: { readonly userId: string; readonly name: string } | null;
  /** When the code there is stops working; null for none. */
  readonly codeExpiresAt: Date | null;
  /** How many messages from anyone else were dropped. */
  readonly ignored: number;
  /** Why its messages cannot be collected now, if they cannot. */
  readonly problem: string | null;
}

export interface Telegram {
  /** What the Connection's transport asks. */
  readonly outlet: TelegramOutlet;
  link(connectionId: string): Promise<TelegramLinkInfo>;
  /** Makes a code to send the bot, in place of any before it (FR-706). */
  createCode(connectionId: string): Promise<{
    readonly code: string;
    readonly expiresAt: Date;
    /** The bot's name, to send it to. */
    readonly bot: string;
  }>;
  /** Links the account that was offered, and no other. */
  confirm(connectionId: string, userId: string): Promise<TelegramLinkInfo>;
  /** Drops the account that was offered, and the code. */
  refuse(connectionId: string): Promise<TelegramLinkInfo>;
  /** At once: its next message does nothing (FR-708). */
  unlink(connectionId: string): Promise<TelegramLinkInfo>;
  /** What Telegram still needs before its switch is turned on. */
  needs(): Promise<readonly string[]>;
  /** Its Connection's id; undefined for none. */
  connectionId(): Promise<string | undefined>;
  /**
   * Collects once and acts on what came, waiting up to `waitSeconds`;
   * false when there is nobody to collect for.
   */
  collect(waitSeconds?: number): Promise<boolean>;
  /** Sends each open Grilling round not sent yet (FR-713). */
  sendRounds(): Promise<void>;
  /** Waits for what a Manager was asked to be answered. */
  settled(): Promise<void>;
  /** Tells of what a restart cut short, then collects until stopped. */
  start(): void;
  stop(): Promise<void>;
  /** Looks again now, as when the switch is turned. */
  wake(): void;
}

export interface TelegramOptions {
  readonly store: TelegramStore;
  readonly connections: Pick<
    CommunicationsStore,
    "connections" | "connection" | "skipPending"
  >;
  readonly api: TelegramApi;
  readonly office: OutsideOffice;
  readonly encryptor: Encryptor;
  readonly events: Pick<EventBus, "publish">;
  readonly raiseNotice: (notice: NewNotice) => Promise<unknown>;
  /** The Paid Feature: its switch, and why no Model may be used now. */
  readonly feature: {
    isOn(): Promise<boolean>;
    refusal(): Promise<string | undefined>;
  };
  readonly publicUrl: string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
  /** How long to wait after a failure, or with nobody to collect for. */
  readonly idleMs?: number;
  readonly waitSeconds?: number;
  /** A letter's place in the code's alphabet. */
  readonly pick?: (max: number) => number;
}

/** What a message says, sealed as one with how it was sent. */
interface Said {
  readonly text: string | null;
  readonly forwarded: boolean;
}

const help = [
  "I pass your messages to the chosen Floor's Manager.",
  "",
  "status: how work is going",
  "/floors: your Floors",
  "/floor <name>: talk to another Floor",
  "",
  "Reply to a question to answer it. Anything else is a question or a request for the Manager. Approving, merging, deploying and settings stay in AI Office.",
].join("\n");

export function createTelegram(options: TelegramOptions): Telegram {
  const { store, connections, api, office, encryptor, events, feature } =
    options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const pick = options.pick ?? ((max: number) => randomInt(max));
  const idleMs = options.idleMs ?? 5000;
  const report = (error: unknown): void => {
    options.onError?.(error);
  };
  const link = (path: string): string => officeUrl(options.publicUrl, path);

  let problem: string | null = null;
  let rounds: Promise<void> = Promise.resolve();
  const working = new Set<Promise<void>>();
  /** One queue a Floor: its Manager answers one thing at a time. */
  const queues = new Map<string, Promise<void>>();

  // Linking, unlinking and keeping what was collected happen one at a time,
  // so nothing collected before an unlinking is kept after it.
  let previous: Promise<unknown> = Promise.resolve();
  const serial = <Result>(task: () => Promise<Result>): Promise<Result> => {
    const result = previous.then(task);
    previous = result.catch(() => undefined);
    return result;
  };

  const connectionOf = async (): Promise<ConnectionRecord | undefined> =>
    (await connections.connections()).find(({ type }) => type === "telegram");

  const find = async (connectionId: string): Promise<ConnectionRecord> => {
    const connection = await connections.connection(connectionId);
    if (connection?.type !== "telegram") {
      throw new CommunicationsError(
        connectionErrorCodes.connectionNotFound,
        `There is no Telegram Connection "${connectionId}".`,
      );
    }
    return connection;
  };

  const tokenOf = (connection: ConnectionRecord): string => {
    const { botToken } = telegramCredentialsSchema.parse(
      JSON.parse(
        encryptor.decrypt(
          connection.credentials,
          connectionCredentialsContext(connection.id),
        ),
      ),
    );
    redactor.register(botToken);
    return botToken;
  };

  const infoOf = (
    connectionId: string,
    bot: TelegramBotRecord,
  ): TelegramLinkInfo => ({
    connectionId,
    linked:
      bot.linked === null
        ? null
        : { name: bot.linked.name, since: bot.linked.at },
    offered:
      bot.offered === null
        ? null
        : { userId: bot.offered.userId, name: bot.offered.name },
    codeExpiresAt:
      bot.code !== null && bot.code.expiresAt > now()
        ? bot.code.expiresAt
        : null,
    ignored: bot.ignored,
    problem,
  });

  /** Sends one part, waiting when Telegram asks to, up to three tries. */
  const sendPart = async (
    token: string,
    chatId: string,
    text: string,
  ): Promise<number> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await api.send(token, chatId, text);
      } catch (error) {
        const wait =
          error instanceof DeliveryError && error.retryAfterMs !== undefined
            ? error.retryAfterMs
            : 1000 * attempt;
        if (attempt === 3 || wait > 60_000) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  };

  /**
   * Sends the linked account `text`, about a Floor, with a link; a reply
   * to it is then about `about`, or that Floor. Nothing, once unlinked.
   */
  const tell = async (
    connection: ConnectionRecord,
    floor: { readonly id: string; readonly name: string } | null,
    text: string,
    path: string | null,
    about?: Pick<OutsideQuestion, "subject" | "fingerprint">,
  ): Promise<void> => {
    const { linked } = await store.bot(connection.id);
    if (linked === null) {
      return;
    }
    const token = tokenOf(connection);
    const ids: number[] = [];
    for (const part of outsideParts(
      floor?.name ?? null,
      redactor.redactText(text),
      path === null ? null : link(path),
    )) {
      ids.push(await sendPart(token, linked.chatId, part));
    }
    if (floor !== null) {
      await store.addQuestions(
        connection.id,
        ids.map((messageId) => ({
          messageId,
          floorId: floor.id,
          subject: about?.subject ?? "chat",
          fingerprint: about?.fingerprint ?? "",
          askedAt: now(),
        })),
      );
    }
  };

  const did = async (what: TelegramDid, floorId?: string): Promise<void> => {
    await events.publish({
      type: "telegram.message_acted",
      version: 1,
      did: what,
      ...(floorId === undefined ? {} : { floorId }),
    });
  };

  /** A question as it is asked: numbered, with how to answer it. */
  const questionText = (question: OutsideQuestion): string =>
    question.kind === "issue"
      ? [
          question.title,
          "",
          ...(question.questions.length === 1
            ? [question.questions[0]?.text ?? ""]
            : question.questions.map(
                ({ text }, index) => `${String(index + 1)}. ${text}`,
              )),
          "",
          "Reply to this message to answer.",
        ].join("\n")
      : [
          question.title,
          "",
          ...question.questions.flatMap(({ text, recommended, number }) => [
            `${String(number ?? "")}. ${text}`,
            `Recommended: ${recommended ?? ""}`,
            "",
          ]),
          `Reply to this message: "yes to all" takes every recommended answer, or answer by number, such as "${String(question.questions[0]?.number ?? 1)}: …".`,
        ].join("\n");

  const outlet: TelegramOutlet = {
    async chat(connectionId) {
      return (await store.bot(connectionId)).linked?.chatId;
    },
    async refusal() {
      return (await feature.isOn())
        ? undefined
        : "Telegram is turned off in Paid Features.";
    },
    async outgoing(delivery) {
      const { message } = delivery;
      if (message.floor === null) {
        // "Links only", or about the whole Office: as every Connection's.
        return undefined;
      }
      const floor = message.floor;
      const remember =
        (about?: OutsideQuestion) => async (ids: readonly number[]) => {
          await store.addQuestions(
            delivery.connectionId,
            ids.map((messageId) => ({
              messageId,
              floorId: floor.id,
              subject: about?.subject ?? "chat",
              fingerprint: about?.fingerprint ?? "",
              askedAt: now(),
            })),
          );
        };
      // A Notice whose question is still waiting is sent as the question.
      const decision =
        message.kind === "action_notice"
          ? new URL(message.aiOfficeUrl).searchParams.get("decision")
          : null;
      const question =
        decision === null
          ? undefined
          : (await office.waiting()).find(
              ({ noticeId }) =>
                noticeId !== undefined && decision === `notice:${noticeId}`,
            );
      if (question !== undefined) {
        return {
          parts: outsideParts(
            question.floor.name,
            redactor.redactText(questionText(question)),
            message.aiOfficeUrl,
          ),
          sent: remember(question),
        };
      }
      return {
        parts: outsideParts(
          floor.name,
          redactor.redactText(
            [
              message.title,
              ...(message.summary === undefined ? [] : ["", message.summary]),
              ...(message.githubUrl === null
                ? []
                : ["", `GitHub: ${message.githubUrl}`]),
            ].join("\n"),
          ),
          message.aiOfficeUrl,
        ),
        sent: remember(),
      };
    },
  };

  /** Why a message may not reach a Model now, as the Owner is told. */
  const modelRefusal = async (
    connection: ConnectionRecord,
  ): Promise<string | undefined> => {
    const refused = await feature.refusal();
    if (refused !== undefined) {
      return `${refused} "status" and /floors still work.`;
    }
    const reached = await store.reachedSince(
      connection.id,
      new Date(now().getTime() - 60 * 60 * 1000),
    );
    return reached >= telegramModelMessagesAnHour
      ? `The Manager reads at most ${String(telegramModelMessagesAnHour)} Telegram messages an hour, and has. Try again later, or use AI Office.`
      : undefined;
  };

  const finish = (
    connection: ConnectionRecord,
    message: TelegramMessageRecord,
  ): Promise<void> =>
    store.updateMessage(connection.id, message.updateId, {
      state: "done",
      text: null,
    });

  /** Runs what asks a Manager after what that Floor was asked before. */
  const later = (floorId: string, task: () => Promise<void>): void => {
    const run = (queues.get(floorId) ?? Promise.resolve())
      .then(task)
      .catch(report);
    queues.set(floorId, run);
    working.add(run);
    void run.then(() => {
      working.delete(run);
      if (queues.get(floorId) === run) {
        queues.delete(floorId);
      }
    });
  };

  /** Which Floor a message is for: undefined when the Owner must choose. */
  const chosen = async (
    connection: ConnectionRecord,
    replied: string | undefined,
  ) => {
    const floors = await office.floors();
    const { floorId } = await store.bot(connection.id);
    return {
      floors,
      floor:
        floors.find(({ id }) => id === replied) ??
        floors.find(({ id }) => id === floorId) ??
        (floors.length === 1 ? floors[0] : undefined),
    };
  };

  const act = async (
    connection: ConnectionRecord,
    message: TelegramMessageRecord,
  ): Promise<void> => {
    if (
      message.text === null ||
      !(await store.claim(connection.id, message.updateId))
    ) {
      return;
    }
    const said = JSON.parse(
      encryptor.decrypt(
        message.text,
        telegramMessageContext(String(message.updateId)),
      ),
    ) as Said;
    /** Answers without the Manager, and finishes. */
    const answer = async (
      what: TelegramDid,
      floor: { readonly id: string; readonly name: string } | null,
      text: string,
      path: string | null = null,
    ): Promise<void> => {
      await did(what, floor?.id);
      await finish(connection, message);
      await tell(connection, floor, text, path);
    };
    const asked =
      message.replyTo === null
        ? undefined
        : await store.question(connection.id, message.replyTo);
    const { floors, floor } = await chosen(connection, asked?.floorId);
    if (said.text === null) {
      return answer(
        "not_read",
        floor ?? null,
        "I read text only: voice notes, pictures and files are not read. Please write it, or use AI Office.",
      );
    }
    if (said.forwarded) {
      return answer(
        "not_read",
        floor ?? null,
        "That was forwarded, so I did not act on it. If you want it done, write it yourself.",
      );
    }
    const text = said.text.trim();
    const command = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
    const name = command?.[1]?.toLowerCase();
    const listed = floors
      .map((each) => `${each.id === floor?.id ? "• " : ""}${each.name}`)
      .join("\n");
    if (name === "floors") {
      return answer(
        "floors",
        floor ?? null,
        floors.length === 0
          ? "There are no Floors yet."
          : `Your Floors:\n${listed}\n\nChoose one with /floor <name>.`,
      );
    }
    if (name === "floor") {
      const wanted = (command?.[2] ?? "").trim().toLowerCase();
      const picked = floors.find(
        (each) =>
          each.name.toLowerCase() === wanted ||
          each.id.toLowerCase() === wanted,
      );
      if (picked === undefined) {
        return answer(
          "floors",
          floor ?? null,
          `${wanted === "" ? "Say which Floor" : "There is no Floor by that name"}: /floor <name>.\n${listed}`,
        );
      }
      await store.saveBot(connection.id, { floorId: picked.id });
      return answer(
        "floor_chosen",
        picked,
        `You are talking to ${picked.name}'s Manager now.`,
      );
    }
    if (name !== undefined && name !== "status") {
      return answer("helped", floor ?? null, help);
    }
    if (floor === undefined) {
      return answer(
        "floors",
        null,
        floors.length === 0
          ? "There are no Floors yet: add one in AI Office."
          : `Choose a Floor first, with /floor <name>:\n${listed}`,
      );
    }
    const chat = office.chatPath(floor.id);
    const question =
      asked === undefined || asked.subject === "chat" ? undefined : asked;
    if (question === undefined) {
      const read =
        name === "status"
          ? ({ kind: "status" } as const)
          : await office.read(floor.id, text);
      if (read.kind === "status") {
        const status = await office.status(floor.id);
        return answer("status", floor, status, chat);
      }
      if (read.kind === "needs_office") {
        return answer(
          "sent_to_office",
          floor,
          "That is done in AI Office only, signed in. Nothing was changed. Open it here:",
          read.path,
        );
      }
    }
    const refused = await modelRefusal(connection);
    if (refused !== undefined) {
      return answer("refused", floor, refused, chat);
    }
    // From here on a Model reads it, so it counts, whatever comes of it.
    await store.updateMessage(connection.id, message.updateId, {
      reachedModel: true,
    });
    later(floor.id, async () => {
      try {
        // Unlinked while it waited its turn: it does nothing.
        if ((await store.bot(connection.id)).linked === null) {
          return;
        }
        if (question?.subject.startsWith("issue:") === true) {
          const outcome = await office.answerIssue(question, text, "telegram");
          await answer(
            outcome.outcome === "gone" ? "not_changed" : "answered_question",
            floor,
            outcome.outcome === "gone"
              ? "That question no longer waits for you: it was answered already, or has changed. Nothing was changed."
              : outcome.said,
            chat,
          );
          return;
        }
        const outcome =
          question === undefined
            ? await office.ask(floor.id, text, "telegram")
            : await office.answerRound(question, text, "telegram");
        if (outcome.outcome === "gone") {
          await answer(
            "not_changed",
            floor,
            "That round no longer waits for you: it was answered already, or the Grilling Session has moved on. Nothing was changed.",
            chat,
          );
          return;
        }
        if (outcome.outcome === "needs_office") {
          await answer(
            "sent_to_office",
            floor,
            "That is done in AI Office only, signed in. Nothing was changed. Open it here:",
            chat,
          );
          return;
        }
        await store.updateMessage(connection.id, message.updateId, {
          state: "done",
          text: null,
          chatMessageId: outcome.messageId,
        });
        await did(
          question === undefined ? "asked_manager" : "answered_round",
          floor.id,
        );
        const replies = await outcome.done;
        await store.updateMessage(connection.id, message.updateId, {
          answeredAt: now(),
        });
        for (const reply of replies) {
          if (!reply.round) {
            await tell(connection, floor, reply.text, chat);
          }
        }
        if (replies.length === 0 && question !== undefined) {
          await tell(connection, floor, "Noted.", chat);
        }
        await sendRounds(floor.id);
      } catch (error) {
        report(error);
        await finish(connection, message);
        await tell(
          connection,
          floor,
          "Something went wrong with that, and it may not have been done. Look in AI Office before you send it again.",
          chat,
        ).catch(report);
      }
    });
  };

  /** Sends the open rounds not sent yet: all, or one Floor's at once. */
  const roundsTo = async (
    connection: ConnectionRecord,
    onlyFloor?: string,
  ): Promise<void> => {
    const { rules } = connection;
    const at = now();
    if (
      connection.paused ||
      (await store.bot(connection.id)).linked === null ||
      !(await feature.isOn())
    ) {
      return;
    }
    // The Owner has just written to it, so it is not waking them.
    if (
      onlyFloor === undefined &&
      (!rules.actionNotices ||
        (rules.quietHours !== undefined &&
          !rules.quietHours.actionNotices &&
          isQuiet(rules.quietHours, at)))
    ) {
      return;
    }
    for (const question of await office.waiting()) {
      if (
        question.kind !== "round" ||
        (onlyFloor === undefined
          ? !passesFloors(rules, { floorId: question.floor.id })
          : question.floor.id !== onlyFloor) ||
        (await store.asked(connection.id, {
          floorId: question.floor.id,
          ...question,
        }))
      ) {
        continue;
      }
      await tell(
        connection,
        question.floor,
        connection.detailLevel === "links_only"
          ? "A Grilling Session asks a round of questions. Answer it in AI Office."
          : questionText(question),
        question.path,
        question,
      );
    }
  };

  /** Rounds go out one at a time, or one would be sent twice. */
  const sendRounds = (onlyFloor?: string): Promise<void> => {
    rounds = rounds
      .then(async () => {
        const connection = await connectionOf();
        if (connection !== undefined) {
          await roundsTo(connection, onlyFloor);
        }
      })
      .catch(report);
    return rounds;
  };

  const codeOpen = (bot: TelegramBotRecord): boolean =>
    bot.linked === null && bot.code !== null && bot.code.expiresAt > now();

  /** Acts on what is kept, and tells once of what was too old. */
  const actOnKept = async (connection: ConnectionRecord): Promise<void> => {
    let old = 0;
    for (const message of await store.unfinished(connection.id)) {
      if (message.state !== "received") {
        continue;
      }
      if (now().getTime() - message.sentAt.getTime() > telegramOldMs) {
        old += 1;
        await did("too_old");
        await finish(connection, message);
        continue;
      }
      try {
        await act(connection, message);
      } catch (error) {
        report(error);
        await finish(connection, message);
      }
    }
    if (old > 0) {
      await tell(
        connection,
        null,
        `${old === 1 ? "A message" : `${String(old)} messages`} you sent over an hour ago ${old === 1 ? "was" : "were"} not acted on, as AI Office only read ${old === 1 ? "it" : "them"} now. Send again what you still want.`,
        "/",
      );
    }
  };

  let stopping: AbortController | undefined;

  const collect = async (
    waitSeconds = options.waitSeconds ?? defaultWaitSeconds,
  ): Promise<boolean> => {
    const connection = await connectionOf();
    if (connection === undefined) {
      return false;
    }
    const before = await store.bot(connection.id);
    const wanted = async (bot: TelegramBotRecord): Promise<boolean> =>
      codeOpen(bot) ||
      (bot.linked !== null && !connection.paused && (await feature.isOn()));
    if (!(await wanted(before))) {
      return false;
    }
    const updates = await api.updates(
      tokenOf(connection),
      before.nextUpdateId,
      waitSeconds,
      stopping?.signal,
    );
    problem = null;
    if (updates.length > 0) {
      await serial(async () => {
        // As it is now: it may have been unlinked, or turned off, meanwhile.
        const bot = await store.bot(connection.id);
        const reads = bot.linked !== null && (await feature.isOn());
        const messages = [];
        let ignored = 0;
        for (const update of updates) {
          if (reads && fromLinked(update, bot.linked)) {
            messages.push({
              updateId: update.updateId,
              replyTo: update.message.replyTo,
              sentAt: update.message.sentAt,
              text: encryptor.encrypt(
                JSON.stringify({
                  text: update.message.text,
                  forwarded: update.message.forwarded,
                } satisfies Said),
                telegramMessageContext(String(update.updateId)),
              ),
            });
          } else if (update.message !== null) {
            await tryCode(connection.id, update.message);
            ignored += 1;
          }
        }
        await store.receive(connection.id, {
          messages,
          nextUpdateId:
            Math.max(...updates.map(({ updateId }) => updateId)) + 1,
          ignored,
        });
      });
    }
    await actOnKept(connection);
    return true;
  };

  /**
   * Whether it is the linked account's, in its own private chat, by
   * Telegram's numbers alone: never a name, which anyone may take (FR-707).
   */
  const fromLinked = (
    update: TelegramUpdate,
    linked: (TelegramAccount & { readonly at: Date }) | null,
  ): update is TelegramUpdate & {
    readonly message: NonNullable<TelegramUpdate["message"]>;
  } =>
    linked !== null &&
    update.message !== null &&
    update.message.privateChat &&
    update.message.from !== null &&
    !update.message.from.isBot &&
    update.message.from.id === linked.userId &&
    update.message.chatId === linked.chatId &&
    // Not what was written before the Owner confirmed it, such as the code.
    // Telegram's times are in whole seconds.
    update.message.sentAt.getTime() + 1000 > linked.at.getTime();

  /** Offers the account that sent the right code; says nothing either way. */
  const tryCode = async (
    connectionId: string,
    message: {
      readonly from: TelegramSender | null;
      readonly chatId: string;
      readonly privateChat: boolean;
      readonly text: string | null;
      readonly forwarded: boolean;
    },
  ): Promise<void> => {
    const bot = await store.bot(connectionId);
    const said = (message.text ?? "").toUpperCase().replace(/[\s-]/g, "");
    if (
      !codeOpen(bot) ||
      bot.code === null ||
      message.from === null ||
      message.from.isBot ||
      !message.privateChat ||
      message.forwarded ||
      !codePattern.test(said)
    ) {
      return;
    }
    if (sameHash(hashOf(said), bot.code.hash)) {
      // Used: it never works again, whatever the Owner decides.
      await store.saveBot(connectionId, {
        code: null,
        codeTries: 0,
        offered: {
          userId: message.from.id,
          chatId: message.chatId,
          name: message.from.name,
        },
      });
      return;
    }
    const tries = bot.codeTries + 1;
    await store.saveBot(
      connectionId,
      tries >= telegramCodeTries
        ? { code: null, codeTries: 0 }
        : { codeTries: tries },
    );
  };

  /** What a restart cut short: told, and never done again (FR-709). */
  const recover = async (): Promise<void> => {
    const connection = await connectionOf();
    if (connection === undefined) {
      return;
    }
    const cut = (await store.unfinished(connection.id)).filter(
      ({ state }) => state === "acting",
    );
    const owed = await store.unanswered(connection.id);
    for (const message of cut) {
      await finish(connection, message);
    }
    for (const message of owed) {
      await store.updateMessage(connection.id, message.updateId, {
        answeredAt: now(),
      });
    }
    if (cut.length + owed.length > 0 && (await feature.isOn())) {
      await tell(
        connection,
        null,
        "AI Office restarted while it was acting on your last message, so it may not have been done, and I have not done it again. Look in AI Office before you send it again.",
        "/",
      );
    }
    await store.prune(connection.id, new Date(now().getTime() - keptMs));
  };

  let running: Promise<void> | undefined;
  let rouse: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;

  const wake = (): void => {
    rouse?.();
  };

  const loop = async (stop: AbortController): Promise<void> => {
    const stopped = (): boolean => stop.signal.aborted;
    let failures = 0;
    while (!stopped()) {
      let wait = 0;
      try {
        wait = (await collect()) ? 0 : idleMs;
        failures = 0;
      } catch (error) {
        if (stopped()) {
          return;
        }
        failures += 1;
        const said =
          error instanceof DeliveryError
            ? error.message
            : "Telegram's messages could not be collected.";
        if (problem !== said) {
          report(error);
        }
        problem = said;
        wait =
          (error instanceof DeliveryError ? error.retryAfterMs : undefined) ??
          Math.min(idleMs * failures, 60_000);
      }
      if (wait > 0) {
        await new Promise<void>((resolve) => {
          const sleeping = setTimeout(resolve, wait);
          sleeping.unref();
          rouse = () => {
            clearTimeout(sleeping);
            resolve();
          };
        });
      }
    }
  };

  return {
    outlet,

    async link(connectionId) {
      await find(connectionId);
      return infoOf(connectionId, await store.bot(connectionId));
    },

    async createCode(connectionId) {
      const connection = await find(connectionId);
      const bot = await api.me(tokenOf(connection));
      return serial(async () => {
        if ((await store.bot(connectionId)).linked !== null) {
          throw new CommunicationsError(
            connectionErrorCodes.telegramLinked,
            "An account is linked already. Unlink it first.",
          );
        }
        const code = Array.from(
          { length: codeLength },
          () => codeLetters[pick(codeLetters.length)] ?? "A",
        ).join("");
        const expiresAt = new Date(now().getTime() + telegramCodeMs);
        await store.saveBot(connectionId, {
          code: { hash: hashOf(code), expiresAt },
          codeTries: 0,
          offered: null,
        });
        wake();
        return { code, expiresAt, bot: bot.username };
      });
    },

    async confirm(connectionId, userId) {
      const connection = await find(connectionId);
      const linked = await serial(async () => {
        const bot = await store.bot(connectionId);
        if (bot.linked !== null || bot.offered?.userId !== userId) {
          throw new CommunicationsError(
            connectionErrorCodes.telegramNotOffered,
            "That account no longer waits to be linked. Make a new code.",
          );
        }
        // What was sent before now is not theirs to have done.
        await store.forget(connectionId);
        await store.saveBot(connectionId, {
          offered: null,
          linked: { ...bot.offered, at: now() },
        });
        return bot.offered;
      });
      await events.publish({
        type: "telegram.linked",
        version: 1,
        connectionId,
      });
      await options.raiseNotice({
        kind: "info",
        title: `Telegram was linked to ${linked.name}, who can now message your Managers`,
        links: [
          {
            label: "Open the Connection",
            url: link(connectionPath(connectionId)),
          },
        ],
      });
      wake();
      const floors = await office.floors();
      await tell(
        connection,
        null,
        `Hello ${linked.name}. This chat is linked to AI Office.\n\n${help}${floors.length > 1 ? `\n\nChoose a Floor first: ${floors.map(({ name }) => name).join(", ")}.` : ""}`,
        "/",
      ).catch(report);
      return infoOf(connectionId, await store.bot(connectionId));
    },

    async refuse(connectionId) {
      await find(connectionId);
      await serial(() =>
        store.saveBot(connectionId, {
          offered: null,
          code: null,
          codeTries: 0,
        }),
      );
      return infoOf(connectionId, await store.bot(connectionId));
    },

    async unlink(connectionId) {
      await find(connectionId);
      const was = await serial(async () => {
        const { linked } = await store.bot(connectionId);
        await store.saveBot(connectionId, {
          linked: null,
          offered: null,
          code: null,
          codeTries: 0,
          floorId: null,
        });
        await store.forget(connectionId);
        return linked;
      });
      await connections.skipPending(
        connectionId,
        "The Telegram account was unlinked before it was sent.",
      );
      if (was !== null) {
        await events.publish({
          type: "telegram.unlinked",
          version: 1,
          connectionId,
        });
      }
      return infoOf(connectionId, await store.bot(connectionId));
    },

    async needs() {
      const connection = await connectionOf();
      if (connection === undefined) {
        return ["Add a Telegram Connection first."];
      }
      return (await store.bot(connection.id)).linked === null
        ? ["Link your Telegram account to the bot first, on its Connection."]
        : [];
    },

    async connectionId() {
      return (await connectionOf())?.id;
    },

    collect,
    sendRounds: () => sendRounds(),

    async settled() {
      while (working.size > 0) {
        await Promise.all(working);
      }
      await rounds;
    },

    start() {
      const stop = new AbortController();
      stopping = stop;
      running = recover()
        .catch(report)
        .then(() => loop(stop));
      timer = setInterval(() => {
        void sendRounds();
      }, idleMs);
      timer.unref();
    },

    async stop() {
      clearInterval(timer);
      stopping?.abort();
      wake();
      await running;
      await rounds;
    },

    wake,
  };
}
