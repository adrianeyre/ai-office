-- Issue #91, Owner Comments send in-flight work back to the coder
-- (Steering work in flight PRD, FR-184 to FR-186; ADR 0022):
--
-- - Each time the Owner sent an issue in flight back to its coder, with
--   what they asked, where the issue was, and the Review Loop round that
--   was the Owner's. None has been yet.
-- - The Scorecard counts, for each work Agent, the rounds the Owner sent
--   back to it. Work recorded before counts none.
--
-- Not a migration file yet: the `from`/`to` schema hashes are added when
-- it is placed in packages/db/migrations with the other pending changes.

CREATE TABLE "owner_send_backs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "owner_send_backs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"source" text NOT NULL,
	"text" text NOT NULL,
	"path" text,
	"line" integer,
	"url" text,
	"status" text NOT NULL,
	"from_stage" text,
	"created_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"taken_by" text,
	"taken_at" timestamp with time zone,
	"round" integer,
	CONSTRAINT "owner_send_backs_source" CHECK ("owner_send_backs"."source" IN ('comment', 'ai-office')),
	CONSTRAINT "owner_send_backs_status" CHECK ("owner_send_backs"."status" IN ('pending', 'applied', 'taken', 'dropped')),
	CONSTRAINT "owner_send_backs_counts" CHECK ("owner_send_backs"."issue" > 0 AND ("owner_send_backs"."line" IS NULL OR "owner_send_backs"."line" > 0) AND ("owner_send_backs"."round" IS NULL OR "owner_send_backs"."round" > 0))
);
ALTER TABLE "owner_send_backs" ADD CONSTRAINT "owner_send_backs_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "owner_send_backs_issue_idx" ON "owner_send_backs" USING btree ("floor_id","issue");

ALTER TABLE "scorecard_records" ADD COLUMN "owner_rounds" integer DEFAULT 0 NOT NULL;
ALTER TABLE "scorecard_records" DROP CONSTRAINT "scorecard_records_counts";
ALTER TABLE "scorecard_records" ADD CONSTRAINT "scorecard_records_counts" CHECK ("scorecard_records"."issue" > 0 AND ("scorecard_records"."rounds_to_approval" IS NULL OR "scorecard_records"."rounds_to_approval" > 0) AND "scorecard_records"."qa_rounds_failed" >= 0 AND "scorecard_records"."stalls" >= 0 AND "scorecard_records"."failures" >= 0 AND "scorecard_records"."rounds_reviewed" >= 0 AND "scorecard_records"."blocking_comments" >= 0 AND "scorecard_records"."unproven_comments" >= 0 AND "scorecard_records"."proofs_held" >= 0 AND "scorecard_records"."plan_findings_accepted" >= 0 AND "scorecard_records"."plan_findings_accepted" <= "scorecard_records"."plan_findings_raised" AND "scorecard_records"."premise_rounds_resolved" >= 0 AND "scorecard_records"."premise_rounds_resolved" <= "scorecard_records"."premise_rounds" AND "scorecard_records"."owner_rounds" >= 0 AND "scorecard_records"."input_tokens" >= 0 AND "scorecard_records"."output_tokens" >= 0 AND "scorecard_records"."estimated_cost_usd" >= 0);
