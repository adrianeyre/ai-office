-- from: f3dbc617ebf4e4024bbf83c5956235816ba3e9452433cf117ff76335ec2fd421
-- to: 3d1a79735c338394e46a048dbc4c2b7cabef449f01a94aa68b9b875849289c46
-- Security Alerts (PRD "Security alerts", #144): each Floor files issues for
-- critical and high alerts until the Owner chooses otherwise (FR-339). None
-- has been filed yet, so the first reading files them.

ALTER TABLE "floors"
  ADD COLUMN "alert_severities" text[] DEFAULT '{critical,high}' NOT NULL;
ALTER TABLE "floors" ADD CONSTRAINT "floors_alert_severities" CHECK ("floors"."alert_severities" <@ ARRAY['critical', 'high', 'medium', 'low']);

CREATE TABLE "security_alert_issues" (
  "id" text PRIMARY KEY NOT NULL,
  "floor_id" text NOT NULL,
  "key" text NOT NULL,
  "severity" text NOT NULL,
  "subject" text NOT NULL,
  "issue" integer,
  "url" text,
  "created_at" timestamp with time zone NOT NULL,
  "settled_at" timestamp with time zone,
  CONSTRAINT "security_alert_issues_severity" CHECK ("security_alert_issues"."severity" IN ('critical', 'high', 'medium', 'low')),
  CONSTRAINT "security_alert_issues_filed" CHECK (("security_alert_issues"."issue" IS NULL) = ("security_alert_issues"."url" IS NULL))
);
CREATE TABLE "security_alert_reads" (
  "floor_id" text NOT NULL,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "read_at" timestamp with time zone NOT NULL,
  CONSTRAINT "security_alert_reads_floor_id_kind_pk" PRIMARY KEY("floor_id","kind"),
  CONSTRAINT "security_alert_reads_status" CHECK ("security_alert_reads"."status" IN ('working', 'not_permitted', 'turned_off', 'failed'))
);
CREATE TABLE "security_alerts" (
  "floor_id" text NOT NULL,
  "kind" text NOT NULL,
  "number" integer NOT NULL,
  "issue_id" text NOT NULL,
  "open" boolean NOT NULL,
  CONSTRAINT "security_alerts_floor_id_kind_number_pk" PRIMARY KEY("floor_id","kind","number"),
  CONSTRAINT "security_alerts_kind" CHECK ("security_alerts"."kind" IN ('dependency', 'code_scanning'))
);
ALTER TABLE "security_alert_issues" ADD CONSTRAINT "security_alert_issues_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security_alert_reads" ADD CONSTRAINT "security_alert_reads_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security_alerts" ADD CONSTRAINT "security_alerts_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security_alerts" ADD CONSTRAINT "security_alerts_issue_id_security_alert_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."security_alert_issues"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "security_alert_issues_floor_idx" ON "security_alert_issues" USING btree ("floor_id","key");
CREATE INDEX "security_alerts_issue_idx" ON "security_alerts" USING btree ("issue_id");
