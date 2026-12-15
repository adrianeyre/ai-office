-- Issue #86 (Steering work in flight PRD, FR-173, FR-174): each Batch keeps
-- the Goal it was made for, which every Agent working one of its issues is
-- told. Null for a Batch made before it was kept, unless backfilled below.
ALTER TABLE "batches" ADD COLUMN "goal" jsonb;
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
-- A "complete issues …" command (or a Spec's Batch, which cannot be told
-- apart here): the command that would hand it over.
UPDATE "batches"
SET "goal" = jsonb_build_object(
  'kind', 'command',
  'text', 'complete issues ' || array_to_string("issues", ', ')
    || CASE WHEN "one_pull_request" THEN ' in one PR' ELSE '' END
)
WHERE "goal" IS NULL AND "chat_message_id" IS NULL;
