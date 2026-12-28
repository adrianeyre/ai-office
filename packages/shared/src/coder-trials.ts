import { z } from "zod";

import { agentSetupsSchema, setupSchema } from "./setups.ts";
import { issueSizes } from "./triage.ts";

// Coder Trials (Coder Trials PRD, FR-463 to FR-476): two or three Set-ups of
// a coder work the same finished issues in a sealed sandbox, and the merged
// pull requests' own tests say which attempts passed (ADR 0033).

/** The fewest finished issues a trial starts with, and the most. */
export const minTrialIssues = 5;
export const maxTrialIssues = 20;
/** Below this many, results are marked as too few to compare. */
export const fairTrialIssues = 10;
/** How many issues AI Office suggests, when that many qualify. */
export const suggestedTrialIssues = 12;
export const minSetups = 2;
export const maxSetups = 3;
export const minCoderTrialTokens = 100_000;
export const maxCoderTrialTokens = 50_000_000;
export const defaultCoderTrialTokens = 2_000_000;

/** `POST /api/floors/:floorId/coder-trials` (FR-463, FR-465, FR-469). */
export const startCoderTrialSchema = z.strictObject({
  agentId: z.string().min(1).max(200),
  /** Those to compare with the live Agent's own, which always takes part. */
  setups: z
    .array(setupSchema)
    .min(minSetups - 1, { error: "Choose a Set-up to compare." })
    .max(maxSetups - 1, { error: "Choose at most two Set-ups to compare." }),
  issues: z
    .array(z.number().int().positive())
    .min(minTrialIssues, {
      error: `A trial takes at least ${String(minTrialIssues)} issues.`,
    })
    .max(maxTrialIssues, {
      error: `A trial takes at most ${String(maxTrialIssues)} issues.`,
    })
    .refine((issues) => new Set(issues).size === issues.length, {
      error: "Choose each issue once.",
    }),
  tokenLimit: z
    .number({ error: "Give the most tokens the trial may use." })
    .int({ error: "The token limit is a whole number." })
    .min(minCoderTrialTokens, {
      error: `The token limit is at least ${minCoderTrialTokens.toLocaleString("en-GB")}.`,
    })
    .max(maxCoderTrialTokens, {
      error: `The token limit is at most ${maxCoderTrialTokens.toLocaleString("en-GB")}.`,
    }),
});
export type StartCoderTrial = z.infer<typeof startCoderTrialSchema>;

export const coderTrialStatuses = [
  "running",
  /** Every issue was attempted. */
  "finished",
  /** What was left of the limit would not cover the next issue. */
  "out_of_tokens",
  /** A Token Cap or a Spend Cap was reached. */
  "capped",
  /** The Owner stopped it. */
  "stopped",
  /** AI Office restarted while it ran. */
  "interrupted",
  /** Something it needs could not be had; `reason` says why. */
  "failed",
] as const;
export type CoderTrialStatus = (typeof coderTrialStatuses)[number];

/** A finished issue AI Office looked at, and whether a trial may use it. */
export const trialIssueSchema = z.object({
  issue: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  size: z.enum(issueSizes).nullable(),
  pullRequest: z.number().int().positive().nullable(),
  mergedAt: z.string(),
  qualifies: z.boolean(),
  /** Why it does not qualify; empty when it does. */
  reason: z.string(),
});
export type TrialIssue = z.infer<typeof trialIssueSchema>;

/** How a look for issues that qualify is going (FR-464). */
export const trialCheckSchema = z.object({
  running: z.boolean(),
  checked: z.number().int().min(0),
  total: z.number().int().min(0),
  /** Why the last look ended early; empty otherwise. */
  problem: z.string(),
});
export type TrialCheck = z.infer<typeof trialCheckSchema>;

export const trialAttemptSchema = z.object({
  issue: z.number().int().positive(),
  title: z.string(),
  size: z.enum(issueSizes).nullable(),
  /** The Set-up's place in the trial's. */
  setup: z.number().int().min(0),
  passed: z.boolean(),
  /** The Owner's mark on a failure (FR-472). */
  unfair: z.boolean(),
  tokens: z.number().int().min(0),
  /** Estimated, in US dollars; null when the Model has no price. */
  cost: z.number().min(0).nullable(),
  milliseconds: z.number().int().min(0),
});
export type TrialAttempt = z.infer<typeof trialAttemptSchema>;

/** `GET …/coder-trials/:id/attempts/:issue/:setup`: redacted (FR-472). */
export const trialAttemptDetailSchema = trialAttemptSchema.extend({
  diff: z.string(),
  output: z.string(),
});
export type TrialAttemptDetail = z.infer<typeof trialAttemptDetailSchema>;

