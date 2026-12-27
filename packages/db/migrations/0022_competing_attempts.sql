-- from: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- to: 4098ce9d133dc97db9c9b66a84678ee963d66730204f94f0be3168db07cca2c1
-- Competing Attempts (PRD "Competing Attempts", #243): off on every Floor
-- until the Owner turns it on (FR-537), so nothing changes by itself. Work
-- recorded on the Scorecard before this competed with nothing.

ALTER TABLE "floors"
  ADD COLUMN "competing_attempts" jsonb DEFAULT '{"mode": "off", "attempts": 2, "models": []}' NOT NULL;

ALTER TABLE "scorecard_records" ADD COLUMN "attempts_won" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD COLUMN "attempts_lost" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" ADD CONSTRAINT "scorecard_records_attempts" CHECK ("scorecard_records"."attempts_won" >= 0 AND "scorecard_records"."attempts_lost" >= 0);

CREATE TABLE "competing_attempts" (
  "competition_id" bigint NOT NULL,
  "letter" text NOT NULL,
  "ai_provider" text NOT NULL,
  "model" text NOT NULL,
  "status" text NOT NULL,
  "tests" text,
  "failing_tests" integer,
  "changed_lines" integer DEFAULT 0 NOT NULL,
  "tokens" bigint DEFAULT 0 NOT NULL,
  "cost" double precision,
  "chosen" boolean DEFAULT false NOT NULL,
  "problem" text DEFAULT '' NOT NULL,
  "diff" text DEFAULT '' NOT NULL,
  "test_output" text DEFAULT '' NOT NULL,
  CONSTRAINT "competing_attempts_competition_id_letter_pk" PRIMARY KEY("competition_id","letter"),
  CONSTRAINT "competing_attempts_status" CHECK ("competing_attempts"."letter" IN ('A', 'B', 'C') AND "competing_attempts"."status" IN ('running', 'finished', 'failed', 'no_change', 'not_run') AND ("competing_attempts"."tests" IS NULL OR "competing_attempts"."tests" IN ('passed', 'failed', 'could_not_run', 'no_command'))),
  CONSTRAINT "competing_attempts_counts" CHECK ("competing_attempts"."changed_lines" >= 0 AND "competing_attempts"."tokens" >= 0 AND ("competing_attempts"."failing_tests" IS NULL OR "competing_attempts"."failing_tests" >= 0))
);
CREATE TABLE "competitions" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "competitions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "issue" integer NOT NULL,
  "issue_title" text NOT NULL,
  "issue_url" text NOT NULL,
  "size" text,
  "agent_id" text NOT NULL,
  "status" text NOT NULL,
  "chosen_by" text,
  "reviewer" text,
  "reason" text DEFAULT '' NOT NULL,
  "choosing_tokens" bigint DEFAULT 0 NOT NULL,
  "choosing_cost" double precision DEFAULT 0,
  "started_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  CONSTRAINT "competitions_status" CHECK ("competitions"."status" IN ('running', 'chosen', 'all_failed', 'nothing', 'interrupted') AND ("competitions"."status" = 'running') = ("competitions"."ended_at" IS NULL)),
  CONSTRAINT "competitions_chosen_by" CHECK ("competitions"."chosen_by" IS NULL OR "competitions"."chosen_by" IN ('tests', 'reviewer', 'smallest', 'fewest_failures')),
  CONSTRAINT "competitions_counts" CHECK ("competitions"."issue" > 0 AND "competitions"."choosing_tokens" >= 0 AND ("competitions"."size" IS NULL OR "competitions"."size" IN ('small', 'medium', 'large')))
);
ALTER TABLE "competing_attempts" ADD CONSTRAINT "competing_attempts_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "competing_attempts_one_chosen" ON "competing_attempts" USING btree ("competition_id") WHERE "competing_attempts"."chosen";
CREATE INDEX "competitions_floor" ON "competitions" USING btree ("floor_id","issue","id");
CREATE INDEX "competitions_started_at" ON "competitions" USING btree ("started_at");
