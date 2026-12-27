import { z } from "zod";

// The Risk Score (its own PRD, FR-425 to FR-434; ADR 0030): how much care a
// pull request deserves, worked out by fixed rules and never by a Model.
// The server and the web app share these.

export const riskScores = ["low", "medium", "high"] as const;
export type RiskScore = (typeof riskScores)[number];

export const riskScoreLabels: Record<RiskScore, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

/**
 * The scores a Floor may merge automatically up to (FR-431). High is not
 * one: that is what **Merge automatically** does.
 */
export const mergeUpToScores = ["low", "medium"] as const;
export type MergeUpToScore = (typeof mergeUpToScores)[number];
export const mergeUpToSchema = z.enum(mergeUpToScores, {
  error: "Merge automatically up to low or medium.",
});

/** Whether `score` is at most `most`. */
export const riskWithin = (score: RiskScore, most: RiskScore): boolean =>
  riskScores.indexOf(score) <= riskScores.indexOf(most);

/** The most sensitive paths a Floor may have (FR-429). */
export const maxSensitivePaths = 200;

/**
 * A new Floor's sensitive paths (FR-429): common places for sign-in,
 * payments, secrets, database migrations and deployment. The Owner edits
 * them.
 */
export const defaultSensitivePaths = [
  // Sign-in.
  "**/auth/**",
  "**/auth.*",
  "**/*login*",
  "**/*signin*",
  "**/*sign-in*",
  "**/*session*",
  "**/*password*",
  "**/*permission*",
  // Payments.
  "**/billing/**",
  "**/payment*/**",
  "**/*payment*",
  "**/*checkout*",
  // Secrets.
  "**/.env*",
  "**/*secret*",
  "**/*credential*",
  "**/crypto/**",
  // Database migrations.
  "**/migrations/**",
  "**/schema.sql",
  // Deployment.
  "**/deploy*/**",
  "**/*deploy*",
  "**/terraform/**",
  "**/k8s/**",
  "**/helm/**",
  "**/dockerfile*",
  "**/docker-compose*",
] as const;

export const sensitivePathsSchema = z
  .array(
    z
      .string({ error: "A sensitive path is a glob, such as src/auth/**." })
      .trim()
      .min(1, { error: "A sensitive path is a glob, such as src/auth/**." })
      .max(255, { error: "Use at most 255 characters for a sensitive path." })
      .regex(/^[^\n\r]+$/, { error: "A sensitive path is one line." }),
  )
  .max(maxSensitivePaths, {
    error: `Give at most ${String(maxSensitivePaths)} sensitive paths.`,
  })
  .refine(
    (paths) =>
      new Set(paths.map((path) => path.toLowerCase())).size === paths.length,
    { error: "Give each sensitive path once." },
  );

/** One rule that decided a score, in plain words with its value (FR-430). */
export const riskReasonSchema = z.object({
  /** What the rule alone makes it. */
  score: z.enum(riskScores),
  text: z.string().min(1).max(500),
});
export type RiskReason = z.infer<typeof riskReasonSchema>;

export const riskAssessmentSchema = z.object({
  score: z.enum(riskScores),
  /** Every rule that decided it. */
  reasons: z.array(riskReasonSchema).min(1).max(20),
  /** The commit it is for: it says nothing of any other. */
  headSha: z.string().min(1),
  rulesVersion: z.number().int().positive(),
});
export type RiskAssessment = z.infer<typeof riskAssessmentSchema>;

/** A merged pull request, as it would have scored (FR-434). */
export const pastRiskSchema = z.object({
  pullRequest: z.number().int().positive(),
  title: z.string(),
  url: z.url(),
  mergedAt: z.iso.datetime({ offset: true }),
  assessment: riskAssessmentSchema,
  /** Why it would have gone to the Owner whatever its score. */
  holds: z.array(z.string()),
  /** Whether the Owner's own label waived its score (FR-433). */
  waived: z.boolean(),
  /** Whether Merge Watch confirmed that it broke the default branch. */
  brokeDefaultBranch: z.boolean(),
});
export type PastRisk = z.infer<typeof pastRiskSchema>;

/** How many merged pull requests the look back covers. */
export const maxPastRisks = 30;

/** The body of `GET /api/floors/:floorId/past-risk-scores`. */
export const pastRisksSchema = z.object({
  pullRequests: z.array(pastRiskSchema).max(maxPastRisks),
  counts: z.object({
    low: z.number().int().min(0),
    medium: z.number().int().min(0),
    high: z.number().int().min(0),
  }),
  /** How many would have merged automatically at each choice. */
  merged: z.object({
    low: z.number().int().min(0),
    medium: z.number().int().min(0),
  }),
});
export type PastRisks = z.infer<typeof pastRisksSchema>;
