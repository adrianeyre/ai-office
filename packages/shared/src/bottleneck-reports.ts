import { z } from "zod";

import { issueSizes } from "./triage.ts";

// The Bottleneck Report (its own PRD, FR-516 to FR-526): each week, where a
// Floor's finished issues waited and what rework cost, with at most one
// suggested change to a setting, and later whether it helped.

/** Fewer finished issues than this are too few to compare (FR-520). */
export const minReportIssues = 5;
/** A suggestion is made for at least this share of all their time (FR-521). */
export const minWaitingShare = 0.25;
/** The finished issues a change is judged by, before and after (FR-524). */
export const minJudgedIssues = 10;
/** The full weeks before a change is judged, and when it is given up. */
export const judgeAfterWeeks = 2;
export const giveUpAfterWeeks = 6;
/** How far waiting must fall to have helped, or rise to be worse. */
export const clearDifference = 0.2;

/** The Stages an issue is worked in, as a report lists them. */
export const reportStages = ["work", "review", "qa", "docs"] as const;
export type ReportStage = (typeof reportStages)[number];
/** Where an issue can wait: a Stage, to be merged, or for the Owner. */
export const waitingPlaces = [...reportStages, "merge", "owner"] as const;
export type WaitingPlace = (typeof waitingPlaces)[number];

const count = z.number().int().min(0);
/** Milliseconds: over the issues that spent any, the middle; and in all. */
const time = z.object({ medianMs: count, totalMs: count });
export type ReportTime = z.infer<typeof time>;

/** What a week came to, from recorded events alone (FR-517 to FR-519). */
export const bottleneckFiguresSchema = z.object({
  /** Issues finished: merged, or closed. */
  issues: count,
  /** All their time, from when each was picked up until it finished. */
  totalMs: count,
  working: z.object({
    work: time,
    review: time,
    qa: time,
    docs: time,
  }),
  waiting: z.object({
    work: time,
    review: time,
    qa: time,
    docs: time,
    merge: time,
    owner: time,
  }),
  /** Time no event explains. */
  unknownMs: count,
  rework: z.object({
    /** Issues sent back at least once. */
    issues: count,
    /** Rounds after the first. */
    reviewRounds: count,
    qaRounds: count,
    designRounds: count,
    /** From being sent back until going on past where it was sent from. */
    ms: count,
    tokens: count,
    /** Estimated, in US dollars. */
    costUsd: z.number().min(0),
  }),
});
export type BottleneckFigures = z.infer<typeof bottleneckFiguresSchema>;

const suggested = {
  /** The waiting it is meant to shorten. */
  aimsAt: z.enum(waitingPlaces),
  /** The figures behind it, in words. */
  why: z.string(),
};
/** A change to one setting (FR-521): from what it is, to what. */
export const bottleneckSuggestionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("concurrency_limit"),
    ...suggested,
    from: count,
    to: count,
  }),
  z.object({
    kind: z.literal("round_cap"),
    ...suggested,
    from: count,
    to: count,
  }),
  z.object({
    kind: z.literal("agent_sizes"),
    ...suggested,
    agentId: z.string(),
    agentName: z.string(),
    from: z.array(z.enum(issueSizes)),
    to: z.array(z.enum(issueSizes)),
  }),
  z.object({
    kind: z.literal("add_agent"),
    ...suggested,
    role: z.string(),
    roleName: z.string(),
    /** How many Agents the Role has, and would. */
    from: count,
    to: count,
  }),
]);
export type BottleneckSuggestion = z.infer<typeof bottleneckSuggestionSchema>;
export const bottleneckSuggestionKinds = [
  "concurrency_limit",
  "round_cap",
  "agent_sizes",
  "add_agent",
] as const satisfies readonly BottleneckSuggestion["kind"][];

/** How an applied suggestion turned out (FR-524). */
export const bottleneckOutcomes = [
  "helped",
  "worse",
  "no_difference",
  "cannot_tell",
] as const;
export type BottleneckOutcome = (typeof bottleneckOutcomes)[number];

export const bottleneckVerdictSchema = z.object({
  /** The report whose suggestion it judges. */
  reportId: z.number().int().positive(),
  suggestion: bottleneckSuggestionSchema,
  outcome: z.enum(bottleneckOutcomes),
  /** The middle wait it aimed at; null when it cannot tell. */
  beforeMs: count.nullable(),
  afterMs: count.nullable(),
  /** The finished issues compared. */
  issuesBefore: count,
  issuesAfter: count,
  /** Why it cannot tell; empty otherwise. */
  reason: z.string(),
});
export type BottleneckVerdict = z.infer<typeof bottleneckVerdictSchema>;

