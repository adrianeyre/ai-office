-- from: 56313c661e62bc48dff0fcbf03f47ff2c73a9c9fdb8966fbeac587a72ccbceeb
-- to: 1bebe48725285c960ffd741850616999beed1a3e01c81ea2a13e2f7052f72c68
-- The release proposals of each Floor (Releases PRD, FR-381, FR-391). None
-- exist yet, so no row changes.

CREATE TABLE "release_proposals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "release_proposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"repository" text NOT NULL,
	"state" text NOT NULL,
	"version" text NOT NULL,
	"last_version" text,
	"commit_sha" text NOT NULL,
	"branch" text NOT NULL,
	"notes" text NOT NULL,
	"pull_requests" integer NOT NULL,
	"workflows" text[] DEFAULT '{}' NOT NULL,
	"anyway" boolean DEFAULT false NOT NULL,
	"message_id" bigint,
	"url" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "release_proposals_state" CHECK ("release_proposals"."state" IN ('open', 'publishing', 'published', 'replaced', 'discarded') AND ("release_proposals"."state" = 'published') = ("release_proposals"."url" IS NOT NULL)),
	CONSTRAINT "release_proposals_commit" CHECK ("release_proposals"."commit_sha" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "release_proposals_pull_requests" CHECK ("release_proposals"."pull_requests" > 0)
);

ALTER TABLE "release_proposals" ADD CONSTRAINT "release_proposals_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "release_proposals_open_unique" ON "release_proposals" USING btree ("floor_id") WHERE "release_proposals"."state" IN ('open', 'publishing');
