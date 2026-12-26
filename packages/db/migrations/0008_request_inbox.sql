-- from: ac6afc7b5213eaf9a3b10e104b485cdb0a0d8770e3bc7be41dcd82f67a3e5808
-- to: be05e1fe4907f75bdb5e33423feae9fa9aa290d41abcade889d9d2e4b791268a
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
