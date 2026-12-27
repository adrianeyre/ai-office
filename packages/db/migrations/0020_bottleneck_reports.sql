-- from: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- to: 0380bdd540e34e17f3c4b13279bb49a895d054ffbd22697c4b927073c8e70dd0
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
