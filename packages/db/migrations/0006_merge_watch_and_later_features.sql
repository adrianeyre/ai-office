-- from: 73dd8fe368424f164409ab43c03cc92156eee65e4c98584f12c6b90f9e0e1bf5
-- to: 66d643bcf429636f87a4d643af16417e0aa6fa8d482d245feeb576944aa328a0
-- Issues #108 to #114 and #151 to #153: Merge Watch, the duplicate check,
-- Skill history and Joint Batches, each its own PRD.
--
-- - Every Floor has Merge Watch on (FR-206): it starts watching its default
--   branch as that is now, so nothing broken before is reported, and a
--   Floor without CI is watched for nothing. No break is recorded yet.
-- - Work can stand at the front of its Floor's queue (FR-213); none does.
-- - The Scorecard counts merges that broke the default branch (FR-214).
--   Work recorded before counts none.
-- - Triage keeps what an issue it flagged repeats, or what fixed it
--   (FR-312), and the matches the Owner turned down (FR-313).
-- - Every Skill in the library is its version 1, as it was last changed
--   (FR-316), with no past versions. Who made it, and what its source held
--   when it was imported, are not known; the daily check reads the source.
-- - Joint Batches (FR-323; ADR 0028), their Plans and their issues. There
--   are none.

-- #108 to #114: Merge Watch
ALTER TABLE "floors" ADD COLUMN "merge_watch" boolean DEFAULT true NOT NULL;
ALTER TABLE "work_queue" ADD COLUMN "front" boolean DEFAULT false NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "default_branch_breaks" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" DROP CONSTRAINT IF EXISTS "scorecard_records_counts";
ALTER TABLE "scorecard_records" ADD CONSTRAINT "scorecard_records_counts" CHECK ("scorecard_records"."issue" > 0 AND ("scorecard_records"."rounds_to_approval" IS NULL OR "scorecard_records"."rounds_to_approval" > 0) AND "scorecard_records"."qa_rounds_failed" >= 0 AND "scorecard_records"."stalls" >= 0 AND "scorecard_records"."failures" >= 0 AND "scorecard_records"."rounds_reviewed" >= 0 AND "scorecard_records"."blocking_comments" >= 0 AND "scorecard_records"."unproven_comments" >= 0 AND "scorecard_records"."proofs_held" >= 0 AND "scorecard_records"."plan_findings_accepted" >= 0 AND "scorecard_records"."plan_findings_accepted" <= "scorecard_records"."plan_findings_raised" AND "scorecard_records"."premise_rounds_resolved" >= 0 AND "scorecard_records"."premise_rounds_resolved" <= "scorecard_records"."premise_rounds" AND "scorecard_records"."owner_rounds" >= 0 AND "scorecard_records"."default_branch_breaks" >= 0 AND "scorecard_records"."input_tokens" >= 0 AND "scorecard_records"."output_tokens" >= 0 AND "scorecard_records"."estimated_cost_usd" >= 0);

CREATE TABLE "merge_watches" (
	"floor_id" text PRIMARY KEY NOT NULL,
	"branch" text NOT NULL,
	"since_sha" text NOT NULL,
	"has_ci" boolean DEFAULT true NOT NULL,
	"reruns" jsonb DEFAULT '[]' NOT NULL
);

CREATE TABLE "merge_breaks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "merge_breaks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"branch" text NOT NULL,
	"checks" jsonb NOT NULL,
	"broken_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"notice_id" text,
	"revert" jsonb,
	"choice" text,
	"fix_issue" integer,
	"held" jsonb DEFAULT '[]' NOT NULL,
	"blamed_issues" integer[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "merge_breaks_choice" CHECK ("merge_breaks"."choice" IS NULL OR "merge_breaks"."choice" IN ('revert', 'fix', 'leave')),
	CONSTRAINT "merge_breaks_fix_issue" CHECK ("merge_breaks"."fix_issue" IS NULL OR "merge_breaks"."fix_issue" > 0)
);
ALTER TABLE "merge_watches" ADD CONSTRAINT "merge_watches_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "merge_breaks" ADD CONSTRAINT "merge_breaks_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "merge_breaks_one_open" ON "merge_breaks" USING btree ("floor_id") WHERE "merge_breaks"."ended_at" IS NULL;
CREATE INDEX "merge_breaks_fix_idx" ON "merge_breaks" USING btree ("floor_id","fix_issue");

-- #151: the duplicate check
ALTER TABLE "issue_triage" ADD COLUMN "match" jsonb;
ALTER TABLE "issue_triage" DROP CONSTRAINT IF EXISTS "issue_triage_status";
ALTER TABLE "issue_triage" ADD CONSTRAINT "issue_triage_status" CHECK ("issue_triage"."status" IN ('clear', 'waiting', 'routing', 'flagged'));

CREATE TABLE "dismissed_matches" (
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"dismissed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dismissed_matches_floor_id_issue_kind_ref_pk" PRIMARY KEY("floor_id","issue","kind","ref"),
	CONSTRAINT "dismissed_matches_issue" CHECK ("dismissed_matches"."issue" > 0),
	CONSTRAINT "dismissed_matches_kind" CHECK ("dismissed_matches"."kind" IN ('issue', 'pull_request', 'commit'))
);
ALTER TABLE "dismissed_matches" ADD CONSTRAINT "dismissed_matches_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;

