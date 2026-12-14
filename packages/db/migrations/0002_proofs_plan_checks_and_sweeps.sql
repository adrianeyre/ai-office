-- from: 2dbae3d727ff856d0da2f32f391921f1ee5d784a91d4bcaa31dba2b09e63b1be
-- to: 7e6601e516f6fee6b0110c4f9ce92f1c73bd952173b6c305dd26dc322862aa65
-- Issues #75 to #83, the Proofs, Plan Checks and Sweeps PRD:
--
-- - Proofs required (FR-152; ADR 0021), a Floor setting. Every existing
--   Floor starts with it off (ADR 0020): a new Floor from the Development,
--   Mobile app, Infrastructure, Design system or Data and analytics
--   template starts with it on, which the template says, not the column.
-- - A Handoff back to the coder can make its next round a Premise Round
--   (FR-160); none of those already kept does.
-- - A Batch keeps its Plan Check (FR-164 to FR-169); none had one.
-- - A Recurring Goal can run a Sweep (FR-148), and a Sweep's run ends
--   `filed`; every existing one is in the Owner's words and keeps them.
-- - The Scorecard's records count Unproven comments, Proofs that held,
--   Plan Check findings raised and accepted, and Premise Rounds given and
--   resolved (FR-170 to FR-172); every existing record counts none.

ALTER TABLE "floors" ADD COLUMN "proofs_required" boolean DEFAULT false NOT NULL;
ALTER TABLE "handoffs" ADD COLUMN "premise_round" boolean DEFAULT false NOT NULL;
ALTER TABLE "batches" ADD COLUMN "plan_check" jsonb;
ALTER TABLE "recurring_goals" ADD COLUMN "sweep" text;
ALTER TABLE "recurring_goals" ADD CONSTRAINT "recurring_goals_sweep" CHECK ("recurring_goals"."sweep" IS NULL OR "recurring_goals"."sweep" IN ('test-audit', 'code-health', 'ci-audit', 'shared-code'));
ALTER TABLE "recurring_goal_runs" DROP CONSTRAINT "recurring_goal_runs_outcome";
ALTER TABLE "recurring_goal_runs" ADD CONSTRAINT "recurring_goal_runs_outcome" CHECK ("recurring_goal_runs"."outcome" IN ('running', 'planned', 'filed', 'skipped', 'failed') AND ("recurring_goal_runs"."outcome" = 'running') = ("recurring_goal_runs"."finished_at" IS NULL));
ALTER TABLE "scorecard_records" ADD COLUMN "unproven_comments" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "proofs_held" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "plan_findings_raised" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "plan_findings_accepted" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "premise_rounds" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "premise_rounds_resolved" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" DROP CONSTRAINT "scorecard_records_counts";
ALTER TABLE "scorecard_records" ADD CONSTRAINT "scorecard_records_counts" CHECK ("scorecard_records"."issue" > 0 AND ("scorecard_records"."rounds_to_approval" IS NULL OR "scorecard_records"."rounds_to_approval" > 0) AND "scorecard_records"."qa_rounds_failed" >= 0 AND "scorecard_records"."stalls" >= 0 AND "scorecard_records"."failures" >= 0 AND "scorecard_records"."rounds_reviewed" >= 0 AND "scorecard_records"."blocking_comments" >= 0 AND "scorecard_records"."unproven_comments" >= 0 AND "scorecard_records"."proofs_held" >= 0 AND "scorecard_records"."plan_findings_accepted" >= 0 AND "scorecard_records"."plan_findings_accepted" <= "scorecard_records"."plan_findings_raised" AND "scorecard_records"."premise_rounds_resolved" >= 0 AND "scorecard_records"."premise_rounds_resolved" <= "scorecard_records"."premise_rounds" AND "scorecard_records"."input_tokens" >= 0 AND "scorecard_records"."output_tokens" >= 0 AND "scorecard_records"."estimated_cost_usd" >= 0);
