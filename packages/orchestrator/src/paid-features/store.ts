import {
  paidFeatureLimits,
  paidFeatures,
  paidFeatureUses,
  type Database,
} from "@ai-office/db";
import type { PaidFeature, PaidFeatureGroup } from "@ai-office/shared";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";

// Where Paid Features live (their PRD, FR-696 to FR-704): the
// `paid_features`, `paid_feature_limits` and `paid_feature_uses` tables, or
// memory for tests. A feature with no row is off.

export interface PaidFeatureRecord {
  readonly feature: PaidFeature;
  readonly enabled: boolean;
  /** Whether the last configuration imported had it on. */
  readonly importedOn: boolean;
}

export interface PaidFeatureLimitRecord {
  readonly group: PaidFeatureGroup;
  /** In tokens; null for a limit in money. */
  readonly tokens: number | null;
  /** In money, as the Owner gave it, and in US dollars that day. */
  readonly amount: number | null;
  readonly currency: string | null;
  readonly usd: number | null;
  /** The month (`2026-12`) the Owner was last told in, and at what share. */
  readonly warnedMonth: string | null;
  readonly warnedPercent: number;
}

export interface PaidFeatureUse {
  readonly id: string;
  readonly feature: PaidFeature;
  readonly at: Date;
  readonly tokens: number;
  readonly usd: number;
  /** Whether `usd` is an estimate, until the provider gives the price. */
  readonly estimated: boolean;
}

export interface PaidFeatureTotals {
  readonly tokens: number;
  readonly usd: number;
}

export interface PaidFeatureStore {
  features(): Promise<PaidFeatureRecord[]>;
  putFeature(record: PaidFeatureRecord, at: Date): Promise<void>;
  limits(): Promise<PaidFeatureLimitRecord[]>;
  putLimit(record: PaidFeatureLimitRecord, at: Date): Promise<void>;
  addUse(use: PaidFeatureUse): Promise<void>;
  /** Corrects a use, answering its feature; undefined for no such use. */
  settleUse(
    id: string,
    correct: { readonly usd: number },
  ): Promise<PaidFeature | undefined>;
  /** Forgets a use that was never made after all. */
  removeUse(id: string): Promise<void>;
  /** What the features used from `from` until `to`. */
  used(
    features: readonly PaidFeature[],
    from: Date,
    to: Date,
  ): Promise<PaidFeatureTotals>;
  /** How many uses of the feature there were from `from` until `to`. */
  count(feature: PaidFeature, from: Date, to: Date): Promise<number>;
  deleteUsesBefore(before: Date): Promise<number>;
}

/** Keeps Paid Features in memory: for tests. */
export function memoryPaidFeatureStore(): PaidFeatureStore & {
  readonly uses: Map<string, PaidFeatureUse>;
} {
  const features = new Map<PaidFeature, PaidFeatureRecord>();
  const limits = new Map<PaidFeatureGroup, PaidFeatureLimitRecord>();
  const uses = new Map<string, PaidFeatureUse>();
  const within = (use: PaidFeatureUse, from: Date, to: Date) =>
    use.at >= from && use.at < to;
  return {
    uses,
    features: () => Promise.resolve([...features.values()]),
    putFeature(record) {
      features.set(record.feature, { ...record });
      return Promise.resolve();
    },
    limits: () => Promise.resolve([...limits.values()]),
    putLimit(record) {
      limits.set(record.group, { ...record });
      return Promise.resolve();
    },
    addUse(use) {
      uses.set(use.id, { ...use });
      return Promise.resolve();
    },
    settleUse(id, { usd }) {
      const use = uses.get(id);
      if (use !== undefined) {
        uses.set(id, { ...use, usd, estimated: false });
      }
      return Promise.resolve(use?.feature);
    },
    removeUse(id) {
      uses.delete(id);
      return Promise.resolve();
    },
    used(of, from, to) {
      const total = { tokens: 0, usd: 0 };
      for (const use of uses.values()) {
        if (of.includes(use.feature) && within(use, from, to)) {
          total.tokens += use.tokens;
          total.usd += use.usd;
        }
      }
      return Promise.resolve(total);
    },
    count: (feature, from, to) =>
      Promise.resolve(
        [...uses.values()].filter(
          (use) => use.feature === feature && within(use, from, to),
        ).length,
      ),
    deleteUsesBefore(before) {
      const old = [...uses.values()].filter(({ at }) => at < before);
      for (const { id } of old) {
        uses.delete(id);
      }
      return Promise.resolve(old.length);
    },
  };
}

/** Keeps Paid Features in the database. */
export function databasePaidFeatureStore(db: Database): PaidFeatureStore {
  return {
    async features() {
      return (await db.select().from(paidFeatures)).map((row) => ({
        // Stored only as one of them.
        feature: row.feature as PaidFeature,
        enabled: row.enabled,
        importedOn: row.importedOn,
      }));
    },
    async putFeature({ feature, enabled, importedOn }, at) {
      const values = { enabled, importedOn, updatedAt: at };
      await db
        .insert(paidFeatures)
        .values({ feature, ...values })
        .onConflictDoUpdate({ target: paidFeatures.feature, set: values });
    },
    async limits() {
      return (await db.select().from(paidFeatureLimits)).map((row) => ({
        group: row.group as PaidFeatureGroup,
        tokens: row.tokens,
        amount: row.amount,
        currency: row.currency,
        usd: row.usd,
        warnedMonth: row.warnedMonth,
        warnedPercent: row.warnedPercent,
      }));
    },
    async putLimit({ group, ...rest }, at) {
      const values = { ...rest, updatedAt: at };
      await db
        .insert(paidFeatureLimits)
        .values({ group, ...values })
        .onConflictDoUpdate({ target: paidFeatureLimits.group, set: values });
    },
    async addUse(use) {
      await db.insert(paidFeatureUses).values(use);
    },
    async settleUse(id, { usd }) {
      const [row] = await db
        .update(paidFeatureUses)
        .set({ usd, estimated: false })
        .where(eq(paidFeatureUses.id, id))
        .returning({ feature: paidFeatureUses.feature });
      return row?.feature as PaidFeature | undefined;
    },
    async removeUse(id) {
      await db.delete(paidFeatureUses).where(eq(paidFeatureUses.id, id));
    },
    async used(of, from, to) {
      const [row] = await db
        .select({
          tokens:
            sql<string>`coalesce(sum(${paidFeatureUses.tokens}), 0)`.mapWith(
              Number,
            ),
          usd: sql<string>`coalesce(sum(${paidFeatureUses.usd}), 0)`.mapWith(
            Number,
          ),
        })
        .from(paidFeatureUses)
        .where(
          and(
            inArray(paidFeatureUses.feature, [...of]),
            gte(paidFeatureUses.at, from),
            lt(paidFeatureUses.at, to),
          ),
        );
      return row ?? { tokens: 0, usd: 0 };
    },
    count: (feature, from, to) =>
      db.$count(
        paidFeatureUses,
        and(
          eq(paidFeatureUses.feature, feature),
          gte(paidFeatureUses.at, from),
          lt(paidFeatureUses.at, to),
        ),
      ),
    async deleteUsesBefore(before) {
      const gone = await db
        .delete(paidFeatureUses)
        .where(lt(paidFeatureUses.at, before));
      return gone.rowCount ?? 0;
    },
  };
}
