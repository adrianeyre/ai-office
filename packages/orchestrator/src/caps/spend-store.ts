import {
  officeSettings,
  spendCapPauses,
  spendCaps,
  type Database,
} from "@ai-office/db";
import type { CapPeriod } from "@ai-office/shared";
import { and, eq, isNull } from "drizzle-orm";

// Where Spend Caps and the Agents paused at them live (Capacity and
// forecasts PRD, FR-244 to FR-248): the `spend_caps` and
// `spend_cap_pauses` tables and `office_settings`, or memory for tests.

/** One Spend Cap. */
export interface SpendCapRecord {
  /** The Floor it is for; null for the Office. */
  readonly floorId: string | null;
  readonly period: CapPeriod;
  /** In US dollars, at the rate of the day it was set (FR-248). */
  readonly limitUsd: number;
  /** As the Owner gave it. */
  readonly amount: number;
  readonly currency: string;
  readonly setAt: Date;
  /** The start of the period the Owner was last warned at 80% in. */
  readonly warnedPeriod: Date | null;
  /** The start of the period it was last reached in, and its Notice. */
  readonly reachedPeriod: Date | null;
  readonly noticeId: string | null;
}

/** An Agent paused at a Spend Cap. */
export interface SpendCapPause {
  readonly agentId: string;
  readonly floorId: string;
  /** The cap it is paused at: its Floor's, or with null the Office's. */
  readonly capFloorId: string | null;
  readonly period: CapPeriod;
  readonly issue: number | null;
  readonly pausedAt: Date;
  /** When it resumes by itself; null until the Owner chooses. */
  readonly resumeAt: Date | null;
}

export interface SpendCapStore {
  /** Every cap: the Office's first, then Floors', daily before monthly. */
  caps(): Promise<SpendCapRecord[]>;
  /** Sets a cap, or replaces it. */
  putCap(cap: SpendCapRecord): Promise<void>;
  removeCap(floorId: string | null, period: CapPeriod): Promise<void>;
  /** Whether Models with no known price may be used (FR-247). */
  unpricedModels(): Promise<boolean>;
  setUnpricedModels(allowed: boolean, at: Date): Promise<void>;
  /** Every Agent paused at a Spend Cap. */
  pauses(): Promise<SpendCapPause[]>;
  /** Pauses an Agent, or replaces its pause. */
  putPause(pause: SpendCapPause): Promise<void>;
  /** Resumes an Agent; nothing if it is not paused. */
  removePause(agentId: string): Promise<void>;
}

/** The Office's first, then by Floor; daily before monthly. */
export const inCapOrder = (
  a: Pick<SpendCapRecord, "floorId" | "period">,
  b: Pick<SpendCapRecord, "floorId" | "period">,
): number =>
  (a.floorId ?? "").localeCompare(b.floorId ?? "") ||
  a.period.localeCompare(b.period);

/** Keeps Spend Caps in memory: for tests. */
export function memorySpendCapStore(): SpendCapStore {
  const caps = new Map<string, SpendCapRecord>();
  const pauses = new Map<string, SpendCapPause>();
  let unpriced = false;
  const key = (floorId: string | null, period: CapPeriod) =>
    JSON.stringify([floorId, period]);
  return {
    caps: () =>
      Promise.resolve(
        [...caps.values()].sort(inCapOrder).map((cap) => ({ ...cap })),
      ),
    putCap(cap) {
      caps.set(key(cap.floorId, cap.period), { ...cap });
      return Promise.resolve();
    },
    removeCap(floorId, period) {
      caps.delete(key(floorId, period));
      return Promise.resolve();
    },
    unpricedModels: () => Promise.resolve(unpriced),
    setUnpricedModels(allowed) {
      unpriced = allowed;
      return Promise.resolve();
    },
    pauses: () =>
      Promise.resolve([...pauses.values()].map((pause) => ({ ...pause }))),
    putPause(pause) {
      pauses.set(pause.agentId, { ...pause });
      return Promise.resolve();
    },
    removePause(agentId) {
      pauses.delete(agentId);
      return Promise.resolve();
    },
  };
}

/** Keeps Spend Caps in the database. */
export function databaseSpendCapStore(db: Database): SpendCapStore {
  return {
    async caps() {
      const rows = await db.select().from(spendCaps);
      return rows
        .map((row) => ({
          floorId: row.floorId,
          period: row.period as CapPeriod,
          limitUsd: row.limitUsd,
          amount: row.amount,
          currency: row.currency,
          setAt: row.setAt,
          warnedPeriod: row.warnedPeriod,
          reachedPeriod: row.reachedPeriod,
          noticeId: row.noticeId,
        }))
        .sort(inCapOrder);
    },
    async putCap(cap) {
      const { floorId, period, ...values } = cap;
      await db
        .insert(spendCaps)
        .values({ floorId, period, ...values })
        .onConflictDoUpdate({
          target: [spendCaps.floorId, spendCaps.period],
          set: values,
        });
    },
    async removeCap(floorId, period) {
      await db
        .delete(spendCaps)
        .where(
          and(
            floorId === null
              ? isNull(spendCaps.floorId)
              : eq(spendCaps.floorId, floorId),
            eq(spendCaps.period, period),
          ),
        );
    },
    async unpricedModels() {
      const [row] = await db
        .select({ allowed: officeSettings.spendUnpricedModels })
        .from(officeSettings)
        .where(eq(officeSettings.id, 1));
      return row?.allowed ?? false;
    },
    async setUnpricedModels(allowed, at) {
      const values = { spendUnpricedModels: allowed, updatedAt: at };
      await db
        .insert(officeSettings)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: officeSettings.id, set: values });
    },
    async pauses() {
      const rows = await db.select().from(spendCapPauses);
      return rows.map((row) => ({
        ...row,
        period: row.period as CapPeriod,
      }));
    },
    async putPause(pause) {
      const { agentId, ...values } = pause;
      await db
        .insert(spendCapPauses)
        .values({ agentId, ...values })
        .onConflictDoUpdate({ target: spendCapPauses.agentId, set: values });
    },
    async removePause(agentId) {
      await db
        .delete(spendCapPauses)
        .where(eq(spendCapPauses.agentId, agentId));
    },
  };
}
