import { z } from "zod";

// A reviewer Agent's verdict (PRD FR-20, FR-27): approve or changes
// requested, plus comments, each tagged `blocking` or `nit`, on a file and
// a line. A reviewer must answer with exactly this; anything else is not a
// verdict. The orchestrator checks it, and the web app shows it.

export const reviewVerdicts = ["approve", "changes_requested"] as const;
export type ReviewVerdictKind = (typeof reviewVerdicts)[number];

/** `blocking` must be fixed before the pull request moves on; a `nit` need not be. */
export const reviewSeverities = ["blocking", "nit"] as const;
export type ReviewSeverity = (typeof reviewSeverities)[number];

export const reviewVerdictLabels: Record<ReviewVerdictKind, string> = {
  approve: "Approve",
  changes_requested: "Changes requested",
};

/**
 * What the QA Agent found (FR-28): its checks pass, or they fail, with the
 * steps that reproduce the failure.
 */
export const qaResults = ["pass", "fail"] as const;
export type QaResult = (typeof qaResults)[number];

export const qaResultLabels: Record<QaResult, string> = {
  pass: "QA passed",
  fail: "QA failed",
};

/**
 * What a designer Agent found (FR-10, FR-18) in the screenshots of a pull
 * request's UI: it passes the repository's style guide (perhaps after
 * changes the designer committed itself), or it has changes for the coder.
 */
export const designResults = ["pass", "changes"] as const;
export type DesignResult = (typeof designResults)[number];

export const designResultLabels: Record<DesignResult, string> = {
  pass: "Design approved",
  changes: "Design changes requested",
};

/** The most comments one verdict carries. */
export const maxReviewComments = 50;

export const verdictCommentSchema = z.strictObject({
  severity: z.enum(reviewSeverities, {
    error: 'A comment\'s severity is "blocking" or "nit".',
  }),
  /** The file, from the repository's root, as the diff names it. */
  path: z
    .string({ error: "A comment names its file in path." })
    .trim()
    .min(1, { error: "A comment names its file in path." })
    .max(500, { error: "A comment's path is at most 500 characters." }),
  /** The line in the new version of the file. */
  line: z
    .number({ error: "A comment's line is a whole number from 1." })
    .int({ error: "A comment's line is a whole number from 1." })
    .min(1, { error: "A comment's line is a whole number from 1." }),
  body: z
    .string({ error: "A comment says what is wrong in body." })
    .trim()
    .min(1, { error: "A comment says what is wrong in body." })
    .max(4000, { error: "A comment's body is at most 4000 characters." }),
});
/** The longest command a Proof runs. */
export const maxProofCommandLength = 2000;
/** The most of a Proof's output kept, shown and put in its event (FR-159). */
export const maxProofOutput = 4000;

const proofText = (what: string, max: number) =>
  z
    .string({ error: `A Proof gives ${what}.` })
    .trim()
    .min(1, { error: `A Proof gives ${what}.` })
    .max(max, {
      error: `A Proof's ${what} is at most ${String(max)} characters.`,
    });

/**
 * What a blocking comment carries to show it is right, on a Floor with
 * Proofs required on (Proofs, Plan Checks and Sweeps PRD, FR-153; ADR
 * 0021): a Command, a Test or a Citation.
 */
export const proofSchema = z.discriminatedUnion(
  "kind",
  [
    /** A shell command, and the text its output must contain to show the failure. */
    z.strictObject({
      kind: z.literal("command"),
      command: proofText("the command to run", maxProofCommandLength),
      expected: proofText("the text its output must contain", 1000),
    }),
    /** A test file to add, the command that runs it, and the text its output must contain. */
    z.strictObject({
      kind: z.literal("test"),
      /** The test file's path, from the repository's root. */
      path: proofText("the test file's path", 500).refine(
        (path) =>
          !path.startsWith("/") &&
          !path.split(/[\\/]/).includes("..") &&
          !path.startsWith(".git/"),
        { error: "A Test Proof's path is inside the repository." },
      ),
      content: proofText("the test file's content", 20_000),
      command: proofText("the command that runs it", maxProofCommandLength),
      expected: proofText("the text its output must contain", 1000),
    }),
    /**
     * A Guideline the review was given, or an Acceptance Criterion of the
     * issue's Spec, by number, quoted with the part of the diff it breaks.
     */
    z
      .strictObject({
        kind: z.literal("citation"),
        /** The Guideline's name, such as `tech`. */
        guideline: proofText("the Guideline's name", 100).optional(),
        /** The Acceptance Criterion's number, such as `R2.3`. */
        criterion: proofText(
          "the Acceptance Criterion's number",
          20,
        ).optional(),
        /** What the Guideline or Criterion says, quoted. */
        quote: proofText("the quote", 2000),
        /** The part of the diff that breaks it. */
        diff: proofText("the part of the diff it breaks", 4000),
      })
      .refine(
        ({ guideline, criterion }) =>
          (guideline === undefined) !== (criterion === undefined),
        {
          error:
            "A Citation names one Guideline (guideline) or one Acceptance Criterion (criterion), not both.",
        },
      ),
  ],
  { error: 'A Proof\'s kind is "command", "test" or "citation".' },
);
export type Proof = z.infer<typeof proofSchema>;
export type ProofKind = Proof["kind"];

