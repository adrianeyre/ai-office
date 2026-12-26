-- from: 794f4803650e40602dd207cd77757ea57b765d925fdb22e868bab308c88c2e1f
-- to: 29f8ff17299e473f5aabdfd5d10af2940b137bf1cd4f426cef3f91c00ce1b374
-- Reviewer trials (PRD "Reviewer trials", #147): Known Bugs, the pull
-- requests they are on as they were reviewed, and the trials' results.

CREATE TABLE "known_bugs" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "known_bugs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "pull_request" integer NOT NULL,
  "path" text NOT NULL,
  "line" integer NOT NULL,
  "description" text NOT NULL,
  "added_at" timestamp with time zone NOT NULL,
  CONSTRAINT "known_bugs_line" CHECK ("known_bugs"."line" > 0)
);
CREATE TABLE "reviewed_pull_requests" (
  "floor_id" text NOT NULL,
  "pull_request" integer NOT NULL,
  "title" text NOT NULL,
  "branch" text NOT NULL,
  "base_sha" text NOT NULL,
  "head_sha" text NOT NULL,
  "issue" integer,
  "issue_title" text NOT NULL,
  "issue_body" text NOT NULL,
  "reviewed_at" timestamp with time zone,
  CONSTRAINT "reviewed_pull_requests_floor_id_pull_request_pk" PRIMARY KEY("floor_id","pull_request"),
  CONSTRAINT "reviewed_pull_requests_numbers" CHECK ("reviewed_pull_requests"."pull_request" > 0 AND ("reviewed_pull_requests"."issue" IS NULL OR "reviewed_pull_requests"."issue" > 0))
);
CREATE TABLE "reviewer_trial_reviews" (
  "trial_id" bigint NOT NULL,
  "pull_request" integer NOT NULL,
  "model" text NOT NULL,
  "readable" boolean NOT NULL,
  "bugs" integer NOT NULL,
  "caught" integer NOT NULL,
  "wrong_blocks" jsonb NOT NULL,
  "tokens" bigint NOT NULL,
  "cost" double precision,
  CONSTRAINT "reviewer_trial_reviews_trial_id_pull_request_model_pk" PRIMARY KEY("trial_id","pull_request","model"),
  CONSTRAINT "reviewer_trial_reviews_counts" CHECK ("reviewer_trial_reviews"."bugs" > 0 AND "reviewer_trial_reviews"."caught" BETWEEN 0 AND "reviewer_trial_reviews"."bugs" AND "reviewer_trial_reviews"."tokens" >= 0)
);
CREATE TABLE "reviewer_trials" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reviewer_trials_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "models" text[] NOT NULL,
  "token_limit" integer NOT NULL,
  "known_bugs" integer NOT NULL,
  "pull_requests" integer NOT NULL,
  "status" text NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "tokens_used" bigint DEFAULT 0 NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  CONSTRAINT "reviewer_trials_status" CHECK ("reviewer_trials"."status" IN ('running', 'finished', 'out_of_tokens', 'stopped', 'interrupted', 'failed') AND ("reviewer_trials"."status" = 'running') = ("reviewer_trials"."ended_at" IS NULL)),
  CONSTRAINT "reviewer_trials_counts" CHECK (cardinality("reviewer_trials"."models") BETWEEN 2 AND 4 AND "reviewer_trials"."token_limit" > 0 AND "reviewer_trials"."tokens_used" >= 0 AND "reviewer_trials"."known_bugs" > 0 AND "reviewer_trials"."pull_requests" > 0)
);
ALTER TABLE "known_bugs" ADD CONSTRAINT "known_bugs_reviewed_pull_request" FOREIGN KEY ("floor_id","pull_request") REFERENCES "public"."reviewed_pull_requests"("floor_id","pull_request") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "reviewed_pull_requests" ADD CONSTRAINT "reviewed_pull_requests_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "reviewer_trial_reviews" ADD CONSTRAINT "reviewer_trial_reviews_trial_id_reviewer_trials_id_fk" FOREIGN KEY ("trial_id") REFERENCES "public"."reviewer_trials"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "reviewer_trials" ADD CONSTRAINT "reviewer_trials_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "known_bugs_pull_request" ON "known_bugs" USING btree ("floor_id","pull_request");
CREATE INDEX "reviewer_trials_floor" ON "reviewer_trials" USING btree ("floor_id","id");
CREATE UNIQUE INDEX "reviewer_trials_one_running" ON "reviewer_trials" USING btree ("floor_id") WHERE "reviewer_trials"."status" = 'running';
