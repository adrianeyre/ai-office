import { z } from "zod";

import { stages } from "./roles.ts";
import { issueSizes } from "./triage.ts";

// Model Recommendations (their own PRD, FR-506 to FR-515): for each Agent and
// each Size it takes, whether the Scorecard shows a cheaper Model doing the
// work well enough. Sums alone: no Model is asked, and nothing changes until
// the Owner approves.

/** The finished issues of a Size behind each Model compared (FR-507). */
export const minRecommendationIssues = 20;
/** How far below today's merged rate, in percentage points (FR-508). */
export const maxPointsWorse = 5;
/** How much less a merged issue must cost, in percent (FR-508). */
export const minPercentCheaper = 30;

const count = z.number().int().min(0);

/** What a Model did on the Floor, in one Role, on issues of one Size. */
export const modelRecordSchema = z.object({
  model: z.string(),
  /** Merged, closed or handed to the Owner. */
  finished: count,
  merged: count,
  /** Estimated, in US dollars; null with none merged, or no price. */
  costPerMerged: z.number().min(0).nullable(),
});
export type ModelRecord = z.infer<typeof modelRecordSchema>;

export const recommendationAdviceSchema = z.discriminatedUnion("kind", [
  /** A Model to change to, with what to expect (FR-509). */
  z.object({
    kind: z.literal("change"),
    aiProvider: z.string(),
    record: modelRecordSchema,
    /** Percentage points: below nought is worse. */
    points: z.number(),
    /** For a merged issue: the saving, in percent and in US dollars. */
    percentCheaper: z.number(),
    saving: z.number(),
  }),
  /** A cheaper Model with too little of a record: try it first (FR-510). */
  z.object({
    kind: z.literal("trial"),
    aiProvider: z.string(),
    record: modelRecordSchema,
  }),
  /** Too little evidence, and how many more issues it needs (FR-511). */
  z.object({
    kind: z.literal("too_few"),
    /** The Model that needs them. */
    model: z.string(),
    needed: z.number().int().positive(),
  }),
  /** Nothing to change, and why. */
  z.object({
    kind: z.literal("none"),
    why: z.enum(["no_better", "no_other", "no_price", "none_merged"]),
  }),
]);
export type RecommendationAdvice = z.infer<typeof recommendationAdviceSchema>;

/** What the Scorecard says of one Agent's Model for one Size. */
export const modelRecommendationSchema = z.object({
  agentId: z.string(),
  agentName: z.string(),
  stage: z.enum(stages),
  size: z.enum(issueSizes),
  /** Today's Model for that Size, and its record. */
  today: modelRecordSchema,
  /** Every other Model that finished such issues, most first. */
  others: z.array(modelRecordSchema),
  advice: recommendationAdviceSchema,
});
export type ModelRecommendation = z.infer<typeof modelRecommendationSchema>;

/** `GET /api/floors/:floorId/model-recommendations`. */
export const modelRecommendationsSchema = z.object({
  recommendations: z.array(modelRecommendationSchema),
});
export type ModelRecommendations = z.infer<typeof modelRecommendationsSchema>;

/** `POST /api/floors/:floorId/model-recommendations/approve`. */
export const approveRecommendationSchema = z.strictObject({
  agentId: z.string().min(1).max(200),
  size: z.enum(issueSizes),
  /** What the Owner was shown, which must still be recommended. */
  model: z.string().min(1).max(200),
});
export type ApproveRecommendation = z.infer<typeof approveRecommendationSchema>;

export const modelRecommendationErrorCodes = {
  /** The figures no longer support it (FR-512). */
  noLongerHolds: "model_recommendation_no_longer_holds",
} as const;
