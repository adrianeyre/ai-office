-- from: 86fbf493aafeff60eaa9ed1c5d24b3b4b86da3a488629b4799cde2412da1958d
-- to: 0a59aea171c48c3a1ca20e9eca36afa6fcf6b8fc2b9341895e8994510ea28b4c
-- Office Search (PRD "Office search", #146): the index, empty until AI
-- Office fills it in the background after this version starts.

CREATE TABLE "search_entries" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "search_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "ref" text NOT NULL,
  "kind" text NOT NULL,
  "floor_id" text,
  "manager_message_id" bigint,
  "direct_message_id" bigint,
  "notice_id" text,
  "batch_id" bigint,
  "plan_version" integer,
  "issue" integer,
  "url" text,
  "agent_id" text,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "words" "tsvector" NOT NULL,
  "at" timestamp with time zone NOT NULL,
  CONSTRAINT "search_entries_source" CHECK (("search_entries"."kind" = 'chat') = (num_nonnulls("search_entries"."manager_message_id", "search_entries"."direct_message_id") = 1) AND ("search_entries"."kind" = 'notice') = ("search_entries"."notice_id" IS NOT NULL) AND ("search_entries"."kind" = 'plan') = ("search_entries"."batch_id" IS NOT NULL AND "search_entries"."plan_version" IS NOT NULL) AND ("search_entries"."kind" = 'issue') = ("search_entries"."issue" IS NOT NULL AND "search_entries"."url" IS NOT NULL) AND "search_entries"."kind" IN ('issue', 'chat', 'plan', 'notice', 'guideline'))
);
CREATE TABLE "search_issue_reads" (
  "floor_id" text PRIMARY KEY NOT NULL,
  "read_at" timestamp with time zone NOT NULL,
  "all_read_at" timestamp with time zone NOT NULL
);
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_manager_message_id_manager_chat_messages_id_fk" FOREIGN KEY ("manager_message_id") REFERENCES "public"."manager_chat_messages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_direct_message_id_direct_chat_messages_id_fk" FOREIGN KEY ("direct_message_id") REFERENCES "public"."direct_chat_messages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."notices"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "search_issue_reads" ADD CONSTRAINT "search_issue_reads_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "search_entries_ref_unique" ON "search_entries" USING btree ("ref");
CREATE INDEX "search_entries_words_idx" ON "search_entries" USING gin ("words");
CREATE INDEX "search_entries_floor_idx" ON "search_entries" USING btree ("floor_id","kind");
CREATE INDEX "search_entries_issue_idx" ON "search_entries" USING btree ("issue");
CREATE INDEX "search_entries_manager_message_idx" ON "search_entries" USING btree ("manager_message_id");
CREATE INDEX "search_entries_direct_message_idx" ON "search_entries" USING btree ("direct_message_id");
CREATE INDEX "search_entries_notice_idx" ON "search_entries" USING btree ("notice_id");
CREATE INDEX "search_entries_batch_idx" ON "search_entries" USING btree ("batch_id");
