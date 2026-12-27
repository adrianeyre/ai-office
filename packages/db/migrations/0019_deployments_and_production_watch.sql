-- from: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- to: ca41b8304ffc257786d22857c5f6fe0aa2898e083c6a94db818a70fd559b9c25
-- Deployments, Production Watch, Staged Rollouts and Outcome Checks: new
-- tables, and what each Floor chose for the first three. Every Floor starts
-- with none of them, so nothing about it changes.

ALTER TABLE "floors" ADD COLUMN "deployments" jsonb;
ALTER TABLE "floors" ADD COLUMN "production_watch" jsonb;
ALTER TABLE "floors" ADD COLUMN "staged_rollouts" jsonb;

ALTER TABLE "scorecard_records" ADD COLUMN "production_errors" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" DROP CONSTRAINT "scorecard_records_counts";
ALTER TABLE "scorecard_records" ADD CONSTRAINT "scorecard_records_counts" CHECK ("scorecard_records"."issue" > 0 AND ("scorecard_records"."rounds_to_approval" IS NULL OR "scorecard_records"."rounds_to_approval" > 0) AND "scorecard_records"."qa_rounds_failed" >= 0 AND "scorecard_records"."stalls" >= 0 AND "scorecard_records"."failures" >= 0 AND "scorecard_records"."rounds_reviewed" >= 0 AND "scorecard_records"."blocking_comments" >= 0 AND "scorecard_records"."unproven_comments" >= 0 AND "scorecard_records"."proofs_held" >= 0 AND "scorecard_records"."plan_findings_accepted" >= 0 AND "scorecard_records"."plan_findings_accepted" <= "scorecard_records"."plan_findings_raised" AND "scorecard_records"."premise_rounds_resolved" >= 0 AND "scorecard_records"."premise_rounds_resolved" <= "scorecard_records"."premise_rounds" AND "scorecard_records"."owner_rounds" >= 0 AND "scorecard_records"."default_branch_breaks" >= 0 AND "scorecard_records"."production_errors" >= 0 AND "scorecard_records"."input_tokens" >= 0 AND "scorecard_records"."output_tokens" >= 0 AND "scorecard_records"."estimated_cost_usd" >= 0);

CREATE TABLE "deployments" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"environment" text NOT NULL,
	"environment_name" text NOT NULL,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"workflow" text NOT NULL,
	"commit_sha" text NOT NULL,
	"state" text NOT NULL,
	"pull_requests" jsonb NOT NULL,
	"rolls_back" text,
	"reason" text DEFAULT '' NOT NULL,
	"run_id" bigint,
	"run_url" text,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"requested_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"notice_id" text,
	"seen_at" timestamp with time zone,
	CONSTRAINT "deployments_environment" CHECK ("deployments"."environment" IN ('staging', 'production')),
	CONSTRAINT "deployments_state" CHECK ("deployments"."state" IN ('waiting', 'starting', 'running', 'waiting_for_github', 'succeeded', 'failed', 'cancelled', 'unknown')),
	CONSTRAINT "deployments_commit" CHECK ("deployments"."commit_sha" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "deployments_ended" CHECK (("deployments"."ended_at" IS NOT NULL) = ("deployments"."state" IN ('succeeded', 'failed', 'cancelled', 'unknown')))
);

CREATE TABLE "deployment_watches" (
	"floor_id" text PRIMARY KEY NOT NULL,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"baseline_sha" text NOT NULL,
	"considered_sha" text NOT NULL,
	"head_sha" text NOT NULL,
	"head_at" timestamp with time zone NOT NULL,
	"ready_sha" text,
	"notice_id" text
);

CREATE TABLE "service_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"service" text NOT NULL,
	"address" text NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "service_tokens_service" CHECK ("service_tokens"."service" IN ('sentry', 'unleash'))
);

CREATE TABLE "production_watches" (
	"floor_id" text PRIMARY KEY NOT NULL,
	"connection" text NOT NULL,
	"baseline_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"notice_id" text,
	"limit_day" text,
	"waiting" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "production_errors" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"connection" text NOT NULL,
	"error_id" text NOT NULL,
	"baseline" boolean NOT NULL,
	"type" text NOT NULL,
	"message" text NOT NULL,
	"sentry_url" text NOT NULL,
	"occurrences" bigint NOT NULL,
	"people" bigint NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);

