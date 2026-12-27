import type { Spent } from "@ai-office/shared";

// What requests billed by use have cost lately, kept in memory (Capacity
// and forecasts PRD, FR-245): the AI Gateway asks before every request it
// sends, and each one is counted the moment it finishes, so the next is
// checked against it. Kept by the quarter hour, since every time zone's
// midnight falls on one: a change of the Office's time zone moves its days
// and months without reading anything again.

/** What was spent at `at`, by a Floor's work or, with null, anyone else. */
export interface Spending extends Spent {
  readonly at: Date;
  readonly floorId: string | null;
}

export interface SpendLedger {
  add(spending: Spending): void;
  /**
   * What was spent from `from` until `to`, both on a quarter hour: by one
   * Floor's work, or by everything with null.
   */
  spent(from: Date, to: Date, floorId: string | null): Spent;
}

const quarterHourMs = 15 * 60 * 1000;
/** Longer than any month, as the request history keeps requests. */
export const spendLedgerDays = 32;
const keptMs = spendLedgerDays * 24 * 60 * 60 * 1000;
const maxTotals = 100;

interface Total {
  readonly from: number;
  readonly to: number;
  readonly floorId: string | null;
  usd: number;
  uncounted: number;
}

export function createSpendLedger(): SpendLedger {
  /** Each quarter hour's spending, by its start, then by Floor. */
  const quarters = new Map<number, Map<string | null, Spent>>();
  /** Totals asked for lately, kept up as more is spent. */
  const totals = new Map<string, Total>();
  let newest = 0;

  const covers = (total: Total, at: number, floorId: string | null) =>
    at >= total.from &&
    at < total.to &&
    (total.floorId === null || total.floorId === floorId);

  return {
    add({ at, floorId, usd, uncounted }) {
      const quarter = Math.floor(at.getTime() / quarterHourMs) * quarterHourMs;
      let floors = quarters.get(quarter);
      if (floors === undefined) {
        floors = new Map();
        quarters.set(quarter, floors);
        newest = Math.max(newest, quarter);
        for (const old of quarters.keys()) {
          if (old < newest - keptMs) {
            quarters.delete(old);
          }
        }
      }
      const before = floors.get(floorId);
      floors.set(floorId, {
        usd: (before?.usd ?? 0) + usd,
        uncounted: (before?.uncounted ?? 0) + uncounted,
      });
      for (const total of totals.values()) {
        if (covers(total, quarter, floorId)) {
          total.usd += usd;
          total.uncounted += uncounted;
        }
      }
    },

    spent(from, to, floorId) {
      const key = JSON.stringify([from.getTime(), to.getTime(), floorId]);
      let total = totals.get(key);
      if (total === undefined) {
        total = {
          from: from.getTime(),
          to: to.getTime(),
          floorId,
          usd: 0,
          uncounted: 0,
        };
        for (const [quarter, floors] of quarters) {
          for (const [floor, spent] of floors) {
            if (covers(total, quarter, floor)) {
              total.usd += spent.usd;
              total.uncounted += spent.uncounted;
            }
          }
        }
        if (totals.size >= maxTotals) {
          totals.clear();
        }
        totals.set(key, total);
      }
      return { usd: total.usd, uncounted: total.uncounted };
    },
  };
}
