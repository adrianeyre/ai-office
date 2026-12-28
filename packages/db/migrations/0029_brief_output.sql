-- from: cc954aae9c1b912b80088bfe9384e4c0a93c0dda828fbf92d29cab60ca92ed78
-- to: da626d0cb31df178e6cd0eaa30ac7dc52837fbc89565ad1ef8d1454b93043bab
-- Brief Output (issues #284 and #285): its switch, off on every Floor there
-- is, and what it has saved each.

ALTER TABLE "floors" ADD COLUMN "brief_output" boolean DEFAULT false NOT NULL;

CREATE TABLE "brief_output_totals" (
	"floor_id" text PRIMARY KEY NOT NULL,
	"shortened" integer NOT NULL,
	"tokens_saved" bigint NOT NULL,
	"opened" integer NOT NULL,
	"run_again" integer NOT NULL,
	"since" timestamp with time zone NOT NULL,
	CONSTRAINT "brief_output_totals_numbers" CHECK ("brief_output_totals"."shortened" >= 0 AND "brief_output_totals"."tokens_saved" >= 0 AND "brief_output_totals"."opened" >= 0 AND "brief_output_totals"."run_again" >= 0)
);
ALTER TABLE "brief_output_totals" ADD CONSTRAINT "brief_output_totals_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
