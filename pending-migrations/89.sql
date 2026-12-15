-- Issue #89, Owner Comments (Steering work in flight PRD, FR-181, FR-182;
-- ADR 0022):
--
-- - Each Owner Comment AI Office acted on, by Floor, kind and GitHub's id,
--   so a comment seen by a webhook delivery and by intake's poll is acted
--   on once. None has been yet.
-- - When intake's poll last read each Floor's comments, so it asks GitHub
--   only for those written since. A Floor with none starts from its next
--   poll.
--
-- Not a migration file yet: the `from`/`to` schema hashes are added when
-- it is placed in packages/db/migrations with the other pending changes.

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
