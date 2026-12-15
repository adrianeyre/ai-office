-- Issue #90, answering triage's questions with an Owner Comment (Steering
-- work in flight PRD, FR-183):
--
-- - The Owner's answers to triage's questions, kept with each issue's
--   triage, oldest first, so triage reads them with the issue each time it
--   runs. No issue has any yet.
--
-- Not a migration file yet: the `from`/`to` schema hashes are added when
-- it is placed in packages/db/migrations with the other pending changes.

ALTER TABLE "issue_triage" ADD COLUMN "answers" jsonb DEFAULT '[]'::jsonb NOT NULL;
