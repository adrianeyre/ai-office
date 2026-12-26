-- from: a2af993c430ea94944186a8e708b3002e448513c9d9437f57181beddbbd50a86
-- to: a70277b734d5f5d39a1254551e832ce8a540810d13b2b24f59dbaf3db891671d
-- Visual Evidence (Seeing the change PRD): the screenshots QA takes, and how
-- long they are kept. Previews: each Floor's Start command and Port, the
-- office's preview domain and limit, each pull request's latest Preview, and
-- a third choice for Floor Secrets. Every existing secret keeps the Stages it
-- is ticked for, so none reaches a Preview until the Owner says so.

ALTER TABLE "floor_secrets" DROP CONSTRAINT "floor_secrets_stages";
ALTER TABLE "floor_secrets" ADD CONSTRAINT "floor_secrets_stages" CHECK (cardinality("floor_secrets"."stages") > 0 AND "floor_secrets"."stages" <@ ARRAY['work', 'qa', 'preview']::text[]);

ALTER TABLE "floors" ADD COLUMN "preview_command" text DEFAULT '' NOT NULL;
ALTER TABLE "floors" ADD COLUMN "preview_port" integer;
ALTER TABLE "floors" ADD CONSTRAINT "floors_preview_port" CHECK ("floors"."preview_port" IS NULL OR "floors"."preview_port" BETWEEN 1024 AND 65535);

ALTER TABLE "office_settings" ADD COLUMN "preview_domain" text;
ALTER TABLE "office_settings" ADD COLUMN "preview_limit" integer;
ALTER TABLE "office_settings" ADD COLUMN "retention_visual_evidence_days" integer;
ALTER TABLE "office_settings" ADD CONSTRAINT "office_settings_preview_limit" CHECK ("office_settings"."preview_limit" IS NULL OR "office_settings"."preview_limit" BETWEEN 1 AND 10);
ALTER TABLE "office_settings" DROP CONSTRAINT "office_settings_retention";
ALTER TABLE "office_settings" ADD CONSTRAINT "office_settings_retention" CHECK (("office_settings"."retention_request_bodies_days" IS NULL OR "office_settings"."retention_request_bodies_days" BETWEEN 0 AND 3650) AND ("office_settings"."retention_request_metadata_days" IS NULL OR "office_settings"."retention_request_metadata_days" BETWEEN 32 AND 3650) AND ("office_settings"."retention_activity_days" IS NULL OR "office_settings"."retention_activity_days" BETWEEN 30 AND 3650) AND ("office_settings"."retention_connection_deliveries_days" IS NULL OR "office_settings"."retention_connection_deliveries_days" BETWEEN 1 AND 3650) AND ("office_settings"."retention_scorecard_days" IS NULL OR "office_settings"."retention_scorecard_days" BETWEEN 90 AND 3650) AND ("office_settings"."retention_visual_evidence_days" IS NULL OR "office_settings"."retention_visual_evidence_days" BETWEEN 1 AND 3650));

CREATE TABLE "previews" (
	"id" text NOT NULL,
	"floor_id" text NOT NULL,
	"pull_request" integer NOT NULL,
	"state" text NOT NULL,
	"head_sha" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"output" text DEFAULT '' NOT NULL,
	"opened_sha" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "previews_floor_id_pull_request_pk" PRIMARY KEY("floor_id","pull_request"),
	CONSTRAINT "previews_id_unique" UNIQUE("id"),
	CONSTRAINT "previews_state" CHECK ("previews"."state" IN ('starting', 'running', 'failed', 'stopped')),
	CONSTRAINT "previews_pull_request" CHECK ("previews"."pull_request" > 0)
);

CREATE TABLE "visual_evidence" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "visual_evidence_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"pull_request" integer NOT NULL,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"head_sha" text NOT NULL,
	"problems" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "visual_evidence_outcome" CHECK ("visual_evidence"."outcome" IN ('captured', 'no_screens', 'failed')),
	CONSTRAINT "visual_evidence_numbers" CHECK ("visual_evidence"."issue" > 0 AND "visual_evidence"."pull_request" > 0)
);

CREATE TABLE "visual_evidence_images" (
	"id" text PRIMARY KEY NOT NULL,
	"evidence_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"screen" text NOT NULL,
	"side" text NOT NULL,
	"width" integer NOT NULL,
	"sha" text NOT NULL,
	"head_sha" text NOT NULL,
	"taken_by" text NOT NULL,
	"media_type" text NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "visual_evidence_images_side" CHECK ("visual_evidence_images"."side" IN ('before', 'after')),
	CONSTRAINT "visual_evidence_images_width" CHECK ("visual_evidence_images"."width" IN (1280, 390)),
	CONSTRAINT "visual_evidence_images_taken_by" CHECK ("visual_evidence_images"."taken_by" IN ('qa', 'designer')),
	CONSTRAINT "visual_evidence_images_media_type" CHECK ("visual_evidence_images"."media_type" IN ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "visual_evidence_images_size" CHECK (octet_length("visual_evidence_images"."content") BETWEEN 1 AND 4194304)
);

ALTER TABLE "previews" ADD CONSTRAINT "previews_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "visual_evidence" ADD CONSTRAINT "visual_evidence_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "visual_evidence_images" ADD CONSTRAINT "visual_evidence_images_evidence_id_visual_evidence_id_fk" FOREIGN KEY ("evidence_id") REFERENCES "public"."visual_evidence"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "visual_evidence_one_per_issue" ON "visual_evidence" USING btree ("floor_id","issue");
CREATE INDEX "visual_evidence_pull_request_idx" ON "visual_evidence" USING btree ("floor_id","pull_request");
CREATE INDEX "visual_evidence_created_at_idx" ON "visual_evidence" USING btree ("created_at");
CREATE UNIQUE INDEX "visual_evidence_images_one_each" ON "visual_evidence_images" USING btree ("evidence_id","screen","side","width");
