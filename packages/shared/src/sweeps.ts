import { z } from "zod";

import { maxSweepIssues, sweepSkillNames } from "./built-in-skills.ts";
import { maxResearchQuestions, oneOffRoleSchema } from "./chat-requests.ts";

// A Sweep's run (Proofs, Plan Checks and Sweeps PRD, FR-145 to FR-148): the
// Manager's Model answers a Sweep with one JSON object in a fenced block,
// either research (one research Contractor, which reads a read-only clone
// and changes nothing) or the issues to file, at most `maxSweepIssues`,
// each saying what it found, where, why it matters and the smallest fix.
// Plain code files them, labelled `sweep:<name>`, in no Batch.

const text = (what: string, max: number) =>
  z
    .string({ error: `Give ${what}.` })
    .trim()
    .min(1, { error: `Give ${what}.` })
    .max(max, { error: `${what} is at most ${String(max)} characters.` });

/** One issue a Sweep files (FR-146). */
export const sweepIssueSchema = z.strictObject({
  title: text("the issue's title", 200),
  /** What it found, in a sentence or two. */
  found: text("what it found", 2000),
  /** Where: files, functions, workflows, as paths from the repository's root. */
  where: text("where it is", 2000),
  /** Why it matters. */
  why: text("why it matters", 2000),
  /** The smallest fix. */
  fix: text("the smallest fix", 4000),
});
export type SweepIssue = z.infer<typeof sweepIssueSchema>;

/** What the Manager's Model decided in a Sweep's run. */
export const sweepDecisionSchema = z.discriminatedUnion(
  "decision",
  [
    /** Something to read in the repository first, changing nothing. */
    z.strictObject({
      decision: z.literal("research"),
      message: text("a message to the Owner", 2000),
      role: oneOffRoleSchema,
      questions: z
        .array(text("a question", 1000))
        .min(1, { error: "Ask at least one question." })
        .max(maxResearchQuestions, {
          error: `Ask at most ${String(maxResearchQuestions)} questions.`,
        }),
    }),
    /** The issues to file: none when nothing is worth filing. */
    z.strictObject({
      decision: z.literal("file"),
      /** What the Sweep found overall, in two or three sentences. */
      message: text("a summary for the Owner", 2000),
      issues: z.array(sweepIssueSchema).max(maxSweepIssues, {
        error: `File at most ${String(maxSweepIssues)} issues in one run of a Sweep.`,
      }),
    }),
  ],
  { error: 'decision is "research" or "file".' },
);
export type SweepDecision = z.infer<typeof sweepDecisionSchema>;

/** Who ran a Sweep: the Owner in the chat, or a Recurring Goal (FR-148). */
export const sweepRunners = ["owner", "recurring_goal"] as const;
export type SweepRunner = (typeof sweepRunners)[number];

/** How a Sweep's run ended. */
export const sweepOutcomes = ["filed", "nothing_new", "failed"] as const;
export type SweepOutcome = (typeof sweepOutcomes)[number];

/** The Sweeps' names, as a schema: what a Recurring Goal may run. */
export const sweepNameSchema = z.enum(sweepSkillNames, {
  error: `A Sweep is one of ${sweepSkillNames.map((name) => `/${name}`).join(", ")}.`,
});
