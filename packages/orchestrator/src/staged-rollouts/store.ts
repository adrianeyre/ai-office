import { rollouts, type Database } from "@ai-office/db";
import type { RolloutState, RolloutSuggestion } from "@ai-office/shared";

import { databaseRecords, memoryRecords, type Records } from "../records.ts";

// Where Staged Rollouts are kept (their PRD, FR-507 to FR-516): the
// `rollouts` table, or memory for tests.

export interface RolloutRecord {
  readonly id: string;
  readonly floorId: string;
  /** The Unleash, project and environment its flag is in. */
  readonly connection: string;
  readonly flag: string;
  readonly issue: number | null;
  readonly steps: number[];
  readonly hours: number;
  readonly state: RolloutState;
  /** What the flag was last known to be at. */
  readonly percent: number;
  /** Since when. */
  readonly stepAt: Date | null;
  /** The Owner's choice, until it is known to be made in Unleash. */
  readonly pending: { from: number; to: number } | null;
  readonly suggestion: RolloutSuggestion | null;
  readonly noticeId: string | null;
  /** What was suggested in this step, so each is told of once. */
  readonly told: string | null;
  readonly removalIssue: number | null;
  readonly removalUrl: string | null;
  readonly createdAt: Date;
}

export type RolloutStore = Records<RolloutRecord>;

/** Whether AI Office still follows it. */
export const isActive = ({ state }: Pick<RolloutRecord, "state">): boolean =>
  state === "off" || state === "rolling_out";

export const memoryRolloutStore = (): RolloutStore =>
  memoryRecords<RolloutRecord>(
    (a, b) => a.flag === b.flag && isActive(a) && isActive(b),
  );

export const databaseRolloutStore = (db: Database): RolloutStore =>
  databaseRecords<typeof rollouts, RolloutRecord>(db, rollouts);
