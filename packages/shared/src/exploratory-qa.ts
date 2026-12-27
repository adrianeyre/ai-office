import { z } from "zod";

// Exploratory QA (its own PRD; ADR 0038): the QA Agent uses a pull request's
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

// What the Agent may do (FR-573; ADR 0038): one step from this list, and
// nothing else, which AI Office performs in the browser.

/** The keys it may press. */
export const explorerKeys = [
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
] as const;

/** A path of the app: never another address, however it is written. */
export const explorerPathSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])[^\s\\]*$/, {
    error: "A path starts with one / and has no spaces.",
  });

const element = z.number().int().min(1);

/** The Model's answer: its next step, by the number of an element. */
export const explorerAnswerSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), path: explorerPathSchema }),
  z.object({ action: z.literal("click"), element }),
  z.object({ action: z.literal("double_click"), element }),
  z.object({
    action: z.literal("type"),
    element,
    text: z.string().max(2000),
  }),
  z.object({ action: z.literal("press"), key: z.enum(explorerKeys) }),
  z.object({ action: z.literal("back") }),
  z.object({ action: z.literal("reload") }),
  z.object({ action: z.literal("finish") }),
]);
export type ExplorerAnswer = z.infer<typeof explorerAnswerSchema>;

/** An element of a page, as it is found again when steps are repeated. */
export const explorerElementSchema = z.object({
  role: z.string().max(40),
  name: z.string().max(100),
  /** Which it is of those with the same role and name, from 0. */
  nth: z.number().int().min(0),
});
export type ExplorerElement = z.infer<typeof explorerElementSchema>;

/** What plain code counts as a fault (FR-575). */
export const explorerFaultKinds = [
  "page_error",
  "server_error",
  "crash",
  "no_answer",
  "blank",
] as const;

export const explorerFaultSchema = z.object({
  kind: z.enum(explorerFaultKinds),
  /** The error's message, or the status, method and path. */
  detail: z.string().max(500),
});
export type ExplorerFault = z.infer<typeof explorerFaultSchema>;

/**
 * What the browser says of the page after a step. The pull request's app
 * runs beside it, so what it prints is untrusted.
 */
export const explorerPageSchema = z.object({
  /** The path it is on. */
  path: z.string().max(1000),
  title: z.string().max(300),
  text: z.string().max(10_000),
  elements: z
    .array(explorerElementSchema.extend({ value: z.string().max(100) }))
    .max(80),
  faults: z.array(explorerFaultSchema).max(20),
  /** The other addresses it was kept from. */
  refused: z.array(z.string().max(300)).max(20),
  /** The step's element was not there: nothing was done. */
  missed: z.boolean(),
  /** The page is past use: it crashed or stopped answering. */
  spent: z.boolean(),
  /** A screenshot, base64, when one was asked for and could be taken. */
  shot: z.string().max(8_000_000).optional(),
});
export type ExplorerPage = z.infer<typeof explorerPageSchema>;
