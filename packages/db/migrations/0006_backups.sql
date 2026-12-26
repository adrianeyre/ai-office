-- from: a70277b734d5f5d39a1254551e832ce8a540810d13b2b24f59dbaf3db891671d
-- to: 80907937bc429035c98dc314718172748d58715f53e83ec3e9dc03caf893bbb9
-- Issues #134 to #137, the Backups PRD: how the Owner has Backups made
-- (FR-269 to FR-272), and each Backup with what its test restore is
-- compared with (FR-273, FR-276). Backups are off, with none made, until
-- the Owner sets them up.

CREATE TABLE "backup_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"time" text DEFAULT '02:00' NOT NULL,
	"keep" integer DEFAULT 14 NOT NULL,
	"destination" text DEFAULT 'folder' NOT NULL,
	"folder" text,
	"s3" jsonb,
	"s3_credentials" text,
	"passphrase" text,
	"saved_elsewhere_at" timestamp with time zone,
	"scheduled_since" timestamp with time zone,
	"reminder_dismissed_at" timestamp with time zone,
	CONSTRAINT "backup_settings_single_row" CHECK ("backup_settings"."id" = 1),
	CONSTRAINT "backup_settings_destination" CHECK ("backup_settings"."destination" IN ('folder', 's3')),
	CONSTRAINT "backup_settings_keep" CHECK ("backup_settings"."keep" > 0),
	CONSTRAINT "backup_settings_sealed" CHECK ("backup_settings"."s3_credentials" LIKE 'aio1:%' AND "backup_settings"."passphrase" LIKE 'aio1:%'),
	CONSTRAINT "backup_settings_enabled" CHECK (NOT "backup_settings"."enabled" OR ("backup_settings"."passphrase" IS NOT NULL AND "backup_settings"."saved_elsewhere_at" IS NOT NULL AND "backup_settings"."scheduled_since" IS NOT NULL))
);

CREATE TABLE "backups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"destination" text NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"size_bytes" bigint,
	"schema_version" text,
	"app_version" text NOT NULL,
	"row_counts" jsonb,
	"error" text,
	"test_database" text,
	CONSTRAINT "backups_name_unique" UNIQUE("name"),
	CONSTRAINT "backups_trigger" CHECK ("backups"."trigger" IN ('schedule', 'owner')),
	CONSTRAINT "backups_status" CHECK ("backups"."status" IN ('making', 'testing', 'passed', 'failed', 'interrupted'))
);

CREATE INDEX "backups_started_at_index" ON "backups" USING btree ("started_at");
