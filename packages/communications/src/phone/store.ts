import {
  phoneCalls,
  phoneSettings,
  phoneTexts,
  phoneWaits,
  type Database,
} from "@ai-office/db";
import {
  callKinds,
  callResults,
  type CallKind,
  type CallResult,
} from "@ai-office/shared";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";

// Where texts and calls are kept, beside the Twilio Connection (Texts and
// calls PRD, FR-720 to FR-738): the Owner's number and Phone PIN, the
// Notices that may ring, each call, and the texts whose price is still to
// come. In the `phone_*` tables, or memory for tests.

export interface PhoneSettingsRecord {
  /** Sealed; null for none. */
  readonly number: string | null;
  /** Its last three digits. */
  readonly numberHint: string | null;
  /** Null until its code was entered: it does not count before (FR-721). */
  readonly numberConfirmedAt: Date | null;
  /** The code sent to it, as a hash; null for none. */
  readonly code: { readonly hash: string; readonly expiresAt: Date } | null;
  readonly codeTries: number;
  /** The Phone PIN, only ever as a hash (FR-722). */
  readonly pinHash: string | null;
  readonly callKinds: readonly CallKind[];
  readonly waitMinutes: number;
  readonly callsPerDay: number;
  readonly textsPerDay: number;
  readonly textPriceUsd: number | null;
  readonly callMinutePriceUsd: number | null;
}

export const newPhoneSettings: PhoneSettingsRecord = {
  number: null,
  numberHint: null,
  numberConfirmedAt: null,
  code: null,
  codeTries: 0,
  pinHash: null,
  callKinds: [],
  waitMinutes: 15,
  callsPerDay: 5,
  textsPerDay: 20,
  textPriceUsd: null,
  callMinutePriceUsd: null,
};

/** What a call is asking now. */
export interface AskedQuestion {
  readonly floorId: string;
  readonly subject: string;
  readonly fingerprint: string;
  readonly noticeId: string;
  /** How many times in a row nothing was heard. */
  readonly silences: number;
  /** Set once 1 was pressed, until the answer is given. */
  readonly accepted?: boolean;
}

export const callStates = [
  "placed",
  "pin",
  "asking",
  "confirming",
  "ended",
] as const;
export type CallState = (typeof callStates)[number];

export interface PhoneCallRecord {
  readonly id: string;
  readonly connectionId: string;
  /** Of the address made for it: the address itself is not kept. */
  readonly addressHash: string;
  /** Twilio's name for it; null until it is known. */
  readonly sid: string | null;
  /** The Notices it is about, and still has to tell; none for a test. */
  readonly noticeIds: readonly string[];
  /** Whether it may ask, or only tells (FR-736). */
  readonly asks: boolean;
  readonly state: CallState;
  /** How many of Twilio's requests it took: each names the one it is. */
  readonly step: number;
  readonly pinTries: number;
  readonly pinPassed: boolean;
  readonly question: AskedQuestion | null;
  /** What was heard and is not accepted yet, sealed. */
  readonly heard: string | null;
  readonly result: CallResult | null;
  /** What it was reserved as; null once Twilio gave its price. */
  readonly useId: string | null;
  readonly deliveryId: string | null;
  readonly placedAt: Date;
  readonly endedAt: Date | null;
}
export type PhoneCallChanges = Partial<
  Omit<PhoneCallRecord, "id" | "connectionId" | "addressHash" | "placedAt">
>;

/** A Notice that may ring. */
export interface PhoneWaitRecord {
  readonly noticeId: string;
  readonly kind: CallKind;
  readonly dueAt: Date;
  /** How often it rang: at most twice (FR-728). */
  readonly calls: number;
  /** Set once it never rings again. */
  readonly doneAt: Date | null;
}

/** A text whose price is still to come. */
export interface PhoneTextRecord {
  readonly deliveryId: string;
  readonly connectionId: string;
  readonly sid: string;
  readonly useId: string;
  readonly sentAt: Date;
}