-- #152: Skill history
ALTER TABLE "skills" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "skills" ADD COLUMN "version_change" text DEFAULT 'added' NOT NULL;
ALTER TABLE "skills" ADD COLUMN "version_at" timestamp with time zone;
UPDATE "skills" SET "version_at" = "updated_at";
ALTER TABLE "skills" ALTER COLUMN "version_at" SET NOT NULL;
ALTER TABLE "skills" ADD COLUMN "version_by" jsonb;
ALTER TABLE "skills" ADD COLUMN "imported_digest" text;
ALTER TABLE "skills" ADD CONSTRAINT "skills_version_change" CHECK ("skills"."version_change" IN ('added', 'edited', 'updated', 'restored', 'configured'));

CREATE TABLE "skill_versions" (
	"skill_id" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"source" text NOT NULL,
	"git_url" text,
	"git_ref" text,
	"git_commit" text,
	"git_path" text,
	"files" jsonb NOT NULL,
	"digest" text NOT NULL,
	"imported_digest" text,
	"reviewed_at" timestamp with time zone,
	"version_change" text NOT NULL,
	"version_at" timestamp with time zone NOT NULL,
	"version_by" jsonb,
	CONSTRAINT "skill_versions_skill_id_version_pk" PRIMARY KEY("skill_id","version"),
	CONSTRAINT "skill_versions_change" CHECK ("skill_versions"."version_change" IN ('added', 'edited', 'updated', 'restored', 'configured'))
);

CREATE TABLE "skill_source_checks" (
	"skill_id" text PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"error" text,
	"git_commit" text,
	"digest" text,
	"files" jsonb
);
ALTER TABLE "skill_versions" ADD CONSTRAINT "skill_versions_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "skill_source_checks" ADD CONSTRAINT "skill_source_checks_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;

-- #153: Joint Batches
CREATE TABLE "joint_batches" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "joint_batches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"lead_floor_id" text NOT NULL,
	"floor_ids" text[] NOT NULL,
	"goal" text NOT NULL,
	"status" text NOT NULL,
	"chat_message_id" bigint,
	"approved_version" integer,
	"problem" text,
	"notice_id" text,
	"notice_about" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "joint_batches_status" CHECK ("joint_batches"."status" IN ('planning', 'awaiting_approval', 'in_progress', 'finished', 'stopped', 'discarded', 'not_planned')),
	CONSTRAINT "joint_batches_floors" CHECK (cardinality("joint_batches"."floor_ids") BETWEEN 2 AND 3 AND "joint_batches"."floor_ids"[1] = "joint_batches"."lead_floor_id")
);

CREATE TABLE "joint_batch_plans" (
	"joint_batch_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"summary" text NOT NULL,
	"suggestion" text NOT NULL,
	"note" text,
	"items" jsonb NOT NULL,
	"checks" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "joint_batch_plans_joint_batch_id_version_pk" PRIMARY KEY("joint_batch_id","version"),
	CONSTRAINT "joint_batch_plans_version" CHECK ("joint_batch_plans"."version" > 0)
);

CREATE TABLE "joint_batch_issues" (
	"joint_batch_id" bigint NOT NULL,
	"key" integer NOT NULL,
	"version" integer NOT NULL,
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"url" text NOT NULL,
	"batch_id" bigint,
	"state" text NOT NULL,
	"pull_request" integer,
	"pull_request_url" text,
	"merge_sha" text,
	CONSTRAINT "joint_batch_issues_joint_batch_id_key_pk" PRIMARY KEY("joint_batch_id","key"),
	CONSTRAINT "joint_batch_issues_state" CHECK ("joint_batch_issues"."state" IN ('waiting', 'working', 'merged', 'failed', 'dropped')),
	CONSTRAINT "joint_batch_issues_numbers" CHECK ("joint_batch_issues"."key" > 0 AND "joint_batch_issues"."version" > 0 AND "joint_batch_issues"."issue" > 0 AND ("joint_batch_issues"."pull_request" IS NULL OR "joint_batch_issues"."pull_request" > 0))
);
ALTER TABLE "joint_batches" ADD CONSTRAINT "joint_batches_lead_floor_id_floors_id_fk" FOREIGN KEY ("lead_floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "joint_batches" ADD CONSTRAINT "joint_batches_chat_message_id_manager_chat_messages_id_fk" FOREIGN KEY ("chat_message_id") REFERENCES "public"."manager_chat_messages"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "joint_batches_floors_idx" ON "joint_batches" USING gin ("floor_ids");
CREATE INDEX "joint_batches_status_idx" ON "joint_batches" USING btree ("status");
ALTER TABLE "joint_batch_plans" ADD CONSTRAINT "joint_batch_plans_joint_batch_id_joint_batches_id_fk" FOREIGN KEY ("joint_batch_id") REFERENCES "public"."joint_batches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "joint_batch_issues" ADD CONSTRAINT "joint_batch_issues_joint_batch_id_joint_batches_id_fk" FOREIGN KEY ("joint_batch_id") REFERENCES "public"."joint_batches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "joint_batch_issues" ADD CONSTRAINT "joint_batch_issues_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "joint_batch_issues" ADD CONSTRAINT "joint_batch_issues_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "joint_batch_issues_issue_idx" ON "joint_batch_issues" USING btree ("floor_id","issue");
