-- from: 2bbc42e93b9f8d468e8600c3202c69397b4dc8fcd2c8f9595cd02b8edc56b652
-- to: 01dcf91a798a541aa7f5dbfa47323c01b4bd5a711ebc1b71151932912f6e3ab0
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
