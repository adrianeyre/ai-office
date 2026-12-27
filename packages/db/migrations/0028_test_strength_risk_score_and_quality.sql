-- from: 5ff69b9d3ceb2304166a7d9548fe92e0afc192f7ad14a29130c8bee0b511a5c3
-- to: cc954aae9c1b912b80088bfe9384e4c0a93c0dda828fbf92d29cab60ca92ed78
-- Test Strength, the Risk Score, Regression Budgets, Flaky Test Quarantine and
-- Exploratory QA (issues #213 to #220, #237, #238 and #244).
--
-- Every new Floor setting takes the default that leaves the Floor as it was:
-- each feature off, and the Merge Policy as the Owner chose it. A Scorecard
-- record from before has no Test Strength, which is not the same as none.

ALTER TABLE "floors" DROP CONSTRAINT "floors_merge_policy";
ALTER TABLE "office_settings" DROP CONSTRAINT "office_settings_retention";
ALTER TABLE "floors"
  ADD COLUMN "merge_up_to" text DEFAULT 'low' NOT NULL,
  ADD COLUMN "sensitive_paths" text[] DEFAULT '{**/auth/**,**/auth.*,**/*login*,**/*signin*,**/*sign-in*,**/*session*,**/*password*,**/*permission*,**/billing/**,**/payment*/**,**/*payment*,**/*checkout*,**/.env*,**/*secret*,**/*credential*,**/crypto/**,**/migrations/**,**/schema.sql,**/deploy*/**,**/*deploy*,**/terraform/**,**/k8s/**,**/helm/**,**/dockerfile*,**/docker-compose*}' NOT NULL,
  ADD COLUMN "test_strength" text DEFAULT 'off' NOT NULL,
  ADD COLUMN "test_strength_minutes" integer DEFAULT 15 NOT NULL,
  ADD COLUMN "regression_budgets" boolean DEFAULT false NOT NULL,
  ADD COLUMN "budget_build_command" text DEFAULT '' NOT NULL,
  ADD COLUMN "budget_build_output" text DEFAULT '' NOT NULL,
  ADD COLUMN "budget_pages" text[] DEFAULT '{/}' NOT NULL,
  ADD COLUMN "budget_bundle_percent" double precision DEFAULT 5 NOT NULL,
  ADD COLUMN "budget_bundle_kb" integer DEFAULT 10 NOT NULL,
  ADD COLUMN "budget_speed_blocks" boolean DEFAULT false NOT NULL,
  ADD COLUMN "flaky_checks" text[] DEFAULT '{}' NOT NULL,
  ADD COLUMN "exploratory_qa" boolean DEFAULT false NOT NULL,
  ADD COLUMN "exploratory_minutes" integer DEFAULT 15 NOT NULL,
  ADD COLUMN "exploratory_tokens" integer DEFAULT 200000 NOT NULL,
  ADD CONSTRAINT "floors_merge_policy" CHECK ("floors"."merge_policy" IN ('send_to_me', 'auto_merge', 'auto_merge_up_to')),
  ADD CONSTRAINT "floors_merge_up_to" CHECK ("floors"."merge_up_to" IN ('low', 'medium')),
  ADD CONSTRAINT "floors_test_strength" CHECK ("floors"."test_strength" IN ('off', 'report', 'required') AND "floors"."test_strength_minutes" BETWEEN 5 AND 60),
  ADD CONSTRAINT "floors_regression_budgets" CHECK (cardinality("floors"."budget_pages") BETWEEN 1 AND 10 AND "floors"."budget_bundle_percent" BETWEEN 0 AND 100 AND "floors"."budget_bundle_kb" >= 0),
  ADD CONSTRAINT "floors_exploratory_qa" CHECK ("floors"."exploratory_minutes" BETWEEN 5 AND 60 AND "floors"."exploratory_tokens" BETWEEN 10000 AND 5000000);
ALTER TABLE "scorecard_records"
  ADD COLUMN "breaks_noticed" integer,
  ADD COLUMN "breaks_tried" integer,
  ADD CONSTRAINT "scorecard_records_test_strength" CHECK (("scorecard_records"."breaks_noticed" IS NULL) = ("scorecard_records"."breaks_tried" IS NULL) AND ("scorecard_records"."breaks_tried" IS NULL OR ("scorecard_records"."breaks_tried" > 0 AND "scorecard_records"."breaks_noticed" BETWEEN 0 AND "scorecard_records"."breaks_tried")));
ALTER TABLE "office_settings"
  ADD COLUMN "retention_explorations_days" integer,
  ADD CONSTRAINT "office_settings_retention" CHECK (("office_settings"."retention_request_bodies_days" IS NULL OR "office_settings"."retention_request_bodies_days" BETWEEN 0 AND 3650) AND ("office_settings"."retention_request_metadata_days" IS NULL OR "office_settings"."retention_request_metadata_days" BETWEEN 32 AND 3650) AND ("office_settings"."retention_activity_days" IS NULL OR "office_settings"."retention_activity_days" BETWEEN 30 AND 3650) AND ("office_settings"."retention_connection_deliveries_days" IS NULL OR "office_settings"."retention_connection_deliveries_days" BETWEEN 1 AND 3650) AND ("office_settings"."retention_scorecard_days" IS NULL OR "office_settings"."retention_scorecard_days" BETWEEN 90 AND 3650) AND ("office_settings"."retention_visual_evidence_days" IS NULL OR "office_settings"."retention_visual_evidence_days" BETWEEN 1 AND 3650) AND ("office_settings"."retention_explorations_days" IS NULL OR "office_settings"."retention_explorations_days" BETWEEN 1 AND 3650));

CREATE TABLE "budget_results" (
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"pull_request" integer NOT NULL,
	"head_sha" text NOT NULL,
	"base_sha" text NOT NULL,
	"settings" text NOT NULL,
	"findings" jsonb NOT NULL,
	"speed_measured" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "budget_results_floor_id_issue_head_sha_base_sha_settings_pk" PRIMARY KEY("floor_id","issue","head_sha","base_sha","settings"),
	CONSTRAINT "budget_results_numbers" CHECK ("budget_results"."issue" > 0 AND "budget_results"."pull_request" > 0)
);

CREATE TABLE "explorations" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"pull_request" integer NOT NULL,
	"head_sha" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "explorations_outcome" CHECK ("explorations"."outcome" IN ('running', 'finished', 'time_limit', 'token_limit', 'failed')),
	CONSTRAINT "explorations_numbers" CHECK ("explorations"."issue" > 0 AND "explorations"."pull_request" > 0 AND "explorations"."tokens" >= 0)
);

