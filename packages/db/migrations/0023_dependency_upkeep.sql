-- from: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- to: a0305104a57e10761e01316f1669532bb8782b60ddccd1071f49adea12c5b1e9
-- Dependency Upkeep (PRD "Dependency Upkeep", #245): each Floor's setting, off
-- without a row, and its weekly runs. No existing row changes.

CREATE TABLE "dependency_upkeep_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "floor_id" text NOT NULL,
  "week" text NOT NULL,
  "status" text NOT NULL,
  "chosen" boolean DEFAULT false NOT NULL,
  "issue" integer,
  "url" text,
  "pull_request" integer,
  "upgrades" jsonb NOT NULL,
  "left_out" jsonb NOT NULL,
  "majors" jsonb NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  CONSTRAINT "dependency_upkeep_runs_status" CHECK ("dependency_upkeep_runs"."status" IN ('choosing', 'working', 'merged', 'closed', 'nothing', 'failed') AND ("dependency_upkeep_runs"."status" NOT IN ('working', 'merged', 'closed') OR "dependency_upkeep_runs"."issue" IS NOT NULL))
);
CREATE TABLE "dependency_upkeep_settings" (
  "floor_id" text PRIMARY KEY NOT NULL,
  "enabled" boolean NOT NULL,
  "day" integer NOT NULL,
  "time" text NOT NULL,
  "next_run_at" timestamp with time zone,
  CONSTRAINT "dependency_upkeep_settings_when" CHECK ("dependency_upkeep_settings"."day" BETWEEN 0 AND 6 AND "dependency_upkeep_settings"."enabled" = ("dependency_upkeep_settings"."next_run_at" IS NOT NULL))
);
ALTER TABLE "dependency_upkeep_runs" ADD CONSTRAINT "dependency_upkeep_runs_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "dependency_upkeep_settings" ADD CONSTRAINT "dependency_upkeep_settings_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "dependency_upkeep_runs_floor" ON "dependency_upkeep_runs" USING btree ("floor_id","started_at");
CREATE UNIQUE INDEX "dependency_upkeep_runs_one_a_week" ON "dependency_upkeep_runs" USING btree ("floor_id","week") WHERE "dependency_upkeep_runs"."status" NOT IN ('nothing', 'failed');
CREATE UNIQUE INDEX "dependency_upkeep_runs_one_open" ON "dependency_upkeep_runs" USING btree ("floor_id") WHERE "dependency_upkeep_runs"."status" IN ('choosing', 'working');
