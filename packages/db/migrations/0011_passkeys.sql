-- from: 1bebe48725285c960ffd741850616999beed1a3e01c81ea2a13e2f7052f72c68
-- to: 30ebd02959b2c0aa4941d60025729993736c7bc67dcd5a4ef7006b522a0bf905
-- The Owner's Passkeys (FR-356 to FR-366), and which one began a session.
-- There are none yet, and every session so far began with a password or an
-- API key, so no row changes.

CREATE TABLE "passkeys" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"sign_count" bigint NOT NULL,
	"transports" text[] NOT NULL,
	"rp_id" text NOT NULL,
	"password_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "passkeys_credential_id_unique" UNIQUE("credential_id"),
	CONSTRAINT "passkeys_sign_count" CHECK ("passkeys"."sign_count" >= 0)
);
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_password_id_owner_passwords_id_fk" FOREIGN KEY ("password_id") REFERENCES "public"."owner_passwords"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "sessions" ADD COLUMN "passkey_id" text;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_passkey_id_passkeys_id_fk" FOREIGN KEY ("passkey_id") REFERENCES "public"."passkeys"("id") ON DELETE cascade ON UPDATE no action;