CREATE TABLE "exploratory_findings" (
	"id" text PRIMARY KEY NOT NULL,
	"exploration_id" text NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"observed" text NOT NULL,
	"steps" text[] NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"issue" integer,
	"issue_url" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "exploratory_findings_state" CHECK ("exploratory_findings"."state" IN ('waiting', 'accepted', 'dismissed') AND ("exploratory_findings"."state" = 'waiting') = ("exploratory_findings"."decided_at" IS NULL))
);

CREATE TABLE "exploratory_recordings" (
	"id" text PRIMARY KEY NOT NULL,
	"finding_id" text NOT NULL,
	"position" integer NOT NULL,
	"media_type" text NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "exploratory_recordings_media_type" CHECK ("exploratory_recordings"."media_type" IN ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "exploratory_recordings_size" CHECK (octet_length("exploratory_recordings"."content") BETWEEN 1 AND 4194304)
);

CREATE TABLE "flaky_test_evidence" (
	"flaky_test_id" text NOT NULL,
	"sha" text NOT NULL,
	"failed_url" text NOT NULL,
	"passed_url" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "flaky_test_evidence_flaky_test_id_sha_pk" PRIMARY KEY("flaky_test_id","sha")
);

CREATE TABLE "flaky_tests" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"notice_id" text,
	"issue" integer,
	"issue_url" text,
	"quarantined_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"end_reason" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "flaky_tests_state" CHECK ("flaky_tests"."state" IN ('suspected', 'proposed', 'quarantined', 'ended', 'declined')),
	CONSTRAINT "flaky_tests_quarantine" CHECK ("flaky_tests"."state" <> 'quarantined' OR ("flaky_tests"."quarantined_at" IS NOT NULL AND "flaky_tests"."ends_at" IS NOT NULL)),
	CONSTRAINT "flaky_tests_end_reason" CHECK ("flaky_tests"."end_reason" IS NULL OR "flaky_tests"."end_reason" IN ('expired', 'fix_merged', 'owner'))
);

CREATE TABLE "risk_scores" (
	"floor_id" text NOT NULL,
	"pull_request" integer NOT NULL,
	"head_sha" text NOT NULL,
	"score" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"rules_version" integer NOT NULL,
	"inputs" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "risk_scores_floor_id_pull_request_head_sha_pk" PRIMARY KEY("floor_id","pull_request","head_sha"),
	CONSTRAINT "risk_scores_score" CHECK ("risk_scores"."score" IN ('low', 'medium', 'high')),
	CONSTRAINT "risk_scores_pull_request" CHECK ("risk_scores"."pull_request" > 0)
);

CREATE TABLE "test_strengths" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "test_strengths_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"pull_request" integer NOT NULL,
	"round" integer NOT NULL,
	"head_sha" text NOT NULL,
	"checked_sha" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "test_strengths_numbers" CHECK ("test_strengths"."issue" > 0 AND "test_strengths"."pull_request" > 0 AND "test_strengths"."round" > 0)
);

ALTER TABLE "budget_results" ADD CONSTRAINT "budget_results_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "explorations" ADD CONSTRAINT "explorations_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "exploratory_findings" ADD CONSTRAINT "exploratory_findings_exploration_id_explorations_id_fk" FOREIGN KEY ("exploration_id") REFERENCES "public"."explorations"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "exploratory_recordings" ADD CONSTRAINT "exploratory_recordings_finding_id_exploratory_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."exploratory_findings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "flaky_test_evidence" ADD CONSTRAINT "flaky_test_evidence_flaky_test_id_flaky_tests_id_fk" FOREIGN KEY ("flaky_test_id") REFERENCES "public"."flaky_tests"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "flaky_tests" ADD CONSTRAINT "flaky_tests_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "risk_scores" ADD CONSTRAINT "risk_scores_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "test_strengths" ADD CONSTRAINT "test_strengths_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "budget_results_pull_request_idx" ON "budget_results" USING btree ("floor_id","pull_request");
CREATE UNIQUE INDEX "explorations_one_per_head" ON "explorations" USING btree ("floor_id","pull_request","head_sha");
CREATE INDEX "exploratory_findings_exploration_idx" ON "exploratory_findings" USING btree ("exploration_id");
CREATE INDEX "exploratory_recordings_finding_idx" ON "exploratory_recordings" USING btree ("finding_id");
CREATE UNIQUE INDEX "flaky_tests_one_each" ON "flaky_tests" USING btree ("floor_id","name");
CREATE UNIQUE INDEX "test_strengths_one_per_round" ON "test_strengths" USING btree ("floor_id","issue","round");
CREATE INDEX "test_strengths_pull_request_idx" ON "test_strengths" USING btree ("floor_id","pull_request");