const passedSchema = z.object({
  /** Passed, before and after the Owner's marks (FR-472). */
  passed: z.number().int().min(0),
  passedWithUnfair: z.number().int().min(0),
  issues: z.number().int().min(0),
});

/** What one Set-up did over the issues every Set-up finished (FR-473). */
export const setupResultSchema = passedSchema.extend({
  setup: z.number().int().min(0),
  bySize: z.array(passedSchema.extend({ size: z.enum(issueSizes).nullable() })),
  tokens: z.number().int().min(0),
  cost: z.number().min(0).nullable(),
  milliseconds: z.number().int().min(0),
});
export type SetupResult = z.infer<typeof setupResultSchema>;

/** A Set-up of a trial the live Agent was given (FR-474). */
export const setupUseSchema = z.object({
  setup: z.number().int().min(0),
  /** For issues of these Sizes; null for every issue. */
  sizes: z.array(z.enum(issueSizes)).nullable(),
  usedAt: z.string(),
  putBackAt: z.string().nullable(),
});
export type SetupUse = z.infer<typeof setupUseSchema>;

/** An issue left out of a trial for every Set-up (FR-471). */
export const leftOutSchema = z.object({
  issue: z.number().int(),
  reason: z.string(),
});

/** What of an Agent a Set-up is put in place of. */
export const agentPartSchema = z.object({
  aiProvider: z.string().optional(),
  modelOverride: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  extraInstructions: z.string().optional(),
  skills: z.array(z.string()).readonly().nullable().optional(),
  setups: agentSetupsSchema.optional(),
  /** Its Floor's Brief Output, when the Set-up changes it (FR-787). */
  briefOutput: z.boolean().optional(),
});
export type AgentPart = z.infer<typeof agentPartSchema>;

/** `SetupUse` as it is kept: with what to Put back. */
export const setupUseRecordSchema = setupUseSchema.extend({
  sizes: z.array(z.enum(issueSizes)).readonly().nullable(),
  before: agentPartSchema,
  after: agentPartSchema,
});

export const coderTrialSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.string(),
  agentName: z.string(),
  status: z.enum(coderTrialStatuses),
  reason: z.string(),
  /** The first is the live Agent's, as it was when the trial started. */
  setups: z.array(setupSchema),
  tokenLimit: z.number().int(),
  tokensUsed: z.number().int().min(0),
  issues: z.array(z.number().int().positive()),
  /** Left out for every Set-up, as a sandbox broke (FR-471). */
  leftOut: z.array(leftOutSchema),
  /** The issues its results are of. */
  compared: z.number().int().min(0),
  tooFew: z.boolean(),
  results: z.array(setupResultSchema),
  attempts: z.array(trialAttemptSchema),
  use: setupUseSchema.nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type CoderTrial = z.infer<typeof coderTrialSchema>;

/** `GET /api/floors/:floorId/coder-trials`: trials newest first. */
export const coderTrialsSchema = z.object({
  check: trialCheckSchema,
  issues: z.array(trialIssueSchema),
  /** Those AI Office suggests, by number (FR-465). */
  suggested: z.array(z.number().int().positive()),
  trials: z.array(coderTrialSchema),
  /** The coders a trial may be of, with the Set-up each has now. */
  coders: z.array(
    z.object({ id: z.string(), name: z.string(), setup: setupSchema }),
  ),
  models: z.array(z.object({ aiProvider: z.string(), model: z.string() })),
  /** The Skills a coder on this Floor may be given. */
  skills: z.array(z.string()),
  /** Why no trial can run here at all; empty when one can. */
  unavailable: z.string(),
});
export type CoderTrials = z.infer<typeof coderTrialsSchema>;

/** `POST …/coder-trials/:id/unfair` (FR-472). */
export const markUnfairSchema = z.strictObject({
  issue: z.number().int().positive(),
  setup: z
    .number()
    .int()
    .min(0)
    .max(maxSetups - 1),
  unfair: z.boolean(),
});
export type MarkUnfair = z.infer<typeof markUnfairSchema>;

/** `POST …/coder-trials/:id/use` (FR-474), sent once the Owner confirms. */
export const useSetupSchema = z.strictObject({
  setup: z
    .number()
    .int()
    .min(0)
    .max(maxSetups - 1),
  sizes: z
    .array(z.enum(issueSizes))
    .min(1, { error: "Choose at least one Size." })
    .refine((sizes) => new Set(sizes).size === sizes.length)
    .nullable(),
});
export type UseSetup = z.infer<typeof useSetupSchema>;

export const coderTrialErrorCodes = {
  notFound: "coder_trial_not_found",
  cannotStart: "coder_trial_cannot_start",
  cannotUse: "coder_trial_cannot_use",
} as const;
export type CoderTrialErrorCode =
  (typeof coderTrialErrorCodes)[keyof typeof coderTrialErrorCodes];
