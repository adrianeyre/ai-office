import { outcomeChecks, type Database } from "@ai-office/db";
import type {
  ExpectedOutcome,
  OutcomeResult,
  OutcomeState,
} from "@ai-office/shared";

import { databaseRecords, memoryRecords, type Records } from "../records.ts";

// Where Outcome Checks are kept (their PRD, FR-519 to FR-521): the
// `outcome_checks` table, or memory for tests. A Spec has at most one.

export interface OutcomeRecord {
  readonly id: string;
  readonly floorId: string;
  /** The Grilling Session whose Spec it is. */
  readonly sessionId: number;
  readonly slug: string;
  readonly title: string;
  readonly outcome: ExpectedOutcome;
  /** The issues filed for the Spec. */
  readonly issues: number[];
  readonly state: OutcomeState;
  readonly ownerSays: boolean;
  readonly liveAt: Date | null;
  readonly dueAt: Date | null;
  readonly askedAt: Date | null;
  readonly before: number | null;
  readonly after: number | null;
  readonly result: OutcomeResult | null;
  readonly noticeId: string | null;
  readonly createdAt: Date;
}

export type OutcomeStore = Records<OutcomeRecord>;

export const memoryOutcomeStore = (): OutcomeStore =>
  memoryRecords<OutcomeRecord>((a, b) => a.sessionId === b.sessionId);

export const databaseOutcomeStore = (db: Database): OutcomeStore =>
  databaseRecords<typeof outcomeChecks, OutcomeRecord>(db, outcomeChecks);
