-- from: d4df7950596b008a2d4f76919d73ed00ad618bc88a390b0528fcf7a12621605d
-- to: 915badbf78cac627aad90c1b4d3b151d8d4ada0093a09bb8718310ebde7fc4d3
-- The Request Inbox (PRD "Request inbox", ADR 0028, #145): the issues other
-- people opened that the Owner adopted or dismissed. Nothing has been yet.

CREATE TABLE "handled_requests" (
  "floor_id" text NOT NULL,
  "issue" integer NOT NULL,
  "adopted_as" integer,
  "handled_at" timestamp with time zone NOT NULL,
  CONSTRAINT "handled_requests_floor_id_issue_pk" PRIMARY KEY("floor_id","issue"),
  CONSTRAINT "handled_requests_issues" CHECK ("handled_requests"."issue" > 0 AND ("handled_requests"."adopted_as" IS NULL OR "handled_requests"."adopted_as" > 0))
);
ALTER TABLE "handled_requests" ADD CONSTRAINT "handled_requests_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
