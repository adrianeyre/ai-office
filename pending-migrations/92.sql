-- Issue #92, the Steering work in flight PRD (FR-188): the Owner can send a
-- Plan awaiting approval back with a note, and the Manager replans against
-- it as the next version, which keeps the note it answers. Every existing
-- version answers none.

ALTER TABLE "plans" ADD COLUMN "changes_requested" text;
ALTER TABLE "plans" ADD CONSTRAINT "plans_changes_requested" CHECK ("plans"."changes_requested" IS NULL OR "plans"."edited_from" IS NOT NULL);
