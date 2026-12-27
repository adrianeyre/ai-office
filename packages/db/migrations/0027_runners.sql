-- from: 2d17b9accbde848d25303f725048f6cc7be35360ef3e66c349535024ec3124d8
-- to: 5ff69b9d3ceb2304166a7d9548fe92e0afc192f7ad14a29130c8bee0b511a5c3
-- Runners (PRD "Remote sandbox runners", #250; ADR 0039): the machines the
-- Owner enrolled, the codes waiting to be used, and the leases they hold.

CREATE TABLE "runner_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"capacity" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "runner_leases" (
	"number" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "runner_leases_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"runner_id" text NOT NULL,
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"agent_id" text NOT NULL,
	"stage" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"outcome" text,
	CONSTRAINT "runner_leases_outcome" CHECK (("runner_leases"."ended_at" IS NULL) = ("runner_leases"."outcome" IS NULL) AND ("runner_leases"."outcome" IS NULL OR "runner_leases"."outcome" IN ('finished', 'lost', 'removed', 'stopped')))
);
CREATE TABLE "runners" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"capacity" integer NOT NULL,
	"enrolled_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	"online" boolean DEFAULT false NOT NULL,
	CONSTRAINT "runners_name" UNIQUE("name"),
	CONSTRAINT "runners_key_hash" UNIQUE("key_hash")
);
ALTER TABLE "runner_leases" ADD CONSTRAINT "runner_leases_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "runner_leases_running" ON "runner_leases" USING btree ("runner_id") WHERE "runner_leases"."ended_at" IS NULL;
