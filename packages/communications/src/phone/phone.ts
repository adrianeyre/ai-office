import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import {
  configChanged,
  settingChanges,
  type EventBus,
} from "@ai-office/events";
import {
  callResultText,
  connectionErrorCodes,
  createRedactor,
  isInternalHost,
  phoneCallPath,
  spendPeriodBounds,
  twilioCredentialsSchema,
  type CallKind,
  type CallResult,
  type NewNotice,
  type OutboundMessage,
  type PhoneSettingsRequest,
  type Redactor,
  type TwilioCredentials,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import {
  CommunicationsError,
  connectionCredentialsContext,
} from "../communications.ts";
import {
  connectionOfNotice,
  connectionPath,
  officeUrl,
  passesFloors,
  type NoticeView,
} from "../messages.ts";
import type { OutsideOffice, OutsideQuestion } from "../outside.ts";
import { isQuiet } from "../schedule.ts";
import type { CommunicationsStore, ConnectionRecord } from "../store.ts";
import { DeliverySkippedError } from "../transports/transport.ts";
import type { PhoneOutlet } from "../transports/twilio.ts";
import {
  longestCallSeconds,
  TwilioSilentError,
  type TwilioApi,
  type TwilioOutcome,
} from "../twilio-api.ts";
import type {
  AskedQuestion,
  PhoneCallRecord,
  PhoneSettingsRecord,
  PhoneStore,
} from "./store.ts";
import {
  asksPin,
  isSignedByTwilio,
  listens,
  saysAndEnds,
  spoken,
  tellsTwice,
  waitsForKey,
} from "./twiml.ts";

// Texts and calls (their PRD, FR-720 to FR-738; ADR 0043). AI Office only
// ever texts and rings the Owner's one confirmed number, and only for what
// they ticked. Nothing is taken from anybody who rings it.
//
// A call that may ask says "This is AI Office. Please enter your PIN.", and
// nothing about the work until the PIN is right. It then tells of what
// waits, by its Floor and kind, asks one question at a time, reads the
// answer back, and gives it only once 1 is pressed. What an answer can do is
// what `OutsideOffice` has: it has no way to approve, merge, deploy, release
// or change a setting, whatever is said or pressed. Without a public HTTPS
// address, or a PIN, a call only tells.
//
// Twilio's requests are believed only when signed with the account's secret,
// for a call that is still going, at the address made for that call, and for
// the step it is at: each step is taken once, so a request sent again is
// refused. Everything about a call is kept, so a restart in the middle of
// one carries on. The number, the PIN, and what was said are never logged.

/** The context the Owner's number is sealed with. */
export const phoneNumberContext = (connectionId: string): string =>
  `phone.number:${connectionId}`;
/** The context what was heard on a call is sealed with. */
export const phoneHeardContext = (callId: string): string =>
  `phone.heard:${callId}`;

/** A code sent to a number works this long, and for this many tries. */
export const phoneCodeMs = 10 * 60 * 1000;
export const phoneCodeTries = 5;
/** At most this many codes are sent an hour. */
export const phoneCodesAnHour = 5;
/** How many wrong PINs end a call (FR-730). */
export const pinTriesAllowed = 3;
/** A call not answered is tried once more after this long (FR-728). */
export const secondCallMs = 5 * 60 * 1000;
/** The longest question that is asked; a longer one is told (FR-732). */
export const longestAskedQuestion = 500;
/** A Notice older than this when it is first seen never rings. */
const oldNoticeMs = 24 * 60 * 60 * 1000;
/** A Notice is looked at once whatever raised it has finished with it. */
const settleNoticeMs = 5000;
/** The longest a call can be going: its ringing, its five minutes, and a bit. */
const longestGoingMs = (longestCallSeconds + 120) * 1000;
/** How long after placing one Twilio is asked how it went. */
const askAfterMs = 40_000;
/** Twilio's price is waited for this long; then the estimate stands. */
const priceWaitMs = 24 * 60 * 60 * 1000;
const keptMs = 30 * 24 * 60 * 60 * 1000;
/** The most Notices one call tells of by name. */
const mostTold = 5;
/** The most of an answer that is kept. */
const longestAnswer = 1000;

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** The Paid Features' part these need. */
export interface PhonePaid {
  isOn(feature: "texts" | "calls"): Promise<boolean>;
  reserve(
    feature: "texts" | "calls",
    usd: number | undefined,
  ): Promise<
    | { readonly ok: true; readonly id: string }
    | {
        readonly ok: false;
        readonly refusal: { readonly message: string };
      }
  >;
  settle(id: string, usd: number): Promise<void>;
  release(id: string): Promise<void>;
  countBetween(
    feature: "texts" | "calls",
    from: Date,
    to: Date,
  ): Promise<number>;
}

/** A Notice, as much as decides whether it rings. */
export type PhoneNotice = NoticeView & { readonly createdAt: Date };

/** One of Twilio's requests about a call (FR-735). */
export interface TwilioRequest {
  readonly address: string;
  /** The number of the step, or `ended`. */
  readonly step: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly signature: string;
}

export type TwilioAnswer =
  { readonly outcome: "refused" } | { readonly outcome: "said"; twiml: string };

/** The Owner's number and what may ring, as the settings show it. */
export interface PhoneView extends Pick<
  PhoneSettingsRecord,
  | "callKinds"
  | "waitMinutes"
  | "callsPerDay"
  | "textsPerDay"
  | "textPriceUsd"
  | "callMinutePriceUsd"
> {
  readonly number: {
    readonly hint: string;
    readonly confirmed: boolean;
  } | null;
  readonly codeExpiresAt: Date | null;
  readonly pinSet: boolean;
  /** Why calls only tell; null when they may ask (FR-736). */
  readonly onlyTells: string | null;
}

export interface Phone {
  /** What the Connection's transport asks. */
  readonly outlet: PhoneOutlet;
  view(connectionId: string): Promise<PhoneView>;
  /** Keeps a number, sealed, and sends it a code; it counts once entered. */
  setNumber(connectionId: string, number: string): Promise<PhoneView>;
  confirmNumber(connectionId: string, code: string): Promise<PhoneView>;
  removeNumber(connectionId: string): Promise<PhoneView>;
  setPin(connectionId: string, pin: string): Promise<PhoneView>;
  change(
    connectionId: string,
    changes: PhoneSettingsRequest,
  ): Promise<PhoneView>;
  /** Places one test call now (FR-720). */
  testCall(connectionId: string): Promise<PhoneView>;
  /** One of Twilio's requests: what to say next, or a refusal. */
  take(request: TwilioRequest): Promise<TwilioAnswer>;
  /** What a feature still needs before its switch is turned on. */
  needs(feature: "texts" | "calls"): Promise<readonly string[]>;
  connectionId(): Promise<string | undefined>;
  /** Looks once at what waits, what is going, and what has no price yet. */
  look(): Promise<void>;
  /** Waits for what goes on after a request was answered. */
  settled(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export interface PhoneOptions {
  readonly store: PhoneStore;
  readonly connections: Pick<
    CommunicationsStore,
    "connections" | "connection" | "addDelivery" | "updateDelivery"
  >;
  readonly api: TwilioApi;
  readonly office: Pick<OutsideOffice, "waiting" | "answerIssue">;
  readonly notices: {
    open(): Promise<readonly PhoneNotice[]>;
    raise(notice: NewNotice): Promise<{ readonly id: string }>;
  };
  /** Whether a Notice says that a production Deployment failed. */
  readonly isFailedDeployment: (notice: PhoneNotice) => Promise<boolean>;
  readonly floorName: (floorId: string) => Promise<string | undefined>;
  readonly paid: PhonePaid;
  /** Hashes the PIN, slowly and with a salt, as the password is. */
  readonly pins: {
    hash(pin: string): Promise<string>;
    verify(hash: string, pin: string): Promise<boolean>;
  };
  readonly encryptor: Encryptor;
  readonly events: Pick<EventBus, "publish" | "subscribe">;
  /** The Office's time zone, whose days the daily limits are. */
  readonly timeZone: () => Promise<string>;
  /** US dollars to one of `currency`; undefined when no rate is known. */
  readonly usdPer: (currency: string) => Promise<number | undefined>;
  readonly publicUrl: string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
  readonly pollMs?: number;
  /** How long Twilio is kept waiting for an answer to be given. */
  readonly answerWithinMs?: number;
}

/** Why AI Office cannot be reached by Twilio; undefined when it can. */
export function whyNotPublic(publicUrl: string): string | undefined {
  const url = new URL(publicUrl);
  return url.protocol !== "https:"
    ? "Calls only tell, as AI Office's address (PUBLIC_URL) is not https."
    : isInternalHost(url.hostname)
      ? "Calls only tell, as AI Office's address (PUBLIC_URL) is inside your own network, where Twilio cannot reach it."
      : undefined;
}

/** Twilio's words for a call that is over, and never got through. */
const neverAnswered = new Set(["busy", "no-answer", "failed", "canceled"]);

/** The results that are a call well placed, in its log. */
const wentWell = new Set<CallResult>([
  "told",
  "nothing_waiting",
  "answered",
  "left_waiting",
  "tested",
]);

export function createPhone(options: PhoneOptions): Phone {
  const { store, connections, api, office, paid, encryptor, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const pollMs = options.pollMs ?? 15_000;
  const answerWithinMs = options.answerWithinMs ?? 8000;
  const report = (error: unknown): void => {
    options.onError?.(error);
  };
  const connectionUrl = (id: string): string =>
    officeUrl(options.publicUrl, connectionPath(id));

  // Counting a day's texts and calls, and then sending one more, happens
  // one at a time, so however many are asked for at once none passes a limit.
  let previous: Promise<unknown> = Promise.resolve();
  const serial = <Result>(task: () => Promise<Result>): Promise<Result> => {
    const result = previous.then(task);
    previous = result.catch(() => undefined);
    return result;
  };

  /** What goes on after Twilio was answered. */
  const working = new Set<Promise<unknown>>();
  const inBackground = (task: Promise<unknown>): void => {
    const tracked = task.catch(report).finally(() => {
      working.delete(tracked);
    });
    working.add(tracked);
  };
  /** The answers being given now, by their call. */
  const answering = new Map<string, Promise<unknown>>();
  /** When each price was last asked for: less and less often. */
  const priceAsked = new Map<string, number>();
  /** When codes were sent, for the hour's limit. */
  let codesSent: number[] = [];

  const connectionOf = async (): Promise<ConnectionRecord | undefined> =>
    (await connections.connections()).find(({ type }) => type === "twilio");

  const find = async (connectionId: string): Promise<ConnectionRecord> => {
    const connection = await connections.connection(connectionId);
    if (connection?.type !== "twilio") {
      throw new CommunicationsError(
        connectionErrorCodes.connectionNotFound,
        `There is no Twilio Connection "${connectionId}".`,
      );
    }
    return connection;
  };

  const accountOf = (connection: ConnectionRecord): TwilioCredentials => {
    const account = twilioCredentialsSchema.parse(
      JSON.parse(
        encryptor.decrypt(
          connection.credentials,
          connectionCredentialsContext(connection.id),
        ),
      ),
    );
    redactor.register(account.authToken);
    return account;
  };

  /** The Owner's number, once confirmed; kept out of everything logged. */
  const numberOf = (
    connectionId: string,
    settings: PhoneSettingsRecord,
  ): string | undefined => {
    if (settings.number === null || settings.numberConfirmedAt === null) {
      return undefined;
    }
    const number = encryptor.decrypt(
      settings.number,
      phoneNumberContext(connectionId),
    );
    redactor.register(number);
    return number;
  };

  const today = async () =>
    spendPeriodBounds("daily", now(), await options.timeZone());

  const onlyTells = (settings: PhoneSettingsRecord): string | null =>
    whyNotPublic(options.publicUrl) ??
    (settings.pinHash === null ? "Calls only tell until you set a PIN." : null);

  const viewOf = async (connectionId: string): Promise<PhoneView> => {
    const settings = await store.settings(connectionId);
    return {
      number:
        settings.numberHint === null
          ? null
          : {
              hint: settings.numberHint,
              confirmed: settings.numberConfirmedAt !== null,
            },
      codeExpiresAt:
        settings.code !== null && settings.code.expiresAt > now()
          ? settings.code.expiresAt
          : null,
      pinSet: settings.pinHash !== null,
      callKinds: settings.callKinds,
      waitMinutes: settings.waitMinutes,
      callsPerDay: settings.callsPerDay,
      textsPerDay: settings.textsPerDay,
      textPriceUsd: settings.textPriceUsd,
      callMinutePriceUsd: settings.callMinutePriceUsd,
      onlyTells: onlyTells(settings),
    };
  };

  const notReady = (message: string) =>
    new CommunicationsError(connectionErrorCodes.phoneNotReady, message);

  /** What a text or a call says of itself in the Connection's log. */
  const logged = (
    connectionId: string,
    title: string,
    at: Date,
    test: boolean,
  ): OutboundMessage => ({
    kind: test ? "test" : "action_notice",
    title,
    floor: null,
    aiOfficeUrl: connectionUrl(connectionId),
    githubUrl: null,
    occurredAt: at.toISOString(),
  });

  /** Texts, counted before it goes; `skipped` is thrown when it may not. */
  const sendText = async (
    connectionId: string,
    deliveryId: string,
    account: TwilioCredentials,
    number: string,
    body: string,
    price: number | null,
  ): Promise<string> => {
    const use = await paid.reserve("texts", price ?? undefined);
    if (!use.ok) {
      throw new DeliverySkippedError(use.refusal.message);
    }
    try {
      const { sid } = await api.text(account, number, body);
      await store.addText({
        deliveryId,
        connectionId,
        sid,
        useId: use.id,
        sentAt: now(),
      });
      return sid;
    } catch (error) {
      if (!(error instanceof TwilioSilentError)) {
        await paid.release(use.id);
      }
      throw error;
    }
  };

  const outlet: PhoneOutlet = {
    text: (account, delivery, body) =>
      serial(async () => {
        const settings = await store.settings(delivery.connectionId);
        const number = numberOf(delivery.connectionId, settings);
        if (number === undefined) {
          throw new DeliverySkippedError("Your number is not confirmed yet.");
        }
        const { from, to } = await today();
        if (
          (await paid.countBetween("texts", from, to)) >= settings.textsPerDay
        ) {
          throw new DeliverySkippedError(
            `Today's limit of ${String(settings.textsPerDay)} texts was reached.`,
          );
        }
        return {
          externalId: await sendText(
            delivery.connectionId,
            delivery.id,
            account,
            number,
            body,
            settings.textPriceUsd,
          ),
        };
      }),
  };

  // What a call says.

  const floorText = async (floorId: string | null): Promise<string> =>
    floorId === null
      ? "in the Office"
      : `on ${(await options.floorName(floorId)) ?? "a Floor"}`;

  /** The Floor and the kind of Notice, and no more (FR-728, FR-736). */
  const toldText = async (
    kind: CallKind,
    floorId: string | null,
  ): Promise<string> => {
    const where = await floorText(floorId);
    switch (kind) {
      case "failed_deployments":
        return `A production Deployment failed ${where}.`;
      case "production_errors":
        return `There is a new Production Error ${where}.`;
      case "questions":
        return `A question is waiting ${where}.`;
      case "other_actions":
        return `A Notice needs you ${where}.`;
    }
  };

  const toldOf = async (
    notices: readonly { readonly kind: CallKind; floorId: string | null }[],
  ): Promise<string[]> => {
    const texts: string[] = [];
    for (const { kind, floorId } of notices.slice(0, mostTold)) {
      texts.push(await toldText(kind, floorId));
    }
    return notices.length > mostTold
      ? [...texts, `And ${String(notices.length - mostTold)} more.`]
      : texts;
  };

  /** A question as it is read out. */
  const questionText = (question: OutsideQuestion): string =>
    question.questions.length === 1
      ? spoken(question.questions[0]?.text ?? "")
      : question.questions
          .map(({ text }, index) => `${String(index + 1)}: ${spoken(text)}`)
          .join(" ");

  /** The Notices of `ids` that still wait, with their kinds. */
  const stillWaiting = async (ids: readonly string[]) => {
    const open = (await options.notices.open()).filter(({ id }) =>
      ids.includes(id),
    );
    const waits = new Map(
      (await store.waits(open.map(({ id }) => id))).map((wait) => [
        wait.noticeId,
        wait,
      ]),
    );
    return open.map((notice) => ({
      id: notice.id,
      floorId: notice.floorId,
      kind: waits.get(notice.id)?.kind ?? ("other_actions" as const),
    }));
  };

  // How a call ends.

  /** Ends a call, once: its waits, its log and an event. */
  const endCall = async (callId: string, given?: CallResult): Promise<void> => {
    // An answer the Owner accepted is given before it is forgotten.
    await answering.get(callId);
    const call = await store.call(callId);
    if (call?.endedAt !== null) {
      return;
    }
    const test = call.noticeIds.length === 0 && !call.pinPassed;
    const result: CallResult =
      given ??
      call.result ??
      (call.state === "placed" ? "not_answered" : "ended_before_pin");
    const at = now();
    if (
      !(await store.updateCall(callId, {
        state: "ended",
        endedAt: at,
        heard: null,
        question: null,
        result,
      }))
    ) {
      return;
    }
    const well = wentWell.has(result);
    if (!call.pinPassed && call.noticeIds.length > 0) {
      const waits = await store.waits(call.noticeIds);
      const over = waits.filter(
        ({ calls }) => well || result === "wrong_pin" || calls >= 2,
      );
      await store.updateWaits(
        over.map(({ noticeId }) => noticeId),
        { doneAt: at },
      );
      await store.updateWaits(
        waits
          .filter((wait) => !over.includes(wait))
          .map(({ noticeId }) => noticeId),
        { dueAt: new Date(at.getTime() + secondCallMs) },
      );
    }
    if (call.deliveryId !== null) {
      const text = callResultText[result];
      await connections.addDelivery({
        id: call.deliveryId,
        connectionId: call.connectionId,
        eventId: null,
        test: test || result === "tested",
        message: logged(
          call.connectionId,
          `Call: ${text}`,
          call.placedAt,
          test || result === "tested",
        ),
        status: well ? "delivered" : "failed",
        attempts: 1,
        createdAt: call.placedAt,
        nextAttemptAt: null,
        firstAttemptAt: call.placedAt,
        lastAttemptAt: call.placedAt,
        deliveredAt: well ? at : null,
        error: well ? null : `The call was made, but ${text}.`,
        costUsd: null,
        externalId: call.sid,
      });
    }
    await events.publish({
      type: "phone.call_ended",
      version: 1,
      connectionId: call.connectionId,
      result,
    });
    if (result === "wrong_pin") {
      await options.notices.raise({
        kind: "action",
        title:
          "Three wrong PINs were entered on a call from AI Office, so it was ended",
        details:
          "Nothing about your work was said. If that was not you, somebody else may have your phone. AI Office does not ring again for what that call was about: it still waits on the Notice Board. You can change your PIN and your number on the Connection.",
        links: [
          {
            label: "Open the Connection",
            url: connectionUrl(call.connectionId),
          },
        ],
      });
    }
  };

  // The steps of a call that asks.

  const actionOf = (address: string, step: number): string =>
    officeUrl(options.publicUrl, `${phoneCallPath}/${address}/${String(step)}`);

  /** Says it, ends the call, and hangs up. */
  const finish = async (
    call: PhoneCallRecord,
    result: CallResult,
    ...texts: string[]
  ): Promise<string> => {
    await store.updateCall(call.id, { result });
    await endCall(call.id, result);
    return saysAndEnds(...texts, "Goodbye.");
  };

  /** Asks the next question that waits, after saying `before`. */
  const askNext = async (
    call: PhoneCallRecord,
    action: string,
    before: readonly string[],
    result: CallResult,
  ): Promise<string> => {
    const waiting = await office.waiting();
    for (const [index, id] of call.noticeIds.entries()) {
      const question = waiting.find(
        ({ kind, noticeId }) => kind === "issue" && noticeId === id,
      );
      if (question === undefined) {
        continue;
      }
      const asked: AskedQuestion = {
        floorId: question.floor.id,
        subject: question.subject,
        fingerprint: question.fingerprint,
        noticeId: id,
        silences: 0,
      };
      await store.updateCall(call.id, {
        state: "asking",
        question: asked,
        heard: null,
        noticeIds: call.noticeIds.slice(index + 1),
        result,
      });
      return listens(action, [
        ...before,
        `${question.floor.name} asks: ${questionText(question)}`,
        "Please say your answer.",
      ]);
    }
    return finish(call, result, ...before);
  };

  /** After the PIN: what waits is told, then asked (FR-731, FR-732). */
  const afterPin = async (
    call: PhoneCallRecord,
    action: string,
  ): Promise<string> => {
    if (call.noticeIds.length === 0) {
      return finish(
        call,
        "tested",
        "Your PIN is right. This was a test call from AI Office.",
      );
    }
    // The Owner was reached: none of these rings again.
    await store.updateWaits(call.noticeIds, { doneAt: now() });
    const open = await stillWaiting(call.noticeIds);
    if (open.length === 0) {
      return finish(
        call,
        "nothing_waiting",
        "Thank you. Nothing is waiting now.",
      );
    }
    const questions = await office.waiting();
    const askable = (id: string): boolean => {
      const question = questions.find(({ noticeId }) => noticeId === id);
      return (
        question?.kind === "issue" &&
        questionText(question).length <= longestAskedQuestion
      );
    };
    const told = open.filter(({ id }) => !askable(id));
    const long = told.some(({ kind }) => kind === "questions");
    return askNext(
      { ...call, noticeIds: open.map(({ id }) => id).filter(askable) },
      action,
      [
        "Thank you.",
        ...(await toldOf(told)),
        ...(told.length === 0
          ? []
          : [
              long
                ? "A question is too long to ask here. Open AI Office to see it."
                : "Open AI Office to see more.",
            ]),
      ],
      "told",
    );
  };

  /** The same question again. */
  const askAgain = async (
    call: PhoneCallRecord,
    action: string,
    before: string,
    silences: number,
  ): Promise<string> => {
    const { question } = call;
    const still = (await office.waiting()).find(
      ({ subject, fingerprint, floor }) =>
        subject === question?.subject &&
        fingerprint === question.fingerprint &&
        floor.id === question.floorId,
    );
    if (question === null || still === undefined) {
      return askNext(
        call,
        action,
        ["That question is no longer waiting. Nothing was changed."],
        call.result ?? "nothing_waiting",
      );
    }
    await store.updateCall(call.id, {
      state: "asking",
      heard: null,
      question: { ...question, silences },
    });
    return listens(action, [
      before,
      `${still.floor.name} asks: ${questionText(still)}`,
      "Please say your answer.",
    ]);
  };

  const leaves = (
    call: PhoneCallRecord,
    action: string,
    before: string,
  ): Promise<string> =>
    askNext(
      call,
      action,
      [before],
      call.result === "answered" ? "answered" : "left_waiting",
    );

  /** Gives an accepted answer, as the same answer in AI Office (FR-733). */
  const give = async (
    callId: string,
    question: AskedQuestion,
    answer: string,
    before: CallResult | null,
  ): Promise<"answered" | "gone" | "failed"> => {
    let given: "answered" | "gone" | "failed";
    try {
      given = (await office.answerIssue(question, answer, "phone")).outcome;
    } catch (error) {
      report(error);
      given = "failed";
    }
    await store
      .updateCall(callId, {
        heard: null,
        result:
          given === "answered" || before === "answered"
            ? "answered"
            : given === "gone"
              ? "nothing_waiting"
              : "left_waiting",
      })
      .catch(report);
    return given;
  };

  /** Tells of an answer that came to nothing after the call moved on. */
  const tellLate = async (outcome: "answered" | "gone" | "failed") => {
    if (outcome !== "answered") {
      await options.notices.raise({
        kind: "action",
        title:
          outcome === "gone"
            ? "The answer you gave by phone changed nothing, as the question no longer waited"
            : "The answer you gave by phone could not be kept: answer the question in AI Office",
      });
    }
  };

  const accept = async (
    call: PhoneCallRecord,
    action: string,
    heard: string,
  ): Promise<string> => {
    const { question } = call;
    if (question === null) {
      return finish(call, "nothing_waiting", "Nothing is waiting now.");
    }
    // Kept as accepted first, so that a restart now still gives it.
    await store.updateCall(call.id, {
      question: { ...question, accepted: true },
      result: "answered",
    });
    const giving = give(call.id, question, heard, call.result).finally(() => {
      answering.delete(call.id);
    });
    answering.set(call.id, giving);
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      giving,
      new Promise<"slow">((resolve) => {
        timer = setTimeout(() => {
          resolve("slow");
        }, answerWithinMs);
      }),
    ]);
    clearTimeout(timer);
    if (outcome === "slow") {
      // Triage reads it with a Model, which can take longer than Twilio
      // waits. The call ends; the answer does not.
      inBackground(
        giving.then(async (late) => {
          await tellLate(late);
          await endCall(call.id);
        }),
      );
      return saysAndEnds("Thank you. Your answer is being given.", "Goodbye.");
    }
    if (outcome === "gone") {
      const result =
        call.result === "answered" ? "answered" : "nothing_waiting";
      return askNext(
        call,
        action,
        ["That question is no longer waiting. Nothing was changed."],
        result,
      );
    }
    if (outcome === "failed") {
      await tellLate(outcome);
      return leaves(
        call,
        action,
        "Something went wrong, and your answer may not have been kept. Please look in AI Office.",
      );
    }
    return askNext(
      call,
      action,
      ["Thank you. Your answer was given."],
      "answered",
    );
  };

  const takeStep = async (
    call: PhoneCallRecord,
    address: string,
    fields: Readonly<Record<string, string>>,
  ): Promise<string> => {
    const action = actionOf(address, call.step + 1);
    switch (call.state) {
      case "placed":
        await store.updateCall(call.id, { state: "pin" });
        // Whoever, or whatever, picked up learns no more than this.
        return asksPin(action, "This is AI Office. Please enter your PIN.");
      case "pin": {
        const { pinHash } = await store.settings(call.connectionId);
        const digits = fields["Digits"] ?? "";
        if (
          pinHash !== null &&
          /^\d{6}$/.test(digits) &&
          (await options.pins.verify(pinHash, digits))
        ) {
          await store.updateCall(call.id, { pinPassed: true, result: "told" });
          return afterPin({ ...call, pinPassed: true }, action);
        }
        const pinTries = call.pinTries + 1;
        await store.updateCall(call.id, { pinTries });
        if (pinTries >= pinTriesAllowed) {
          return finish(call, "wrong_pin", "That PIN is not right.");
        }
        return asksPin(action, "That PIN is not right. Please try again.");
      }
      case "asking": {
        const heard = redactor
          .redactText((fields["SpeechResult"] ?? "").trim())
          .slice(0, longestAnswer);
        if (heard === "") {
          const silences = (call.question?.silences ?? 0) + 1;
          return silences >= 2
            ? leaves(call, action, "I still did not hear you, so it waits.")
            : askAgain(call, action, "I did not hear anything.", silences);
        }
        await store.updateCall(call.id, {
          state: "confirming",
          heard: encryptor.encrypt(heard, phoneHeardContext(call.id)),
        });
        return waitsForKey(action, readBack(heard));
      }
      case "confirming": {
        const heard =
          call.heard === null
            ? ""
            : encryptor.decrypt(call.heard, phoneHeardContext(call.id));
        // Only a key counts: whatever is said here does nothing.
        switch (fields["Digits"]) {
          case "1":
            return accept(call, action, heard);
          case "2":
            return askAgain(call, action, "Again.", 0);
          case "3":
            return leaves(call, action, "It waits.");
          case undefined:
          case "":
            return leaves(call, action, "No key was pressed, so it waits.");
          default:
            return waitsForKey(action, readBack(heard));
        }
      }
      case "ended":
        return saysAndEnds();
    }
  };

  const readBack = (heard: string): string[] => [
    "I heard:",
    spoken(heard),
    "Press 1 to give that answer, 2 to say it again, or 3 to leave it waiting.",
  ];

  // Placing a call.

  const place = async (
    connection: ConnectionRecord,
    noticeIds: readonly string[],
  ): Promise<void> => {
    const settings = await store.settings(connection.id);
    const number = numberOf(connection.id, settings);
    if (number === undefined) {
      throw notReady("Confirm your number first.");
    }
    const { from, to } = await today();
    if ((await paid.countBetween("calls", from, to)) >= settings.callsPerDay) {
      throw notReady(
        `Today's limit of ${String(settings.callsPerDay)} calls was reached.`,
      );
    }
    if ((await store.going()).length > 0) {
      throw notReady("A call is going on already.");
    }
    const account = accountOf(connection);
    const asks = onlyTells(settings) === null;
    const told = asks ? [] : await toldOf(await stillWaiting(noticeIds));
    const use = await paid.reserve(
      "calls",
      settings.callMinutePriceUsd === null
        ? undefined
        : (settings.callMinutePriceUsd * longestCallSeconds) / 60,
    );
    if (!use.ok) {
      throw notReady(use.refusal.message);
    }
    const address = randomBytes(32).toString("base64url");
    const id = `call-${randomUUID()}`;
    const added = await store.addCall({
      id,
      connectionId: connection.id,
      addressHash: hashOf(address),
      sid: null,
      noticeIds,
      asks,
      state: "placed",
      step: 0,
      pinTries: 0,
      pinPassed: false,
      question: null,
      heard: null,
      result: null,
      useId: use.id,
      deliveryId: `delivery-${randomUUID()}`,
      placedAt: now(),
      endedAt: null,
    });
    if (!added) {
      await paid.release(use.id);
      throw notReady("A call is going on already.");
    }
    // Counted before it is placed: AI Office stopping here rings once less.
    await store.updateWaits(noticeIds, { rang: true });
    try {
      const { sid } = await api.call(
        account,
        number,
        asks
          ? {
              kind: "asks",
              url: actionOf(address, 0),
              statusUrl: officeUrl(
                options.publicUrl,
                `${phoneCallPath}/${address}/ended`,
              ),
            }
          : {
              kind: "tells",
              twiml: tellsTwice(
                noticeIds.length === 0
                  ? "This is AI Office. This is a test call."
                  : `This is AI Office. ${told.join(" ")} Open AI Office to see more.`,
              ),
            },
      );
      await store.updateCall(id, { sid });
    } catch (error) {
      if (!(error instanceof TwilioSilentError)) {
        await store.updateCall(id, { useId: null });
        await paid.release(use.id);
      }
      await endCall(id, "not_placed");
      throw error;
    }
  };

  // What is looked at every few seconds.

  /** The kind a Notice rings as, if it is one that may ring at all. */
  const kindOf = async (
    notice: PhoneNotice,
    questions: readonly OutsideQuestion[],
  ): Promise<CallKind> =>
    questions.some(({ noticeId }) => noticeId === notice.id)
      ? "questions"
      : (await options.isFailedDeployment(notice))
        ? "failed_deployments"
        : "other_actions";

  /** Rings for what is due, all of it in one call (FR-725 to FR-728). */
  const ring = async (connection: ConnectionRecord): Promise<void> => {
    const settings = await store.settings(connection.id);
    if (
      connection.paused ||
      settings.callKinds.length === 0 ||
      settings.numberConfirmedAt === null ||
      !(await paid.isOn("calls"))
    ) {
      return;
    }
    const at = now();
    const { rules } = connection;
    const notices = (await options.notices.open()).filter(
      (notice) =>
        notice.kind === "action" &&
        connectionOfNotice(notice) !== connection.id &&
        passesFloors(rules, notice) &&
        at.getTime() - notice.createdAt.getTime() >= settleNoticeMs,
    );
    if (notices.length === 0) {
      return;
    }
    const known = new Map(
      (await store.waits(notices.map(({ id }) => id))).map((wait) => [
        wait.noticeId,
        wait,
      ]),
    );
    const fresh = notices.filter(
      ({ id, createdAt }) =>
        !known.has(id) && at.getTime() - createdAt.getTime() < oldNoticeMs,
    );
    const questions = fresh.length === 0 ? [] : await office.waiting();
    const firstDue = ({ createdAt }: PhoneNotice): Date =>
      new Date(createdAt.getTime() + settings.waitMinutes * 60_000);
    for (const notice of fresh) {
      const kind = await kindOf(notice, questions);
      if (settings.callKinds.includes(kind)) {
        const wait = {
          noticeId: notice.id,
          kind,
          dueAt: firstDue(notice),
          calls: 0,
          doneAt: null,
        };
        await store.addWait(wait);
        known.set(notice.id, wait);
      }
    }
    const due = notices.filter((notice) => {
      const wait = known.get(notice.id);
      return (
        wait?.doneAt === null &&
        wait.calls < 2 &&
        settings.callKinds.includes(wait.kind) &&
        // The wait the Owner sets now is the one that counts.
        (wait.calls === 0 ? firstDue(notice) : wait.dueAt) <= at
      );
    });
    if (
      due.length === 0 ||
      (rules.quietHours !== undefined && isQuiet(rules.quietHours, at)) ||
      (await store.going()).length > 0
    ) {
      return;
    }
    const { from, to } = await today();
    if ((await paid.countBetween("calls", from, to)) >= settings.callsPerDay) {
      return;
    }
    await place(
      connection,
      due.map(({ id }) => id),
    ).catch((error: unknown) => {
      // Its limit reached, or one going already: it still waits.
      if (!(error instanceof CommunicationsError)) {
        throw error;
      }
    });
  };

  /** How the calls going now went, when Twilio did not say. */
  const follow = async (): Promise<void> => {
    for (const call of await store.going()) {
      const age = now().getTime() - call.placedAt.getTime();
      if (age < askAfterMs || answering.has(call.id)) {
        continue;
      }
      const connection = await connections.connection(call.connectionId);
      const outcome =
        call.sid === null || connection === undefined
          ? undefined
          : await api
              .callOutcome(accountOf(connection), call.sid)
              .catch((error: unknown) => {
                report(error);
                return undefined;
              });
      if (outcome === undefined) {
        if (call.sid === null || age > longestGoingMs) {
          await endCall(call.id, call.sid === null ? "not_placed" : undefined);
        }
      } else if (neverAnswered.has(outcome.status)) {
        await endCall(call.id, "not_answered");
      } else if (outcome.status === "completed" || age > longestGoingMs) {
        await endCall(
          call.id,
          call.asks
            ? undefined
            : call.noticeIds.length === 0
              ? "tested"
              : "told",
        );
      }
    }
  };

  const usdOf = async (outcome: TwilioOutcome): Promise<number | undefined> => {
    if (outcome.costUsd !== undefined) {
      return outcome.costUsd;
    }
    if (outcome.cost !== undefined && outcome.currency !== undefined) {
      const rate = await options.usdPer(outcome.currency);
      return rate === undefined ? undefined : outcome.cost * rate;
    }
    return neverAnswered.has(outcome.status) ? 0 : undefined;
  };

  /** What texts and calls came to, once Twilio says (FR-737, FR-738). */
  const price = async (): Promise<void> => {
    const settle = async (
      of: {
        readonly connectionId: string;
        readonly sid: string | null;
        readonly useId: string | null;
        readonly deliveryId: string | null;
        readonly at: Date;
      },
      ask: "textOutcome" | "callOutcome",
      done: () => Promise<void>,
    ): Promise<void> => {
      const at = now().getTime();
      const asked = priceAsked.get(of.sid ?? "");
      if (asked !== undefined && at - asked < (asked - of.at.getTime()) / 2) {
        return;
      }
      if (of.sid !== null) {
        priceAsked.set(of.sid, at);
      }
      const finished = async (): Promise<void> => {
        priceAsked.delete(of.sid ?? "");
        await done();
      };
      const connection = await connections.connection(of.connectionId);
      const usd =
        of.sid === null || connection === undefined
          ? undefined
          : await api[ask](accountOf(connection), of.sid)
              .then(usdOf)
              .catch((error: unknown) => {
                report(error);
                return undefined;
              });
      if (usd !== undefined) {
        if (of.useId !== null && of.useId !== "") {
          await paid.settle(of.useId, usd);
        }
        if (of.deliveryId !== null) {
          await connections.updateDelivery(of.deliveryId, { costUsd: usd });
        }
        await finished();
      } else if (at - of.at.getTime() > priceWaitMs) {
        await finished();
      }
    };
    for (const text of await store.texts()) {
      await settle({ ...text, at: text.sentAt }, "textOutcome", () =>
        store.removeText(text.deliveryId),
      );
    }
    for (const call of await store.unpriced()) {
      await settle(
        { ...call, at: call.endedAt ?? call.placedAt },
        "callOutcome",
        () => store.priced(call.id),
      );
    }
  };

  const look = (): Promise<void> =>
    serial(async () => {
      const connection = await connectionOf();
      if (connection === undefined) {
        return;
      }
      for (const task of [follow, price, () => ring(connection)]) {
        await task().catch(report);
      }
    });

  /** A new Production Error raises no Notice by itself: one that rings does. */
  const errorFiled = (floorId: string, issue: number, url: string) =>
    serial(async () => {
      const connection = await connectionOf();
      if (
        connection === undefined ||
        !passesFloors(connection.rules, { floorId }) ||
        !(await paid.isOn("calls"))
      ) {
        return;
      }
      const settings = await store.settings(connection.id);
      if (!settings.callKinds.includes("production_errors")) {
        return;
      }
      const name = (await options.floorName(floorId)) ?? floorId;
      const { id } = await options.notices.raise({
        kind: "action",
        title: `${name} has a new Production Error: #${String(issue)}`,
        floorId,
        issue: { number: issue, url },
        details:
          "You asked to be rung for new Production Errors. Dismiss this Notice and you are not.",
      });
      await store.addWait({
        noticeId: id,
        kind: "production_errors",
        dueAt: new Date(now().getTime() + settings.waitMinutes * 60_000),
        calls: 0,
        doneAt: null,
      });
    });

  /** Gives what was accepted just before a restart, if it still waits. */
  const recover = async (): Promise<void> => {
    for (const call of await store.going()) {
      const { question } = call;
      if (question?.accepted !== true || call.heard === null) {
        continue;
      }
      const outcome = await give(
        call.id,
        question,
        encryptor.decrypt(call.heard, phoneHeardContext(call.id)),
        null,
      );
      // One that no longer waits was given just before the restart.
      if (outcome === "failed") {
        await tellLate(outcome);
      }
      await endCall(call.id);
    }
    await store.prune(new Date(now().getTime() - keptMs));
  };

  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;

  return {
    outlet,

    async view(connectionId) {
      await find(connectionId);
      return viewOf(connectionId);
    },

    async setNumber(connectionId, number) {
      const connection = await find(connectionId);
      redactor.register(number);
      await serial(async () => {
        const at = now().getTime();
        codesSent = codesSent.filter((sent) => at - sent < 60 * 60 * 1000);
        if (codesSent.length >= phoneCodesAnHour) {
          throw notReady("Too many codes were sent. Try again in an hour.");
        }
        const settings = await store.settings(connectionId);
        const code = String(randomInt(1_000_000)).padStart(6, "0");
        const body = `Your AI Office code is ${code}. It works for 10 minutes.`;
        const account = accountOf(connection);
        const deliveryId = `delivery-${randomUUID()}`;
        // The Owner asked for this one text, so it needs no switch; with
        // Texts on it counts against their limit as any other does.
        let sid: string;
        try {
          if (await paid.isOn("texts")) {
            sid = await sendText(
              connectionId,
              deliveryId,
              account,
              number,
              body,
              settings.textPriceUsd,
            );
          } else {
            ({ sid } = await api.text(account, number, body));
            // Nothing was counted for it, but the log has its cost.
            await store.addText({
              deliveryId,
              connectionId,
              sid,
              useId: "",
              sentAt: new Date(at),
            });
          }
        } catch (error) {
          throw error instanceof DeliverySkippedError
            ? notReady(error.message)
            : error;
        }
        codesSent.push(at);
        await store.saveSettings(connectionId, {
          number: encryptor.encrypt(number, phoneNumberContext(connectionId)),
          numberHint: number.slice(-3),
          numberConfirmedAt: null,
          code: {
            hash: hashOf(`${connectionId}:${code}`),
            expiresAt: new Date(at + phoneCodeMs),
          },
          codeTries: 0,
        });
        await connections.addDelivery({
          id: deliveryId,
          connectionId,
          eventId: null,
          test: true,
          message: logged(
            connectionId,
            "Text: the code for your number",
            new Date(at),
            true,
          ),
          status: "delivered",
          attempts: 1,
          createdAt: new Date(at),
          nextAttemptAt: null,
          firstAttemptAt: new Date(at),
          lastAttemptAt: new Date(at),
          deliveredAt: new Date(at),
          error: null,
          costUsd: null,
          externalId: sid,
        });
      });
      return viewOf(connectionId);
    },

    async confirmNumber(connectionId, code) {
      await find(connectionId);
      await serial(async () => {
        const settings = await store.settings(connectionId);
        const kept = settings.code;
        if (kept === null || kept.expiresAt <= now()) {
          throw new CommunicationsError(
            connectionErrorCodes.phoneCodeWrong,
            "That code no longer works. Send a new one.",
          );
        }
        if (kept.hash !== hashOf(`${connectionId}:${code}`)) {
          const tries = settings.codeTries + 1;
          await store.saveSettings(connectionId, {
            codeTries: tries,
            ...(tries >= phoneCodeTries ? { code: null } : {}),
          });
          throw new CommunicationsError(
            connectionErrorCodes.phoneCodeWrong,
            tries >= phoneCodeTries
              ? "That code is not right, and was tried too often. Send a new one."
              : "That code is not right.",
          );
        }
        await store.saveSettings(connectionId, {
          numberConfirmedAt: now(),
          code: null,
          codeTries: 0,
        });
        await events.publish({
          type: "phone.number_confirmed",
          version: 1,
          connectionId,
        });
      });
      return viewOf(connectionId);
    },

    async removeNumber(connectionId) {
      await find(connectionId);
      await serial(async () => {
        const { number } = await store.settings(connectionId);
        await store.saveSettings(connectionId, {
          number: null,
          numberHint: null,
          numberConfirmedAt: null,
          code: null,
          codeTries: 0,
        });
        if (number !== null) {
          await events.publish({
            type: "phone.number_removed",
            version: 1,
            connectionId,
          });
        }
      });
      return viewOf(connectionId);
    },

    async setPin(connectionId, pin) {
      await find(connectionId);
      await store.saveSettings(connectionId, {
        pinHash: await options.pins.hash(pin),
      });
      await events.publish({ type: "phone.pin_set", version: 1, connectionId });
      return viewOf(connectionId);
    },

    async change(connectionId, changes) {
      await find(connectionId);
      const shown = ({
        callKinds: kinds,
        waitMinutes,
        callsPerDay,
        textsPerDay,
        textPriceUsd,
        callMinutePriceUsd,
      }: PhoneSettingsRecord) => ({
        callKinds: kinds,
        waitMinutes,
        callsPerDay,
        textsPerDay,
        textPriceUsd,
        callMinutePriceUsd,
      });
      const before = await store.settings(connectionId);
      const wanted = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      ) as Partial<PhoneSettingsRecord>;
      await store.saveSettings(connectionId, wanted);
      const [was, is] = [shown(before), shown({ ...before, ...wanted })];
      const changed = settingChanges(
        was,
        is,
        Object.keys(wanted).filter(
          (key) =>
            JSON.stringify(was[key as keyof typeof was]) !==
            JSON.stringify(is[key as keyof typeof is]),
        ),
        { prefix: "phone." },
      );
      if (changed.length > 0) {
        await events.publish(configChanged({ scope: "office" }, changed));
      }
      return viewOf(connectionId);
    },

    async testCall(connectionId) {
      const connection = await find(connectionId);
      await serial(() => place(connection, []));
      return viewOf(connectionId);
    },

    async take({ address, step, fields, signature }) {
      const refused = { outcome: "refused" as const };
      if (
        !/^[\w-]{43}$/.test(address) ||
        !/^(?:0|[1-9]\d{0,2}|ended)$/.test(step)
      ) {
        return refused;
      }
      const call = await store.callAt(hashOf(address));
      const connection =
        call === undefined
          ? undefined
          : await connections.connection(call.connectionId);
      if (call === undefined || connection === undefined) {
        return refused;
      }
      const account = accountOf(connection);
      if (
        !isSignedByTwilio(
          account.authToken,
          officeUrl(options.publicUrl, `${phoneCallPath}/${address}/${step}`),
          fields,
          signature,
        ) ||
        fields["AccountSid"] !== account.accountSid
      ) {
        return refused;
      }
      const sid = fields["CallSid"] ?? "";
      if (
        !call.asks ||
        call.endedAt !== null ||
        now().getTime() - call.placedAt.getTime() > longestGoingMs ||
        !/^CA[0-9a-fA-F]{32}$/.test(sid) ||
        // It may ask before AI Office was told what it calls the call.
        (call.sid !== null && call.sid !== sid)
      ) {
        return refused;
      }
      if (step === "ended") {
        await store.updateCall(call.id, { sid });
        inBackground(
          endCall(
            call.id,
            neverAnswered.has(fields["CallStatus"] ?? "")
              ? "not_answered"
              : undefined,
          ),
        );
        return { outcome: "said", twiml: saysAndEnds() };
      }
      if (!(await store.takeStep(call.id, Number(step)))) {
        return refused;
      }
      if (call.sid === null) {
        await store.updateCall(call.id, { sid });
      }
      if (!(await paid.isOn("calls"))) {
        inBackground(endCall(call.id));
        return { outcome: "said", twiml: saysAndEnds("Goodbye.") };
      }
      // Read again: only what is kept now decides what it is asked.
      const taken = await store.call(call.id);
      return taken === undefined
        ? refused
        : {
            outcome: "said",
            twiml: await takeStep(
              { ...taken, step: Number(step) },
              address,
              fields,
            ),
          };
    },

    async needs(feature) {
      const connection = await connectionOf();
      if (connection === undefined) {
        return ["Connect Twilio first, under Connections."];
      }
      const settings = await store.settings(connection.id);
      return [
        ...(settings.numberConfirmedAt === null
          ? ["Confirm your number on the Twilio Connection."]
          : []),
        ...(feature === "texts" && settings.textPriceUsd === null
          ? ["Give the price of a text on the Twilio Connection."]
          : []),
        ...(feature === "calls" && settings.callMinutePriceUsd === null
          ? ["Give the price of a minute's call on the Twilio Connection."]
          : []),
      ];
    },

    connectionId: async () => (await connectionOf())?.id,
    look,

    async settled() {
      while (working.size > 0) {
        await Promise.all(working);
      }
      await previous;
    },

    start() {
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (event.type === "production_error.filed") {
            errorFiled(event.floorId, event.issue, event.url).catch(report);
          }
        },
        { types: ["production_error.filed"] },
      );
      inBackground(recover());
      timer = setInterval(() => {
        void look().catch(report);
      }, pollMs);
      timer.unref();
    },

    async stop() {
      clearInterval(timer);
      unsubscribe?.();
      await Promise.all(working);
      await previous;
    },
  };
}