CREATE TABLE "production_error_issues" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"error_id" text NOT NULL,
	"issue" integer,
	"url" text,
	"frames" jsonb NOT NULL,
	"suspects" jsonb NOT NULL,
	"certain" boolean NOT NULL,
	"previous_issue" integer,
	"comment_id" bigint,
	"counted" bigint NOT NULL,
	"counted_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"confirmed_pull_request" integer,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "production_error_issues_filed" CHECK (("production_error_issues"."issue" IS NULL) = ("production_error_issues"."url" IS NULL))
);

CREATE TABLE "production_error_counts" (
	"floor_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"occurrences" integer NOT NULL,
	"new_errors" integer NOT NULL,
	CONSTRAINT "production_error_counts_floor_id_at_pk" PRIMARY KEY("floor_id","at")
);

CREATE TABLE "rollouts" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"connection" text NOT NULL,
	"flag" text NOT NULL,
	"issue" integer,
	"steps" integer[] NOT NULL,
	"hours" integer NOT NULL,
	"state" text NOT NULL,
	"percent" integer NOT NULL,
	"step_at" timestamp with time zone,
	"pending" jsonb,
	"suggestion" jsonb,
	"notice_id" text,
	"told" text,
	"removal_issue" integer,
	"removal_url" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rollouts_state" CHECK ("rollouts"."state" IN ('off', 'rolling_out', 'finished', 'ended')),
	CONSTRAINT "rollouts_percent" CHECK ("rollouts"."percent" BETWEEN 0 AND 100)
);

CREATE TABLE "outcome_checks" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"session_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"outcome" jsonb NOT NULL,
	"issues" integer[] NOT NULL,
	"state" text NOT NULL,
	"owner_says" boolean NOT NULL,
	"live_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"asked_at" timestamp with time zone,
	"before" double precision,
	"after" double precision,
	"result" text,
	"notice_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "outcome_checks_state" CHECK ("outcome_checks"."state" IN ('being_built', 'not_live', 'counting', 'asked', 'done', 'dropped')),
	CONSTRAINT "outcome_checks_result" CHECK (("outcome_checks"."state" = 'done') = ("outcome_checks"."result" IS NOT NULL) AND ("outcome_checks"."result" IS NULL OR "outcome_checks"."result" IN ('met', 'missed', 'cant_tell')))
);

ALTER TABLE "deployment_watches" ADD CONSTRAINT "deployment_watches_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "outcome_checks" ADD CONSTRAINT "outcome_checks_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "production_error_counts" ADD CONSTRAINT "production_error_counts_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "production_error_issues" ADD CONSTRAINT "production_error_issues_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "production_error_issues" ADD CONSTRAINT "production_error_issues_error_id_production_errors_id_fk" FOREIGN KEY ("error_id") REFERENCES "public"."production_errors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "production_errors" ADD CONSTRAINT "production_errors_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "production_watches" ADD CONSTRAINT "production_watches_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "rollouts" ADD CONSTRAINT "rollouts_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "service_tokens" ADD CONSTRAINT "service_tokens_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "deployments_floor_idx" ON "deployments" USING btree ("floor_id","created_at");
CREATE UNIQUE INDEX "deployments_active_unique" ON "deployments" USING btree ("floor_id","environment") WHERE "deployments"."state" IN ('starting', 'running', 'waiting_for_github');
CREATE UNIQUE INDEX "deployments_waiting_unique" ON "deployments" USING btree ("floor_id","environment") WHERE "deployments"."state" = 'waiting';
CREATE INDEX "outcome_checks_floor_idx" ON "outcome_checks" USING btree ("floor_id");
CREATE UNIQUE INDEX "outcome_checks_session_unique" ON "outcome_checks" USING btree ("floor_id","session_id");
CREATE INDEX "production_error_issues_floor_idx" ON "production_error_issues" USING btree ("floor_id");
CREATE UNIQUE INDEX "production_error_issues_open_unique" ON "production_error_issues" USING btree ("error_id") WHERE "production_error_issues"."closed_at" IS NULL;
CREATE UNIQUE INDEX "production_errors_unique" ON "production_errors" USING btree ("floor_id","connection","error_id");
CREATE INDEX "rollouts_floor_idx" ON "rollouts" USING btree ("floor_id");
CREATE UNIQUE INDEX "rollouts_flag_unique" ON "rollouts" USING btree ("floor_id","flag") WHERE "rollouts"."state" IN ('off', 'rolling_out');
CREATE UNIQUE INDEX "service_tokens_unique" ON "service_tokens" USING btree ("floor_id","service");
