import { z } from "zod";

import {
  nextRecurringRun,
  scheduleText,
  timeOfDaySchema,
} from "./recurring-goals.ts";

// Learning from corrections (PRD "Learning from corrections", FR-221 to
// FR-229; ADR 0014). A Correction is something the Owner or a reviewer had
// to put right: a send-back note, an Owner Comment that sent work back, a
// request for changes to a Plan, or a reviewer's blocking comment that the
// coder fixed. Once a week each Floor's Manager looks for those that repeat
// and proposes a Guideline for them, which waits for the Owner as any other
// proposal does. What scores is decided here, by plain code, never by the
// Manager's Model. The orchestrator, the server and the web app share these.

/** What a Correction was (FR-221). */
export const correctionSources = [
  /** "Send back to the coder", from AI Office. */
  "send_back",
  /** An Owner Comment that sent work back. */
  "owner_comment",
  /** The Owner's request for changes to a Plan. */
  "plan_changes",
  /** A reviewer's blocking comment that the coder fixed. */
  "review_comment",
] as const;
export type CorrectionSource = (typeof correctionSources)[number];

/** Who made a Correction. */
export const correctionAuthors = ["owner", "reviewer"] as const;
export type CorrectionAuthor = (typeof correctionAuthors)[number];

export const correctionAuthorOf = (
  source: CorrectionSource,
): CorrectionAuthor => (source === "review_comment" ? "reviewer" : "owner");

/** The most characters of a Correction's text kept. */
export const maxCorrectionLength = 4000;
/** How many days a Correction is kept (FR-222). */
export const correctionDays = 90;

/** The fewest issues a group of Corrections spans to be proposed (FR-224). */
export const minCorrectionIssues = 2;
/** The lowest score it needs (FR-224). */
export const minCorrectionScore = 3;
/** The most Guidelines one weekly run proposes (FR-226). */
export const maxCorrectionProposals = 3;

/** How a group of Corrections counts (FR-224). */
export interface CorrectionScore {
  readonly issues: number;
  readonly score: number;
  /** Whether it repeats enough to propose a Guideline for. */
  readonly repeats: boolean;
}

/**
 * A group's score: each issue counts once, however often it was corrected,
 * as two when the Owner made one of its Corrections and as one otherwise.
 */
export function correctionScore(
  corrections: readonly {
    readonly issue: number;
    readonly author: CorrectionAuthor;
  }[],
): CorrectionScore {
  const byIssue = new Map<number, number>();
  for (const { issue, author } of corrections) {
    byIssue.set(
      issue,
      Math.max(byIssue.get(issue) ?? 0, author === "owner" ? 2 : 1),
    );
  }
  const score = [...byIssue.values()].reduce((sum, each) => sum + each, 0);
  return {
    issues: byIssue.size,
    score,
    repeats: byIssue.size >= minCorrectionIssues && score >= minCorrectionScore,
  };
}

/** The day the weekly run comes round: 0 for Sunday to 6 for Saturday. */
export const correctionsDaySchema = z
  .number({ error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .int({ error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .min(0, { error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .max(6, { error: "The day is a number from 0 (Sunday) to 6 (Saturday)." });
export const correctionsTimeSchema = timeOfDaySchema;

/** Mondays at 09:00, in the Office's time zone. */
export const defaultCorrectionsDay = 1;
export const defaultCorrectionsTime = "09:00";

const weekly = (day: number, time: string) => ({
  frequency: "weekly" as const,
  days: [day],
  time,
});

/** When the weekly run next comes round after `after`, in `timeZone`. */
export const nextCorrectionsRun = (
  day: number,
  time: string,
  after: Date,
  timeZone: string,
): Date => nextRecurringRun(weekly(day, time), after, timeZone);

/** "Mondays at 09:00". */
export const correctionsScheduleText = (day: number, time: string): string =>
  scheduleText(weekly(day, time));

/** Why a weekly run was skipped (FR-223). */
export const correctionRunSkipReasons = [
  "nothing_new",
  "manager_paused",
  "manager_has_no_model",
] as const;
export type CorrectionRunSkipReason = (typeof correctionRunSkipReasons)[number];

export const correctionRunSkipText: Readonly<
  Record<CorrectionRunSkipReason, string>
> = {
  nothing_new: "no Correction was recorded since the last run",
  manager_paused: "the Manager is paused",
  manager_has_no_model: "the Manager has no Model",
};

/** How a weekly run went. */
export const correctionRunOutcomes = [
  "running",
  /** It ended, having proposed some Guidelines or none. */
  "finished",
  "skipped",
  "failed",
] as const;
export type CorrectionRunOutcome = (typeof correctionRunOutcomes)[number];

/** A Correction as a proposal cites it (FR-228). */
export const citedCorrectionSchema = z.object({
  id: z.number().int().positive(),
  issue: z.number().int().positive(),
  /** The issue on GitHub. */
  issueUrl: z.url(),
  source: z.enum(correctionSources),
  author: z.enum(correctionAuthors),
  /** The file it was on; null for none. */
  path: z.string().nullable(),
  /** Its text, redacted. */
  text: z.string(),
  createdAt: z.iso.datetime(),
});
export type CitedCorrection = z.infer<typeof citedCorrectionSchema>;

/** What a Correction was, as the card and the pull request say it. */
export const correctionSourceText: Readonly<Record<CorrectionSource, string>> =
  {
    send_back: "you sent it back",
    owner_comment: "your comment",
    plan_changes: "your changes to its Plan",
    review_comment: "a reviewer's blocking comment",
  };
