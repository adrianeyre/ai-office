-- from: 7e6601e516f6fee6b0110c4f9ce92f1c73bd952173b6c305dd26dc322862aa65
-- to: 0d2de8de0443e5ec1e9c39bf963091bbf919dd541914248901bae19ac629d8fd
-- Issue #94, Floor Secrets (Steering work in flight PRD, FR-190, FR-191;
-- ADR 0023): named values the Owner gives a Floor's work and QA
-- sandboxes, each sealed with ENCRYPTION_KEY. No Floor has any yet, so a
-- Floor's sandboxes are given exactly what they were before.
--
-- Pending: number this file as the next migration in
-- packages/db/migrations once the migrations before it are merged, and
-- set its "from" and "to" lines to the schema it then starts and ends at.

CREATE TABLE "floor_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	"stages" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "floor_secrets_name" CHECK ("floor_secrets"."name" ~ '^[A-Z_][A-Z0-9_]*$' AND length("floor_secrets"."name") <= 128),
	CONSTRAINT "floor_secrets_value_sealed" CHECK ("floor_secrets"."value" LIKE 'aio1:%'),
	CONSTRAINT "floor_secrets_stages" CHECK (cardinality("floor_secrets"."stages") > 0 AND "floor_secrets"."stages" <@ ARRAY['work', 'qa']::text[])
);
ALTER TABLE "floor_secrets" ADD CONSTRAINT "floor_secrets_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "floor_secrets_floor_name_unique" ON "floor_secrets" USING btree ("floor_id","name");