export interface PhoneStore {
  settings(connectionId: string): Promise<PhoneSettingsRecord>;
  saveSettings(
    connectionId: string,
    changes: Partial<PhoneSettingsRecord>,
  ): Promise<void>;
  /** Adds a call; false when one is going already. */
  addCall(call: PhoneCallRecord): Promise<boolean>;
  call(id: string): Promise<PhoneCallRecord | undefined>;
  callAt(addressHash: string): Promise<PhoneCallRecord | undefined>;
  /** Those that have not ended. */
  going(): Promise<PhoneCallRecord[]>;
  /** Those that ended, whose price is still to come. */
  unpriced(): Promise<PhoneCallRecord[]>;
  /**
   * Takes the request numbered `step` of a call still going, once: false
   * for one taken already, or that is not the next.
   */
  takeStep(id: string, step: number): Promise<boolean>;
  /** Changes a call that has not ended; false when it has. */
  updateCall(id: string, changes: PhoneCallChanges): Promise<boolean>;
  /** Changes what is left to say of a call that has ended. */
  priced(id: string): Promise<void>;
  /** Keeps a Notice to ring for, once. */
  addWait(wait: PhoneWaitRecord): Promise<void>;
  waits(noticeIds: readonly string[]): Promise<PhoneWaitRecord[]>;
  updateWaits(
    noticeIds: readonly string[],
    changes: Partial<Pick<PhoneWaitRecord, "dueAt" | "doneAt">> & {
      /** One more call. */
      readonly rang?: boolean;
    },
  ): Promise<void>;
  addText(text: PhoneTextRecord): Promise<void>;
  texts(): Promise<PhoneTextRecord[]>;
  removeText(deliveryId: string): Promise<void>;
  /** Forgets calls that ended before `before`. */
  prune(before: Date): Promise<void>;
}

export function memoryPhoneStore(): PhoneStore {
  const settings = new Map<string, PhoneSettingsRecord>();
  const calls = new Map<string, PhoneCallRecord>();
  const waits = new Map<string, PhoneWaitRecord>();
  const texts = new Map<string, PhoneTextRecord>();
  return {
    settings: (id) => Promise.resolve(settings.get(id) ?? newPhoneSettings),
    saveSettings(id, changes) {
      settings.set(id, {
        ...(settings.get(id) ?? newPhoneSettings),
        ...changes,
      });
      return Promise.resolve();
    },
    addCall(call) {
      const busy = [...calls.values()].some(
        (each) =>
          each.connectionId === call.connectionId && each.endedAt === null,
      );
      if (!busy) {
        calls.set(call.id, call);
      }
      return Promise.resolve(!busy);
    },
    call: (id) => Promise.resolve(calls.get(id)),
    callAt: (hash) =>
      Promise.resolve(
        [...calls.values()].find(({ addressHash }) => addressHash === hash),
      ),
    going: () =>
      Promise.resolve(
        [...calls.values()].filter(({ endedAt }) => endedAt === null),
      ),
    unpriced: () =>
      Promise.resolve(
        [...calls.values()].filter(
          ({ endedAt, useId }) => endedAt !== null && useId !== null,
        ),
      ),
    takeStep(id, step) {
      const call = calls.get(id);
      if (call?.endedAt !== null || call.step !== step) {
        return Promise.resolve(false);
      }
      calls.set(id, { ...call, step: step + 1 });
      return Promise.resolve(true);
    },
    updateCall(id, changes) {
      const call = calls.get(id);
      if (call?.endedAt !== null) {
        return Promise.resolve(false);
      }
      calls.set(id, { ...call, ...changes });
      return Promise.resolve(true);
    },
    priced(id) {
      const call = calls.get(id);
      if (call !== undefined) {
        calls.set(id, { ...call, useId: null });
      }
      return Promise.resolve();
    },
    addWait(wait) {
      if (!waits.has(wait.noticeId)) {
        waits.set(wait.noticeId, wait);
      }
      return Promise.resolve();
    },
    waits: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const wait = waits.get(id);
          return wait === undefined ? [] : [wait];
        }),
      ),
    updateWaits(ids, { rang, ...changes }) {
      for (const id of ids) {
        const wait = waits.get(id);
        if (wait !== undefined) {
          waits.set(id, {
            ...wait,
            ...changes,
            calls: wait.calls + (rang === true ? 1 : 0),
          });
        }
      }
      return Promise.resolve();
    },
    addText(text) {
      texts.set(text.deliveryId, text);
      return Promise.resolve();
    },
    texts: () => Promise.resolve([...texts.values()]),
    removeText(id) {
      texts.delete(id);
      return Promise.resolve();
    },
    prune(before) {
      for (const [id, { endedAt }] of calls) {
        if (endedAt !== null && endedAt < before) {
          calls.delete(id);
        }
      }
      return Promise.resolve();
    },
  };
}

type SettingsRow = typeof phoneSettings.$inferSelect;

const toSettings = (row: SettingsRow): PhoneSettingsRecord => ({
  number: row.number,
  numberHint: row.numberHint,
  numberConfirmedAt: row.numberConfirmedAt,
  code:
    row.codeHash === null || row.codeExpiresAt === null
      ? null
      : { hash: row.codeHash, expiresAt: row.codeExpiresAt },
  codeTries: row.codeTries,
  pinHash: row.pinHash,
  callKinds: callKinds.filter((kind) => row.callKinds.includes(kind)),
  waitMinutes: row.waitMinutes,
  callsPerDay: row.callsPerDay,
  textsPerDay: row.textsPerDay,
  textPriceUsd: row.textPriceUsd,
  callMinutePriceUsd: row.callMinutePriceUsd,
});

