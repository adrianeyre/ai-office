-- from: a0305104a57e10761e01316f1669532bb8782b60ddccd1071f49adea12c5b1e9
-- to: 291e5f5be9ddac48815a47b5f59d2b83683a8353708530837226c95752eb770b
-- Migration Campaigns (PRD "Migration Campaigns", #246): each Campaign, its
-- groups and its Places. No existing row changes.

CREATE TABLE "campaign_groups" (
  "campaign_id" bigint NOT NULL,
  "number" integer NOT NULL,
  "marker" text NOT NULL,
  "sample" boolean NOT NULL,
  "status" text NOT NULL,
  "files" text[] NOT NULL,
  "issue" integer,
  "url" text,
  "pull_request" integer,
  "pull_request_url" text,
  "merge_sha" text,
  "merged_at" timestamp with time zone,
  "reason" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  CONSTRAINT "campaign_groups_campaign_id_number_pk" PRIMARY KEY("campaign_id","number"),
  CONSTRAINT "campaign_groups_status" CHECK ("campaign_groups"."status" IN ('filing', 'working', 'merged', 'done', 'failed'))
);
CREATE TABLE "campaign_places" (
  "campaign_id" bigint NOT NULL,
  "path" text NOT NULL,
  "state" text NOT NULL,
  "group_number" integer,
  "position" integer NOT NULL,
  CONSTRAINT "campaign_places_campaign_id_path_pk" PRIMARY KEY("campaign_id","path"),
  CONSTRAINT "campaign_places_state" CHECK ("campaign_places"."state" IN ('left', 'under_way', 'done', 'left_out', 'still_matches'))
);
CREATE TABLE "campaigns" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "campaigns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "name" text NOT NULL,
  "instructions" text NOT NULL,
  "pattern" text NOT NULL,
  "globs" text[] NOT NULL,
  "group_size" integer NOT NULL,
  "status" text NOT NULL,
  "waiting" text DEFAULT '' NOT NULL,
  "failures" integer DEFAULT 0 NOT NULL,
  "sample_pull_request" integer,
  "created_at" timestamp with time zone NOT NULL,
  CONSTRAINT "campaigns_status" CHECK ("campaigns"."status" IN ('confirming', 'running', 'paused', 'stopped', 'finished', 'ended')),
  CONSTRAINT "campaigns_counts" CHECK ("campaigns"."group_size" BETWEEN 1 AND 25 AND "campaigns"."failures" >= 0)
);
ALTER TABLE "campaign_groups" ADD CONSTRAINT "campaign_groups_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "campaign_places" ADD CONSTRAINT "campaign_places_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "campaign_groups_issue" ON "campaign_groups" USING btree ("issue");
CREATE UNIQUE INDEX "campaign_groups_one_under_way" ON "campaign_groups" USING btree ("campaign_id") WHERE "campaign_groups"."status" IN ('filing', 'working', 'merged');
CREATE INDEX "campaigns_floor" ON "campaigns" USING btree ("floor_id","id");
CREATE UNIQUE INDEX "campaigns_one_under_way" ON "campaigns" USING btree ("floor_id") WHERE "campaigns"."status" IN ('running', 'paused', 'stopped');
