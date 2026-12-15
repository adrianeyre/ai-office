-- Issue #87, the Steering work in flight PRD (FR-175 to FR-177): the
-- Owner's work queues ahead of scheduled work.
--
-- - A Batch keeps whether a Recurring Goal's run proposed it, which makes
--   its work scheduled work even once the Owner approves its Plan. Every
--   Batch a run recorded as its own is one.
-- - Each piece of queued work keeps whether it is scheduled work, read as
--   it is queued. Work queued or running now on an issue of a started
--   Batch a run proposed is, unless an open Batch of the Owner's also
--   holds the issue; the rest is the Owner's.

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