const toCall = (row: typeof phoneCalls.$inferSelect): PhoneCallRecord => ({
  ...row,
  state: callStates.find((state) => state === row.state) ?? "ended",
  question: row.question as AskedQuestion | null,
  result: callResults.find((result) => result === row.result) ?? null,
});

export function databasePhoneStore(db: Database): PhoneStore {
  return {
    async settings(connectionId) {
      const [row] = await db
        .select()
        .from(phoneSettings)
        .where(eq(phoneSettings.connectionId, connectionId));
      return row === undefined ? newPhoneSettings : toSettings(row);
    },
    async saveSettings(connectionId, { code, callKinds: kinds, ...others }) {
      const set = {
        ...others,
        ...(kinds === undefined ? {} : { callKinds: [...kinds] }),
        ...(code === undefined
          ? {}
          : {
              codeHash: code?.hash ?? null,
              codeExpiresAt: code?.expiresAt ?? null,
            }),
      };
      if (Object.keys(set).length > 0) {
        // The row first, then what changes: a check on the whole row must
        // never see the changes alone.
        await db.transaction(async (tx) => {
          await tx
            .insert(phoneSettings)
            .values({ connectionId })
            .onConflictDoNothing();
          await tx
            .update(phoneSettings)
            .set(set)
            .where(eq(phoneSettings.connectionId, connectionId));
        });
      }
    },
    async addCall(call) {
      const rows = await db
        .insert(phoneCalls)
        .values({ ...call, noticeIds: [...call.noticeIds] })
        .onConflictDoNothing()
        .returning({ id: phoneCalls.id });
      return rows.length === 1;
    },
    async call(id) {
      const [row] = await db
        .select()
        .from(phoneCalls)
        .where(eq(phoneCalls.id, id));
      return row === undefined ? undefined : toCall(row);
    },
    async callAt(addressHash) {
      const [row] = await db
        .select()
        .from(phoneCalls)
        .where(eq(phoneCalls.addressHash, addressHash));
      return row === undefined ? undefined : toCall(row);
    },
    async going() {
      const rows = await db
        .select()
        .from(phoneCalls)
        .where(isNull(phoneCalls.endedAt));
      return rows.map(toCall);
    },
    async unpriced() {
      const rows = await db
        .select()
        .from(phoneCalls)
        .where(and(isNotNull(phoneCalls.endedAt), isNotNull(phoneCalls.useId)));
      return rows.map(toCall);
    },
    async takeStep(id, step) {
      const rows = await db
        .update(phoneCalls)
        .set({ step: step + 1 })
        .where(
          and(
            eq(phoneCalls.id, id),
            eq(phoneCalls.step, step),
            isNull(phoneCalls.endedAt),
          ),
        )
        .returning({ id: phoneCalls.id });
      return rows.length === 1;
    },
    async updateCall(id, { noticeIds, ...changes }) {
      const rows = await db
        .update(phoneCalls)
        .set({
          ...changes,
          ...(noticeIds === undefined ? {} : { noticeIds: [...noticeIds] }),
        })
        .where(and(eq(phoneCalls.id, id), isNull(phoneCalls.endedAt)))
        .returning({ id: phoneCalls.id });
      return rows.length === 1;
    },
    async priced(id) {
      await db
        .update(phoneCalls)
        .set({ useId: null })
        .where(eq(phoneCalls.id, id));
    },
    async addWait(wait) {
      await db.insert(phoneWaits).values(wait).onConflictDoNothing();
    },
    async waits(noticeIds) {
      if (noticeIds.length === 0) {
        return [];
      }
      const rows = await db
        .select()
        .from(phoneWaits)
        .where(inArray(phoneWaits.noticeId, [...noticeIds]));
      return rows.map((row) => ({
        ...row,
        kind: callKinds.find((kind) => kind === row.kind) ?? "other_actions",
      }));
    },
    async updateWaits(noticeIds, { rang, ...changes }) {
      if (noticeIds.length > 0) {
        await db
          .update(phoneWaits)
          .set({
            ...changes,
            calls: sql`${phoneWaits.calls} + ${rang === true ? 1 : 0}`,
          })
          .where(inArray(phoneWaits.noticeId, [...noticeIds]));
      }
    },
    async addText(text) {
      await db.insert(phoneTexts).values(text).onConflictDoNothing();
    },
    texts: () => db.select().from(phoneTexts),
    async removeText(deliveryId) {
      await db.delete(phoneTexts).where(eq(phoneTexts.deliveryId, deliveryId));
    },
    async prune(before) {
      await db
        .delete(phoneCalls)
        .where(
          and(isNotNull(phoneCalls.endedAt), lt(phoneCalls.endedAt, before)),
        );
    },
  };
}