export const bottleneckReportSchema = z.object({
  id: z.number().int().positive(),
  /** The Monday the week began on, as `2026-12-21`. */
  week: z.string(),
  writtenAt: z.string(),
  figures: bottleneckFiguresSchema,
  tooFew: z.boolean(),
  suggestion: bottleneckSuggestionSchema.nullable(),
  /** Why it suggests nothing; empty when it does. */
  noSuggestion: z.string(),
  /** The Owner may apply it now: the newest report's, not yet applied. */
  canApply: z.boolean(),
  applied: z
    .object({
      at: z.string(),
      /** The `config.changed` event that puts it back; null for an Agent. */
      eventId: z.number().int().positive().nullable(),
      /** It still is as it was applied: not Put back, nor changed again. */
      standing: z.boolean(),
      judged: z.boolean(),
    })
    .nullable(),
  /** What became of an earlier suggestion, if this report judged one. */
  verdict: bottleneckVerdictSchema.nullable(),
});
export type BottleneckReport = z.infer<typeof bottleneckReportSchema>;

/** `GET /api/floors/:floorId/bottleneck-reports`: newest first. */
export const bottleneckReportsSchema = z.object({
  reports: z.array(bottleneckReportSchema),
});
export type BottleneckReports = z.infer<typeof bottleneckReportsSchema>;

export const bottleneckReportErrorCodes = {
  notFound: "bottleneck_report_not_found",
  /** Its suggestion cannot be applied, or put back, as things are. */
  cannotApply: "bottleneck_suggestion_cannot_apply",
} as const;
export type BottleneckReportErrorCode =
  (typeof bottleneckReportErrorCodes)[keyof typeof bottleneckReportErrorCodes];

const placeNames: Readonly<Record<WaitingPlace, string>> = {
  work: "to be worked on",
  review: "for review",
  qa: "for QA",
  docs: "for docs",
  merge: "to be merged",
  owner: "for the Owner",
};
/** "for QA": where an issue waits, as a phrase. */
export const waitingPlaceText = (place: WaitingPlace): string =>
  placeNames[place];

/** A length of time in words: "9 hours", "20 minutes". */
export function waitText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const of = (value: number, unit: string): string =>
    `${String(value)} ${unit}${value === 1 ? "" : "s"}`;
  if (minutes < 1) {
    return ms === 0 ? "none" : "under a minute";
  }
  if (minutes < 90) {
    return of(minutes, "minute");
  }
  const hours = Math.round(minutes / 6) / 10;
  if (hours < 48) {
    return of(hours >= 10 ? Math.round(hours) : hours, "hour");
  }
  return of(Math.round(hours / 2.4) / 10, "day");
}

/** What a suggestion would change, as a sentence. */
export function suggestionText(suggestion: BottleneckSuggestion): string {
  switch (suggestion.kind) {
    case "concurrency_limit":
      return `Raise the Floor's concurrency limit from ${String(suggestion.from)} to ${String(suggestion.to)}.`;
    case "round_cap":
      return `Raise the Round Cap from ${String(suggestion.from)} to ${String(suggestion.to)}.`;
    case "agent_sizes": {
      const added = suggestion.to.filter(
        (size) => !suggestion.from.includes(size),
      );
      return `Let ${suggestion.agentName} take ${added.join(" and ")} issues too.`;
    }
    case "add_agent":
      return `Add an Agent to the ${suggestion.roleName} Role, making ${String(suggestion.to)}.`;
  }
}

/** What a verdict says, as a sentence. */
export function verdictText(verdict: BottleneckVerdict): string {
  const change = suggestionText(verdict.suggestion).replace(/\.$/, "");
  if (verdict.outcome === "cannot_tell") {
    return `“${change}”: AI Office cannot tell whether it helped. ${verdict.reason}`;
  }
  const waits = `Waiting ${waitingPlaceText(verdict.suggestion.aimsAt)} went from ${waitText(verdict.beforeMs ?? 0)} to ${waitText(verdict.afterMs ?? 0)}, over ${String(verdict.issuesBefore)} issues before and ${String(verdict.issuesAfter)} after.`;
  const outcome = {
    helped: "it helped",
    worse: "it made things worse",
    no_difference: "it made no clear difference",
  }[verdict.outcome];
  return `“${change}”: ${outcome}. ${waits}`;
}
