import { z } from "zod";

import { draftIssueSchema, planDraftSchema } from "./batches.ts";
import { requestIssueSchema } from "./chat-requests.ts";
import { maxCommandIssues } from "./manager-chat.ts";

// The Manager's answer to the Owner's request for changes to a Plan
// (Steering work in flight PRD, FR-188, §5 scenario 6): "split #4, it's two
// changes". It is a draft Plan whose issues may also be new ones the Manager
// writes, each named `new-1`, `new-2` and so on until AI Office files it:
// one of those an issue of the Batch is split into (`replaces` names it), or
// one the note adds (`replaces` null). `dropped` lists the issues of the
// Batch the note takes out. An issue split or dropped is not planned; every
// other issue of the Batch, and every new one, is planned once.

/** The most new issues one request for changes files. */
export const maxPlanNewIssues = 10;

/** How the answer names a new issue until it is filed: `new-1`, `new-2`… */
export const newIssueRefPattern = /^new-[1-9]\d?$/;

const newIssueRef = z
  .string({ error: "A new issue is named new-1, new-2 and so on." })
  .regex(newIssueRefPattern, {
    error: "A new issue is named new-1, new-2 and so on.",
  });

const issueOrNew = z.union(
  [
    z
      .number({ error: "issue is an issue's number, or a new issue's name." })
      .int()
      .positive(),
    newIssueRef,
  ],
  { error: "issue is an issue's number, or a new issue's name (new-1)." },
);

/** One issue of the replan: one of the Batch's, or a new one. */
const changedIssueSchema = draftIssueSchema.extend({
  issue: issueOrNew,
  dependsOn: z
    .array(issueOrNew, {
      error: "dependsOn lists issue numbers and new issues' names.",
    })
    .max(maxCommandIssues),
});

/** A new issue the Manager writes for the Owner's note, to be filed. */
export const planNewIssueSchema = requestIssueSchema
  .pick({ title: true, body: true, acceptanceCriteria: true })
  .extend({
    /** Its name in the answer's `issues`, such as `new-1`. */
    id: newIssueRef,
    /** The Batch's issue it is split from; null for a new piece of work. */
    replaces: z
      .number({
        error: "replaces is the number of the issue it is split from, or null.",
      })
      .int()
      .positive()
      .nullable(),
  })
  .strict();
export type PlanNewIssue = z.infer<typeof planNewIssueSchema>;

/** The Manager's replan against the Owner's note, when it may file issues. */
export const planChangesSchema = z.strictObject({
  summary: planDraftSchema.shape.summary,
  issues: z
    .array(changedIssueSchema, { error: "issues is a list." })
    .min(1, { error: "Plan at least one issue." })
    .max(maxCommandIssues),
  newIssues: z
    .array(planNewIssueSchema, { error: "newIssues is a list." })
    .max(maxPlanNewIssues, {
      error: `File at most ${String(maxPlanNewIssues)} new issues.`,
    })
    .default([]),
  dropped: z
    .array(z.number().int().positive(), {
      error: "dropped lists the numbers of issues to take out.",
    })
    .max(maxCommandIssues)
    .default([]),
});
export type PlanChanges = z.infer<typeof planChangesSchema>;
