import { z } from "zod";

import { issueSizes } from "./triage.ts";

// Competing Attempts (Competing attempts PRD, FR-537 to FR-548; ADR 0036):
// two or three Models each make a first attempt at the same issue, tests
// rule out failures, and a reviewer who is not told which Model wrote which
// picks the one that becomes the pull request.

/** Which issues compete: none, large ones, or only those the Owner picks. */
export const competingModes = ["off", "large", "picked"] as const;
export type CompetingMode = (typeof competingModes)[number];

/** The Owner's label that picks one issue, while the setting is not off. */
export const competeLabel = {
  name: "compete",
  color: "5319e7",
  description: "AI Office: let several Models try this issue",
} as const;

export const minCompetingAttempts = 2;
export const maxCompetingAttempts = 3;

/** A Model that makes an attempt, and whose it is. */
export const competingModelSchema = z.strictObject({
  aiProvider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200),
});
export type CompetingModel = z.infer<typeof competingModelSchema>;

/** A Floor's **Competing Attempts** setting (FR-537). */
export const competingAttemptsSettingsSchema = z
  .strictObject({
    mode: z.enum(competingModes, {
      error: "Competing Attempts are off, large or picked.",
    }),
    attempts: z
      .number({ error: "The number of attempts is 2 or 3." })
      .int({ error: "The number of attempts is 2 or 3." })
      .min(minCompetingAttempts, { error: "Make at least 2 attempts." })
      .max(maxCompetingAttempts, { error: "Make at most 3 attempts." }),
    /** Each makes one attempt, in this order; as many as `attempts`. */
    models: z.array(competingModelSchema).max(maxCompetingAttempts),
  })
  .refine(
    ({ models }) =>
      new Set(models.map(({ model }) => model)).size === models.length,
    { error: "Give each Model once.", path: ["models"] },
  )
  .refine(
    ({ mode, attempts, models }) =>
      mode === "off" || models.length === attempts,
    { error: "Choose a Model for each attempt.", path: ["models"] },
  );
export type CompetingAttemptsSettings = z.infer<
  typeof competingAttemptsSettingsSchema
>;

/** Off, which is how every Floor starts. */
export const defaultCompetingAttempts: CompetingAttemptsSettings = {
  mode: "off",
  attempts: minCompetingAttempts,
  models: [],
};

/** How an issue's attempts stand, or ended. */
export const competitionStatuses = [
  "running",
  /** One was chosen, and carries on. */
  "chosen",
  /** Every attempt failed: the best of them carries on (FR-543). */
  "all_failed",
  /** None could carry on, as none made a commit. */
  "nothing",
  /** AI Office stopped, or the work was cancelled, part-way. */
  "interrupted",
] as const;
export type CompetitionStatus = (typeof competitionStatuses)[number];

/** Who or what chose the attempt that carries on. */
export const chosenByKinds = [
  /** The tests: it was the only one left (FR-541). */
  "tests",
  "reviewer",
  /** No reviewer answered: the smallest change (FR-542). */
  "smallest",
  /** Every one failed: the fewest failing tests (FR-543). */
  "fewest_failures",
] as const;
export type ChosenBy = (typeof chosenByKinds)[number];

/** Why an issue is worked once, though it was to compete (FR-539). */
export const workedOnceReasons = ["token_cap", "spend_cap"] as const;
export type WorkedOnceReason = (typeof workedOnceReasons)[number];

export const attemptStatuses = [
  "running",
  "finished",
  /** It ended without its Agent finishing. */
  "failed",
  /** It finished without a commit. */
  "no_change",
  /** Its Agent was paused at a cap before it could begin. */
  "not_run",
] as const;
export type AttemptStatus = (typeof attemptStatuses)[number];

export const attemptTestResults = [
  "passed",
  "failed",
  "could_not_run",
  /** The Floor has no test command, so nothing was ruled out (FR-540). */
  "no_command",
] as const;
export type AttemptTestResult = (typeof attemptTestResults)[number];

/** What each is called: in the order the reviewer was shown them. */
export const attemptLetters = ["A", "B", "C"] as const;
export type AttemptLetter = (typeof attemptLetters)[number];

/** The answer of the reviewer who chooses (FR-541). */
export const attemptChoiceSchema = z.object({
  choice: z.enum(attemptLetters, {
    error: "Choose one of the attempts, by its letter.",
  }),
  reason: z
    .string({ error: "Say why, in words." })
    .trim()
    .min(1, { error: "Say why, in words." }),
});
export type AttemptChoice = z.infer<typeof attemptChoiceSchema>;

const count = z.number().int().min(0);
const cost = z.number().min(0).nullable();

/** One attempt, without its diff and output. */
export const competingAttemptSchema = z.object({
  letter: z.enum(attemptLetters),
  aiProvider: z.string(),
  model: z.string(),
  status: z.enum(attemptStatuses),
  /** Null until its tests ran, or when it had nothing to test. */
  tests: z.enum(attemptTestResults).nullable(),
  /** How many failed; null when the test runner did not say. */
  failingTests: count.nullable(),
  /** Lines added plus lines removed. */
  changedLines: count,
  tokens: count,
  /** Estimated, in US dollars; null when the Model has no price. */
  cost,
  chosen: z.boolean(),
  /** Why it did not finish; empty otherwise. */
  problem: z.string(),
});
export type CompetingAttempt = z.infer<typeof competingAttemptSchema>;

export const competitionSchema = z.object({
  id: z.number().int().positive(),
  issue: z.number().int().positive(),
  issueTitle: z.string(),
  issueUrl: z.string(),
  size: z.enum(issueSizes).nullable(),
  status: z.enum(competitionStatuses),
  chosenBy: z.enum(chosenByKinds).nullable(),
  /** The reviewer that chose, by name; null when none did. */
  reviewer: z.string().nullable(),
  /** Why the winner was chosen: the reviewer's words, or AI Office's. */
  reason: z.string(),
  attempts: z.array(competingAttemptSchema),
  /** What the attempts and the choosing came to together. */
  tokens: count,
  cost,
  startedAt: z.iso.datetime({ offset: true }),
  endedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Competition = z.infer<typeof competitionSchema>;

/** `GET /api/floors/:floorId/competing-attempts`. */
export const competitionsSchema = z.object({
  /** The Models the Owner can choose from. */
  models: z.array(competingModelSchema),
  /** Newest first. */
  competitions: z.array(competitionSchema),
});
export type Competitions = z.infer<typeof competitionsSchema>;

/** `GET /api/floors/:floorId/competing-attempts/:id`: with what each did. */
export const competitionDetailSchema = competitionSchema.extend({
  attempts: z.array(
    competingAttemptSchema.extend({
      /** Redacted, and cut to a limit. */
      diff: z.string(),
      testOutput: z.string(),
    }),
  ),
});
export type CompetitionDetail = z.infer<typeof competitionDetailSchema>;

/** Diffs, output and all else about them are kept this long (FR-545). */
export const competingAttemptsDays = 90;

export const competitionNotFound = "competition_not_found";
