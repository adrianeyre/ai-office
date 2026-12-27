-- from: 6f24e0e0658334f9fa4dceacecb4fc8d9d0008cceb8cd6128eb6b2ecbe96b7e5
-- to: 8b191e12865a4b2e2431b073b4f5e4513de61d62dd06ec28f353086f7e98a9b4
-- The Owner's Passkeys (FR-394 to FR-404), and which one began a session.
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