/**
 * What a Proof showed (FR-155): it held, it ran and didn't hold, or it
 * couldn't run (a timeout, a command not found, or no copy made).
 */
export const proofOutcomes = ["held", "did_not_hold", "could_not_run"] as const;
export type ProofOutcome = (typeof proofOutcomes)[number];

/** Why a blocking comment is Unproven (FR-156). */
export const unprovenReasons = [
  "missing",
  "did_not_hold",
  "could_not_run",
] as const;
export type UnprovenReason = (typeof unprovenReasons)[number];

/** Each reason, as the Unproven comment says it. */
export const unprovenReasonText: Record<UnprovenReason, string> = {
  missing: "it gave no Proof",
  did_not_hold: "the Proof didn't show the failure",
  could_not_run: "the Proof couldn't run",
};

/** A Proof's result, kept with its comment. */
export const proofResultSchema = z.strictObject({
  outcome: z.enum(proofOutcomes),
  /** Its output, or why it holds or not: the first 4,000 characters, masked. */
  output: z.string().max(maxProofOutput),
});
export type ProofResult = z.infer<typeof proofResultSchema>;

/** A comment as a reviewer gives it on a Floor with Proofs required on. */
export const provenVerdictCommentSchema = verdictCommentSchema.extend({
  proof: proofSchema.optional(),
});

/**
 * A comment as the Review Loop keeps it: with its Proof and the Proof's
 * result, and, for a blocking comment whose Proof is missing or did not
 * hold, why it is Unproven. An Unproven comment is kept as a nit, so it
 * blocks nothing (FR-156).
 */
export const keptVerdictCommentSchema = verdictCommentSchema.extend({
  proof: proofSchema.optional(),
  proofResult: proofResultSchema.optional(),
  unproven: z.enum(unprovenReasons).optional(),
});
export type VerdictComment = z.infer<typeof keptVerdictCommentSchema>;

/** Whether a verdict's comments agree with it: what the loop can act on. */
const consistent = (
  review: {
    readonly verdict: ReviewVerdictKind;
    readonly comments: readonly { readonly severity: ReviewSeverity }[];
  },
  context: z.RefinementCtx,
): void => {
  const blocking = review.comments.some(
    ({ severity }) => severity === "blocking",
  );
  // A verdict that contradicts its comments says nothing the loop can act on.
  if (review.verdict === "approve" && blocking) {
    context.addIssue({
      code: "custom",
      path: ["verdict"],
      message:
        "An approval has no blocking comments: make them nits, or request changes.",
    });
  }
  if (review.verdict === "changes_requested" && !blocking) {
    context.addIssue({
      code: "custom",
      path: ["verdict"],
      message:
        "Changes requested needs at least one blocking comment saying what to change; with only nits, approve.",
    });
  }
};

const verdictShape = {
  verdict: z.enum(reviewVerdicts, {
    error: 'The verdict is "approve" or "changes_requested".',
  }),
  /** What the reviewer found, in a few sentences. */
  summary: z
    .string({ error: "Give a summary of the review." })
    .trim()
    .min(1, { error: "Give a summary of the review." })
    .max(4000, { error: "The summary is at most 4000 characters." }),
};

/** A reviewer's verdict, with Proofs required off: exactly as before. */
export const reviewVerdictSchema = z
  .strictObject({
    ...verdictShape,
    comments: z
      .array(verdictCommentSchema, { error: "comments is a list." })
      .max(maxReviewComments, {
        error: `Make at most ${String(maxReviewComments)} comments.`,
      }),
  })
  .superRefine(consistent);

/**
 * A reviewer's verdict on a Floor with Proofs required on (FR-153): each
 * blocking comment may carry one Proof, and only a blocking comment does.
 * One without a Proof is read, and posted as Unproven.
 */
export const provenReviewVerdictSchema = z
  .strictObject({
    ...verdictShape,
    comments: z
      .array(provenVerdictCommentSchema, { error: "comments is a list." })
      .max(maxReviewComments, {
        error: `Make at most ${String(maxReviewComments)} comments.`,
      }),
  })
  .superRefine((review, context) => {
    consistent(review, context);
    for (const [index, comment] of review.comments.entries()) {
      if (comment.severity === "nit" && comment.proof !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["comments", index, "proof"],
          message: "Only a blocking comment carries a Proof.",
        });
      }
    }
  });

/** A verdict as the Review Loop keeps it, its comments with their Proofs. */
export type ReviewVerdict = Omit<
  z.infer<typeof reviewVerdictSchema>,
  "comments"
> & { comments: VerdictComment[] };
