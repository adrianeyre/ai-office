-- from: ce481ed2be129c2a68fcace1851705816969cc5eb69245947cd4635370219962
-- to: e87ee4869b8f8364a24a2b9786847aa618e0629462ec1edd051ffcca378348ac
-- Bottleneck Reports (PRD "Bottleneck Report", #240): each Floor's weekly
-- reports, with what the Owner applied and how it turned out.

CREATE TABLE "bottleneck_reports" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bottleneck_reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "floor_id" text NOT NULL,
  "week" text NOT NULL,
  "written_at" timestamp with time zone NOT NULL,
  "figures" jsonb NOT NULL,
  "suggestion" jsonb,
  "no_suggestion" text NOT NULL,
  "applied_at" timestamp with time zone,
  "applied_event_id" bigint,
  "applied_agent_id" text,
  "judged_at" timestamp with time zone,
  "verdict" jsonb,
  CONSTRAINT "bottleneck_reports_applied" CHECK (("bottleneck_reports"."applied_at" IS NULL OR "bottleneck_reports"."suggestion" IS NOT NULL) AND ("bottleneck_reports"."judged_at" IS NULL OR "bottleneck_reports"."applied_at" IS NOT NULL))
);
ALTER TABLE "bottleneck_reports" ADD CONSTRAINT "bottleneck_reports_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "bottleneck_reports_week" ON "bottleneck_reports" USING btree ("floor_id","week");
