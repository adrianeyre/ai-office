-- from: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- to: a79ab2918d294d6d7ef2fa834b766b8d52b12f6cc9391305da3405cd1fad1e7d
-- The Manager Screen (its PRD): what was started there, once each; the Next
-- Step chosen on a message; what a message is about; the start that made a
-- Batch of ticked issues (ADR 0034); and what triage asks the Owner. New
-- Products and their steps (their PRD, FR-523). Rows from before have none.

ALTER TABLE "batches" ADD COLUMN "start" jsonb;
ALTER TABLE "manager_chat_messages" ADD COLUMN "about" jsonb;
ALTER TABLE "issue_triage" ADD COLUMN "questions" jsonb;

CREATE TABLE "manager_next_steps" (
	"message_id" bigint PRIMARY KEY NOT NULL,
	"step" text NOT NULL,
	"label" text NOT NULL,
	"command" text,
	"chosen_at" timestamp with time zone NOT NULL
);

CREATE TABLE "manager_starts" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"choice" text NOT NULL,
	"command" text,
	"message_id" bigint,
	"created_at" timestamp with time zone NOT NULL
);

CREATE TABLE "new_products" (
	"id" text PRIMARY KEY NOT NULL,
	"started_on" text NOT NULL,
	"name" text NOT NULL,
	"idea" text NOT NULL,
	"kind" text NOT NULL,
	"repository" text NOT NULL,
	"step" text NOT NULL,
	"floor_id" text,
	"session_id" bigint,
	"pull_request" integer,
	"created_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	CONSTRAINT "new_products_step" CHECK ("new_products"."step" IN ('repository', 'spec', 'scaffold', 'merge', 'ready')),
	CONSTRAINT "new_products_kind" CHECK ("new_products"."kind" IN ('web-app', 'api-service', 'library', 'static-site'))
);

ALTER TABLE "manager_next_steps" ADD CONSTRAINT "manager_next_steps_message_id_manager_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."manager_chat_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "manager_starts" ADD CONSTRAINT "manager_starts_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "manager_starts" ADD CONSTRAINT "manager_starts_message_id_manager_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."manager_chat_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "new_products" ADD CONSTRAINT "new_products_started_on_floors_id_fk" FOREIGN KEY ("started_on") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "new_products" ADD CONSTRAINT "new_products_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "new_products" ADD CONSTRAINT "new_products_session_id_grilling_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."grilling_sessions"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "manager_starts_message_idx" ON "manager_starts" USING btree ("message_id");
CREATE UNIQUE INDEX "new_products_repository_unique" ON "new_products" USING btree (lower("repository")) WHERE "new_products"."removed_at" IS NULL;
