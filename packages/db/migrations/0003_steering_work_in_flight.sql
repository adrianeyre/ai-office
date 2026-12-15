-- from: 7e6601e516f6fee6b0110c4f9ce92f1c73bd952173b6c305dd26dc322862aa65
-- to: 1d2d517b8b8070d278466890012851f5dcda36ba55af0d84b67ab3bc712599ff
-- Issues #86 to #95, the Steering work in flight PRD:
--
-- - A Batch keeps the Goal it was made for (FR-173), which every Agent on
--   its issues is told: backfilled from a Recurring Goal's run, the chat
--   message that asked for it, or the command that would hand it over (a
--   Spec's Batch cannot be told apart here, so reads as its command).
-- - A Batch a Recurring Goal's run proposed, and the work queued for it,
--   is scheduled work, queued behind the Owner's (FR-175 to FR-177): every
--   Batch a run recorded, and work queued or running on one now unless an
--   open Batch of the Owner's also holds the issue.
-- - Each Owner Comment acted on, once, and when intake's poll last read a
--   Floor's comments (FR-181, FR-182; ADR 0022). None has been yet.
-- - The Owner's answers to triage's questions, with each issue's triage
--   (FR-183). None has any yet.
-- - Each time the Owner sent work back to its coder, and the Scorecard's
--   count of those rounds (FR-184 to FR-186, FR-189). Work recorded before
--   counts none.
-- - A Plan version keeps the Owner's request for changes it answers, and
--   the issues filed for it (FR-188). Every existing version has neither.
-- - Floor Secrets, sealed with ENCRYPTION_KEY (FR-190, FR-191; ADR 0023).
--   No Floor has any, so its sandboxes are given what they were before.

-- #86
ALTER TABLE "batches" ADD COLUMN "goal" jsonb;
-- A Recurring Goal's run: its words and name.
UPDATE "batches" AS b
SET "goal" = jsonb_build_object(
  'kind', 'recurring_goal',
  'text', left(g."words", 2000),
  'name', g."name"
)
FROM "recurring_goal_runs" AS r
JOIN "recurring_goals" AS g ON g."id" = r."goal_id"
WHERE r."batch_id" = b."id" AND b."goal" IS NULL;
-- A chat request, or a `/goal`: the Owner's message.
UPDATE "batches" AS b
SET "goal" = CASE
  WHEN m."text" ~* '^\s*/goal\s'
    THEN jsonb_build_object(
      'kind', 'goal',
      'text', left(regexp_replace(m."text", '^\s*/goal\s+', '', 'i'), 2000)
    )
  ELSE jsonb_build_object('kind', 'chat', 'text', left(m."text", 2000))
END
FROM "manager_chat_messages" AS m
WHERE m."id" = b."chat_message_id" AND b."goal" IS NULL;
-- A "complete issues …" command (or a Spec's Batch, which cannot be told
-- apart here): the command that would hand it over.
UPDATE "batches"
SET "goal" = jsonb_build_object(
  'kind', 'command',
  'text', 'complete issues ' || array_to_string("issues", ', ')
    || CASE WHEN "one_pull_request" THEN ' in one PR' ELSE '' END
)
WHERE "goal" IS NULL AND "chat_message_id" IS NULL;

-- #87
ALTER TABLE "batches" ADD COLUMN "scheduled" boolean DEFAULT false NOT NULL;
ALTER TABLE "work_queue" ADD COLUMN "scheduled" boolean DEFAULT false NOT NULL;

UPDATE "batches" SET "scheduled" = true
WHERE "id" IN (
  SELECT "batch_id" FROM "recurring_goal_runs" WHERE "batch_id" IS NOT NULL
);

UPDATE "work_queue" SET "scheduled" = true
WHERE "status" IN ('queued', 'running')
  AND EXISTS (
    SELECT 1 FROM "batches"
    WHERE "batches"."scheduled"
      AND "batches"."status" = 'in_progress'
      AND "batches"."floor_id" = "work_queue"."floor_id"
      AND "work_queue"."issue" = ANY("batches"."issues")
  )
  AND NOT EXISTS (
    SELECT 1 FROM "batches"
    WHERE NOT "batches"."scheduled"
      AND "batches"."status" IN ('awaiting_approval', 'in_progress')
      AND "batches"."floor_id" = "work_queue"."floor_id"
      AND "work_queue"."issue" = ANY("batches"."issues")
  );

-- #89
CREATE TABLE "owner_comment_polls" (
	"floor_id" text PRIMARY KEY NOT NULL,
	"polled_at" timestamp with time zone NOT NULL
);
CREATE TABLE "owner_comments" (
	"floor_id" text NOT NULL,
	"kind" text NOT NULL,
	"comment_id" bigint NOT NULL,
	"issue" integer NOT NULL,
	"handled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_comments_floor_id_kind_comment_id_pk" PRIMARY KEY("floor_id","kind","comment_id"),
	CONSTRAINT "owner_comments_kind" CHECK ("owner_comments"."kind" IN ('comment', 'review', 'review-comment')),
	CONSTRAINT "owner_comments_issue" CHECK ("owner_comments"."issue" > 0)
);
ALTER TABLE "owner_comment_polls" ADD CONSTRAINT "owner_comment_polls_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "owner_comments" ADD CONSTRAINT "owner_comments_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;

-- #90
ALTER TABLE "issue_triage" ADD COLUMN "answers" jsonb DEFAULT '[]'::jsonb NOT NULL;

-- #91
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

-- #92
ALTER TABLE "plans" ADD COLUMN "changes_requested" text;
ALTER TABLE "plans" ADD CONSTRAINT "plans_changes_requested" CHECK ("plans"."changes_requested" IS NULL OR "plans"."edited_from" IS NOT NULL);

-- #92
ALTER TABLE "plans" ADD COLUMN "filed" jsonb DEFAULT '[]'::jsonb NOT NULL;

-- #94
CREATE TABLE "floor_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	"stages" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "floor_secrets_name" CHECK ("floor_secrets"."name" ~ '^[A-Z_][A-Z0-9_]*$' AND length("floor_secrets"."name") <= 128),
	CONSTRAINT "floor_secrets_value_sealed" CHECK ("floor_secrets"."value" LIKE 'aio1:%'),
	CONSTRAINT "floor_secrets_stages" CHECK (cardinality("floor_secrets"."stages") > 0 AND "floor_secrets"."stages" <@ ARRAY['work', 'qa']::text[])
);
ALTER TABLE "floor_secrets" ADD CONSTRAINT "floor_secrets_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "floor_secrets_floor_name_unique" ON "floor_secrets" USING btree ("floor_id","name");
