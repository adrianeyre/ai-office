-- from: a2b5d97315c1d1334cfdf20a1df9aa1dae2a7c8a3554bd05121730a3a81059cc
-- to: 13f9a6f8d385f7f3c41acf05cb0409af69485a96fc0668901ae2a6616c88ca21
-- Learning from corrections (PRD "Learning from corrections", #117 to #119):
--
-- - What the Owner and reviewers had to put right is kept as Corrections for
--   90 days (FR-221, FR-222). None is recorded from before: the first weekly
--   run reads what is recorded from now on.
-- - Each Floor's Manager looks for those that repeat once a week, on Mondays
--   at 09:00 until the Owner chooses otherwise, and it is on (FR-223,
--   FR-229). Its runs, and when the next comes round, are kept.
-- - A proposed Guideline says whether it came from Corrections, and which
--   (FR-228). Every proposal so far came from an Agent's own work.

ALTER TABLE "floors"
  ADD COLUMN "learn_from_corrections" boolean DEFAULT true NOT NULL,
  ADD COLUMN "corrections_day" integer DEFAULT 1 NOT NULL,
  ADD COLUMN "corrections_time" text DEFAULT '09:00' NOT NULL,
  ADD COLUMN "corrections_token_cap" bigint;
ALTER TABLE "floors" ADD CONSTRAINT "floors_corrections" CHECK ("floors"."corrections_day" BETWEEN 0 AND 6 AND "floors"."corrections_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ("floors"."corrections_token_cap" IS NULL OR "floors"."corrections_token_cap" > 0));
ALTER TABLE "guideline_proposals"
  ADD COLUMN "from_corrections" boolean DEFAULT false NOT NULL;

CREATE TABLE "correction_runs" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "correction_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  "finished_at" timestamp with time zone,
  "outcome" text NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "proposals" integer DEFAULT 0 NOT NULL,
  "last_correction_id" bigint,
  "tokens" bigint DEFAULT 0 NOT NULL,
  CONSTRAINT "correction_runs_outcome" CHECK ("correction_runs"."outcome" IN ('running', 'finished', 'skipped', 'failed') AND ("correction_runs"."outcome" = 'running') = ("correction_runs"."finished_at" IS NULL)),
  CONSTRAINT "correction_runs_counts" CHECK ("correction_runs"."proposals" BETWEEN 0 AND 3 AND "correction_runs"."tokens" >= 0)
);

CREATE TABLE "correction_schedules" (
  "floor_id" text PRIMARY KEY NOT NULL,
  "next_run_at" timestamp with time zone NOT NULL
);

CREATE TABLE "corrections" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "issue" integer NOT NULL,
  "source" text NOT NULL,
  "author" text NOT NULL,
  "source_key" text NOT NULL,
  "path" text,
  "text" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  CONSTRAINT "corrections_issue" CHECK ("corrections"."issue" > 0),
  CONSTRAINT "corrections_source" CHECK ("corrections"."source" IN ('send_back', 'owner_comment', 'plan_changes', 'review_comment') AND "corrections"."author" = CASE WHEN "corrections"."source" = 'review_comment' THEN 'reviewer' ELSE 'owner' END),
  CONSTRAINT "corrections_text" CHECK (length("corrections"."text") BETWEEN 1 AND 4000)
);

CREATE TABLE "guideline_proposal_corrections" (
  "proposal_id" bigint NOT NULL,
  "correction_id" bigint NOT NULL,
  CONSTRAINT "guideline_proposal_corrections_proposal_id_correction_id_pk" PRIMARY KEY("proposal_id","correction_id")
);
ALTER TABLE "correction_runs" ADD CONSTRAINT "correction_runs_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "correction_schedules" ADD CONSTRAINT "correction_schedules_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "guideline_proposal_corrections" ADD CONSTRAINT "guideline_proposal_corrections_proposal_id_guideline_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."guideline_proposals"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "guideline_proposal_corrections" ADD CONSTRAINT "guideline_proposal_corrections_correction_id_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."corrections"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "correction_runs_floor" ON "correction_runs" USING btree ("floor_id","id");
CREATE UNIQUE INDEX "corrections_source_unique" ON "corrections" USING btree ("floor_id","source_key");
CREATE INDEX "corrections_floor" ON "corrections" USING btree ("floor_id","id");
CREATE INDEX "corrections_created" ON "corrections" USING btree ("created_at");
CREATE INDEX "guideline_proposal_corrections_correction" ON "guideline_proposal_corrections" USING btree ("correction_id");
