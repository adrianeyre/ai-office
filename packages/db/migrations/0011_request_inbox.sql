-- from: 3d1a79735c338394e46a048dbc4c2b7cabef449f01a94aa68b9b875849289c46
-- to: 86fbf493aafeff60eaa9ed1c5d24b3b4b86da3a488629b4799cde2412da1958d
-- The Request Inbox (PRD "Request inbox", ADR 0029, #145): the issues other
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
