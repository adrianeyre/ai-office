-- from: ea2b4491db978c29868c4762ff96b7ab6e1c8a3a67b4a0e6d67ca4561bf9d333
-- to: ce481ed2be129c2a68fcace1851705816969cc5eb69245947cd4635370219962
-- Coder Trials: whether each finished issue qualifies, the trials and their
-- attempts. An Agent may have a Set-up for issues of some Sizes, and only
-- some of its Role's Skills; every Agent there is has neither, so works as
-- it did.

ALTER TABLE "agents" ADD COLUMN "setups" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "agents" ADD COLUMN "skills" text[];
CREATE TABLE "coder_trial_attempts" (
	"trial_id" bigint NOT NULL,
	"issue" integer NOT NULL,
	"setup" integer NOT NULL,
	"title" text NOT NULL,
	"size" text,
	"passed" boolean NOT NULL,
	"unfair" boolean DEFAULT false NOT NULL,
	"tokens" bigint NOT NULL,
	"cost" double precision,
	"milliseconds" bigint NOT NULL,
	"diff" text NOT NULL,
	"output" text NOT NULL,
	CONSTRAINT "coder_trial_attempts_trial_id_issue_setup_pk" PRIMARY KEY("trial_id","issue","setup"),
	CONSTRAINT "coder_trial_attempts_unfair" CHECK (NOT ("coder_trial_attempts"."passed" AND "coder_trial_attempts"."unfair") AND "coder_trial_attempts"."setup" BETWEEN 0 AND 2)
);

CREATE TABLE "coder_trial_checks" (
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"key" text NOT NULL,
	"start_sha" text NOT NULL,
	"head_sha" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"size" text,
	"pull_request" integer,
	"merged_at" timestamp with time zone NOT NULL,
	"qualifies" boolean NOT NULL,
	"reason" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coder_trial_checks_floor_id_issue_pk" PRIMARY KEY("floor_id","issue"),
	CONSTRAINT "coder_trial_checks_qualifies" CHECK ("coder_trial_checks"."qualifies" = ("coder_trial_checks"."reason" = '') AND (NOT "coder_trial_checks"."qualifies" OR ("coder_trial_checks"."start_sha" <> '' AND "coder_trial_checks"."head_sha" <> '' AND "coder_trial_checks"."pull_request" IS NOT NULL)))
);

CREATE TABLE "coder_trials" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "coder_trials_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"agent_name" text NOT NULL,
	"setups" jsonb NOT NULL,
	"issues" integer[] NOT NULL,
	"left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_limit" bigint NOT NULL,
	"tokens_used" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"use" jsonb,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "coder_trials_status" CHECK ("coder_trials"."status" IN ('running', 'finished', 'out_of_tokens', 'capped', 'stopped', 'interrupted', 'failed') AND ("coder_trials"."status" = 'running') = ("coder_trials"."ended_at" IS NULL)),
	CONSTRAINT "coder_trials_counts" CHECK (cardinality("coder_trials"."issues") BETWEEN 5 AND 20 AND jsonb_array_length("coder_trials"."setups") BETWEEN 2 AND 3 AND "coder_trials"."token_limit" > 0 AND "coder_trials"."tokens_used" >= 0)
);

ALTER TABLE "coder_trial_attempts" ADD CONSTRAINT "coder_trial_attempts_trial_id_coder_trials_id_fk" FOREIGN KEY ("trial_id") REFERENCES "public"."coder_trials"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coder_trial_checks" ADD CONSTRAINT "coder_trial_checks_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coder_trials" ADD CONSTRAINT "coder_trials_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "coder_trials_floor" ON "coder_trials" USING btree ("floor_id","id");
CREATE UNIQUE INDEX "coder_trials_one_running" ON "coder_trials" USING btree ("floor_id") WHERE "coder_trials"."status" = 'running';
