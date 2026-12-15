-- Issue #92, the Steering work in flight PRD (FR-188, §5 scenario 6): a
-- replan against the Owner's request for changes may split an issue, or
-- add one, filing new issues. Each version keeps the issues filed for it
-- that it still plans, with the issue each was split from. Every existing
-- version filed none.

ALTER TABLE "plans" ADD COLUMN "filed" jsonb DEFAULT '[]'::jsonb NOT NULL;
