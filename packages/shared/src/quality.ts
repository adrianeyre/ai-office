import { z } from "zod";

import { explorationSchema } from "./exploratory-qa.ts";
import { budgetRecordSchema } from "./regression-budgets.ts";
import { riskAssessmentSchema } from "./risk-score.ts";
import { testStrengthRecordSchema } from "./test-strength.ts";

/**
 * What AI Office measured of a pull request, for its page and its Notice
 * (`GET /api/floors/:floorId/pull-requests/:pullRequest/quality`).
 */
export const pullRequestQualitySchema = z.object({
  /** Its latest Risk Score; null before it is ready to merge. */
  risk: riskAssessmentSchema.nullable(),
  /** Each of its issues' latest result. */
  testStrength: z.array(testStrengthRecordSchema),
  budgets: z.array(budgetRecordSchema),
  /** Its latest exploration. */
  exploration: explorationSchema.nullable(),
});
export type PullRequestQuality = z.infer<typeof pullRequestQualitySchema>;
