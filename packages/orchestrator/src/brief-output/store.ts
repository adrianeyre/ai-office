import { briefOutputTotals, type Database } from "@ai-office/db";
import { noBriefOutputTotals, type BriefOutputTotals } from "@ai-office/shared";
import { eq, sql } from "drizzle-orm";

import type { BriefUses } from "./watch.ts";

// What Brief Output saved each Floor (its PRD, FR-786): one row of totals
// for each. In the database, or in memory for tests.

export interface BriefOutputStore {
  /** Adds one run's to its Floor's. */
  add(floorId: string, uses: BriefUses, at: Date): Promise<void>;
  totals(floorId: string): Promise<BriefOutputTotals>;
}

export function memoryBriefOutputStore(): BriefOutputStore {
  const kept = new Map<string, BriefOutputTotals>();
  return {
    add(floorId, uses, at) {
      const before = kept.get(floorId) ?? noBriefOutputTotals;
      kept.set(floorId, {
        shortened: before.shortened + uses.shortened,
        tokensSaved: before.tokensSaved + uses.tokensSaved,
        opened: before.opened + uses.opened,
        runAgain: before.runAgain + uses.runAgain,
        since: before.since ?? at.toISOString(),
      });
      return Promise.resolve();
    },
    totals: (floorId) =>
      Promise.resolve(kept.get(floorId) ?? noBriefOutputTotals),
  };
}

export const databaseBriefOutputStore = (db: Database): BriefOutputStore => ({
  async add(floorId, { shortened, tokensSaved, opened, runAgain }, at) {
    const table = briefOutputTotals;
    await db
      .insert(table)
      .values({ floorId, shortened, tokensSaved, opened, runAgain, since: at })
      .onConflictDoUpdate({
        target: table.floorId,
        set: {
          shortened: sql`${table.shortened} + ${shortened}`,
          tokensSaved: sql`${table.tokensSaved} + ${tokensSaved}`,
          opened: sql`${table.opened} + ${opened}`,
          runAgain: sql`${table.runAgain} + ${runAgain}`,
        },
      });
  },
  async totals(floorId) {
    const [row] = await db
      .select()
      .from(briefOutputTotals)
      .where(eq(briefOutputTotals.floorId, floorId));
    return row === undefined
      ? noBriefOutputTotals
      : {
          shortened: row.shortened,
          tokensSaved: row.tokensSaved,
          opened: row.opened,
          runAgain: row.runAgain,
          since: row.since.toISOString(),
        };
  },
});
