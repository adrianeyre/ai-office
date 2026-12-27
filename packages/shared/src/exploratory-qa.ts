import { z } from "zod";

// Exploratory QA (its own PRD; ADR 0036): the QA Agent uses a pull request's
// Preview as a careless or hostile person would, and what breaks waits for
// the Owner. The server and the web app share these.

export const defaultExploratoryMinutes = 15;
export const exploratoryMinutesSchema = z
  .number({ error: "Exploratory QA's time limit is a number of minutes." })
  .int({ error: "Exploratory QA's time limit is a whole number of minutes." })
  .min(5, { error: "Exploratory QA's time limit is at least 5 minutes." })
  .max(60, { error: "Exploratory QA's time limit is at most 60 minutes." });

export const defaultExploratoryTokens = 200_000;
export const exploratoryTokensSchema = z
  .number({ error: "Exploratory QA's token limit is a number of tokens." })
  .int({ error: "Exploratory QA's token limit is a whole number." })
  .min(10_000, { error: "Exploratory QA's token limit is at least 10,000." })
  .max(5_000_000, {
    error: "Exploratory QA's token limit is at most 5,000,000.",
  });

/** The most findings one exploration reports, and steps each has. */
export const maxExploratoryFindings = 10;
export const maxExploratorySteps = 20;

export const explorationOutcomes = [
  "running",
  "finished",
  "time_limit",
  "token_limit",
  "failed",
] as const;
export type ExplorationOutcome = (typeof explorationOutcomes)[number];
export const explorationOutcomeTexts: Record<ExplorationOutcome, string> = {
  running: "Exploring now.",
  finished: "It finished exploring.",
  time_limit: "It stopped at its time limit.",
  token_limit: "It stopped at its token limit.",
  failed: "It could not explore.",
};

export const exploratoryFindingStates = [
  "waiting",
  "accepted",
  "dismissed",
] as const;
export type ExploratoryFindingState = (typeof exploratoryFindingStates)[number];

export const exploratoryFindingSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  /** What went wrong, as plain code saw it both times. */
  observed: z.string().min(1).max(1000),
  /** The steps that reproduced it, in words. */
  steps: z.array(z.string().max(500)).min(1).max(maxExploratorySteps),
  /** The recording: a screenshot after each step, in order. */
  recording: z.array(z.string().min(1)).max(maxExploratorySteps),
  state: z.enum(exploratoryFindingStates),
  /** The issue an accepted one became. */
  issue: z
    .object({ number: z.number().int().positive(), url: z.url() })
    .nullable(),
});
export type ExploratoryFinding = z.infer<typeof exploratoryFindingSchema>;

export const explorationSchema = z.object({
  id: z.string().min(1),
  pullRequest: z.number().int().positive(),
  headSha: z.string().min(1),
  outcome: z.enum(explorationOutcomes),
  /** Why it failed; empty otherwise. */
  reason: z.string().max(1000),
  tokens: z.number().int().min(0),
  findings: z.array(exploratoryFindingSchema).max(maxExploratoryFindings),
  startedAt: z.iso.datetime({ offset: true }),
  endedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Exploration = z.infer<typeof explorationSchema>;

export const exploratoryErrorCodes = {
  notFound: "exploratory_finding_not_found",
  /** The Owner decided it already. */
  decided: "exploratory_finding_decided",
} as const;
