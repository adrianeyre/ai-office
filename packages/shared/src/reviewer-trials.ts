import { z } from "zod";

// Reviewer Trials (Reviewer trials PRD, FR-370 to FR-379): two or more
// Models review past pull requests whose bugs the Owner knows, and AI Office
// counts what each caught, wrongly blocked and cost.

/** The fewest Known Bugs a trial starts with. */
export const minTrialKnownBugs = 5;
/** Below this many, results are marked as too few to compare. */
export const fairTrialKnownBugs = 10;
export const minTrialModels = 2;
export const maxTrialModels = 4;
export const minTrialTokens = 50_000;
export const maxTrialTokens = 5_000_000;
export const defaultTrialTokens = 500_000;
/** A blocking comment catches a bug within this many lines of it (FR-375). */
export const caughtWithinLines = 10;
export const maxKnownBugsOnFloor = 200;
export const maxKnownBugDescription = 2000;

/** `POST /api/floors/:floorId/known-bugs` (FR-370). */
export const addKnownBugSchema = z.strictObject({
  pullRequest: z
    .number({ error: "Give the pull request's number." })
    .int()
    .min(1, { error: "Give the pull request's number." })
    .max(1_000_000_000),
  path: z
    .string()
    .trim()
    .min(1, { error: "Give the file the bug was in." })
    .max(1000, { error: "The file's path is too long." }),
  line: z
    .number({ error: "Give the line the bug was on." })
    .int()
    .min(1, { error: "Give the line the bug was on." })
    .max(10_000_000),
  description: z
    .string()
    .trim()
    .min(1, { error: "Say what was wrong." })
    .max(maxKnownBugDescription, {
      error: `What was wrong is at most ${String(maxKnownBugDescription)} characters.`,
    }),
});
export type AddKnownBug = z.infer<typeof addKnownBugSchema>;

export const knownBugSchema = z.object({
  id: z.number().int().positive(),
  pullRequest: z.number().int().positive(),
  /** The pull request's title, as it was reviewed. */
  title: z.string(),
  url: z.string(),
  /** The commit it was reviewed at. */
  headSha: z.string(),
  /** Whether AI Office reviewed it; false when its head is used instead. */
  reviewed: z.boolean(),
  path: z.string(),
  line: z.number().int().positive(),
  description: z.string(),
  addedAt: z.string(),
});
export type KnownBug = z.infer<typeof knownBugSchema>;

/**
 * A pull request that Merge Watch found broke the default branch, and the
 * Owner agreed: to be added as a Known Bug (FR-371).
 */
export const confirmedBreakSchema = z.object({
  pullRequest: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  /** The checks it broke. */
  checks: z.array(z.string()),
  brokenAt: z.string(),
});
export type ConfirmedBreak = z.infer<typeof confirmedBreakSchema>;

/** `POST /api/floors/:floorId/reviewer-trials` (FR-372). */
export const startReviewerTrialSchema = z.strictObject({
  models: z
    .array(z.string().trim().min(1).max(200))
    .min(minTrialModels, { error: "Choose at least two Models." })
    .max(maxTrialModels, { error: "Choose at most four Models." })
    .refine((models) => new Set(models).size === models.length, {
      error: "Choose each Model once.",
    }),
  tokenLimit: z
    .number({ error: "Give the most tokens the trial may use." })
    .int({ error: "The token limit is a whole number." })
    .min(minTrialTokens, {
      error: `The token limit is at least ${minTrialTokens.toLocaleString("en-GB")}.`,
    })
    .max(maxTrialTokens, {
      error: `The token limit is at most ${maxTrialTokens.toLocaleString("en-GB")}.`,
    }),
});
export type StartReviewerTrial = z.infer<typeof startReviewerTrialSchema>;

export const reviewerTrialStatuses = [
  "running",
  /** Every pull request was reviewed. */
  "finished",
  /** What was left of the limit would not cover the next pull request. */
  "out_of_tokens",
  /** The Owner stopped it. */
  "stopped",
  /** AI Office restarted while it ran. */
  "interrupted",
  /** A Model could not be asked, or GitHub not read; `reason` says why. */
  "failed",
] as const;
export type ReviewerTrialStatus = (typeof reviewerTrialStatuses)[number];

/** A blocking comment that caught no Known Bug. */
export const wrongBlockSchema = z.object({
  path: z.string(),
  line: z.number().int(),
  body: z.string(),
});
export type WrongBlock = z.infer<typeof wrongBlockSchema>;

/** What one Model did over the trial's finished pull requests (FR-378). */
export const trialModelResultSchema = z.object({
  model: z.string(),
  caught: z.number().int().min(0),
  wrongBlocks: z.array(
    wrongBlockSchema.extend({ pullRequest: z.number().int().positive() }),
  ),
  /** Answers that could not be read, so caught nothing. */
  unreadable: z.number().int().min(0),
  tokens: z.number().int().min(0),
  /** Estimated, in US dollars; null when the Model has no price. */
  cost: z.number().min(0).nullable(),
});
export type TrialModelResult = z.infer<typeof trialModelResultSchema>;

export const reviewerTrialSchema = z.object({
  id: z.number().int().positive(),
  status: z.enum(reviewerTrialStatuses),
  /** Why it failed; empty otherwise. */
  reason: z.string(),
  models: z.array(z.string()),
  tokenLimit: z.number().int(),
  tokensUsed: z.number().int().min(0),
  /** Known Bugs and pull requests when it started. */
  knownBugs: z.number().int(),
  pullRequests: z.number().int(),
  /** Those every Model reviewed: the results are of these alone. */
  comparedBugs: z.number().int(),
  comparedPullRequests: z.number().int(),
  /** Fewer bugs compared than a fair trial needs. */
  tooFew: z.boolean(),
  results: z.array(trialModelResultSchema),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type ReviewerTrial = z.infer<typeof reviewerTrialSchema>;

/** `GET /api/floors/:floorId/reviewer-trials`: both lists newest first. */
export const reviewerTrialsSchema = z.object({
  knownBugs: z.array(knownBugSchema),
  /** Those with no Known Bug yet, newest first. */
  breaks: z.array(confirmedBreakSchema),
  trials: z.array(reviewerTrialSchema),
  /** The Models a trial may be given. */
  models: z.array(z.object({ aiProvider: z.string(), model: z.string() })),
});
export type ReviewerTrials = z.infer<typeof reviewerTrialsSchema>;

export const reviewerTrialErrorCodes = {
  notFound: "reviewer_trial_not_found",
  /** The bug cannot be added as given. */
  unusableBug: "known_bug_unusable",
  /** A trial cannot start as things are. */
  cannotStart: "reviewer_trial_cannot_start",
} as const;
export type ReviewerTrialErrorCode =
  (typeof reviewerTrialErrorCodes)[keyof typeof reviewerTrialErrorCodes];
