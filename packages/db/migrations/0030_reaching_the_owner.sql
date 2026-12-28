-- from: 3e0d98916a388d0efa319aefc29dcdd268ce47b41662fdf05683205752aa87b5
-- to: 25ee4532defcb54491f0800baa10422130f53d604f138d6f98f40b6bf85ec2c8
-- Paid Features, Telegram, Texts and calls, Dictation, Webhook Hooks and
-- Skill Proposals (issues #260 to #277).
--
-- Every Paid Feature starts off, with no limit: `paid_features` starts with
-- no rows, and one that is not there is off. No existing row changes what it
-- means: no Gateway Key may transcribe, no Floor proposes Skills, and no
-- Hook has an address, until the Owner says so.

ALTER TABLE "connection_deliveries"
  DROP CONSTRAINT "connection_deliveries_status";
ALTER TABLE "connection_deliveries"
  ADD COLUMN "cost_usd" double precision,
  ADD COLUMN "external_id" text,
  ADD CONSTRAINT "connection_deliveries_status" CHECK ("connection_deliveries"."status" IN ('pending', 'delivered', 'failed', 'summarised', 'skipped')),
  ADD CONSTRAINT "connection_deliveries_cost" CHECK ("connection_deliveries"."cost_usd" IS NULL OR "connection_deliveries"."cost_usd" >= 0);
ALTER TABLE "connections"
  DROP CONSTRAINT "connections_type";
ALTER TABLE "connections"
  ADD CONSTRAINT "connections_type" CHECK ("connections"."type" IN ('webhook', 'slack', 'email', 'ntfy', 'pushover', 'confluence', 'notion', 'google_sheets', 'google_docs', 'google_slides', 'google_drive', 'google_calendar', 'telegram', 'twilio'));
ALTER TABLE "floors"
  ADD COLUMN "skill_proposals" boolean DEFAULT false NOT NULL,
  ADD COLUMN "skill_proposals_token_cap" bigint,
  ADD CONSTRAINT "floors_skill_proposals" CHECK ("floors"."skill_proposals_token_cap" IS NULL OR "floors"."skill_proposals_token_cap" > 0);
ALTER TABLE "gateway_keys"
  ADD COLUMN "transcription" boolean DEFAULT false NOT NULL,
  ADD CONSTRAINT "gateway_keys_transcription" CHECK (NOT "gateway_keys"."transcription" OR "gateway_keys"."kind" = 'owner_tool');
ALTER TABLE "gateway_requests"
  ADD COLUMN "paid_feature" text,
  ADD COLUMN "audio_seconds" double precision;
ALTER TABLE "hooks"
  DROP CONSTRAINT "hooks_trigger";
ALTER TABLE "hooks"
  ADD CONSTRAINT "hooks_trigger" CHECK ("hooks"."trigger" IN ('stage', 'pull_request_opened', 'push', 'wrap_up', 'spec_filed', 'run_now', 'webhook') AND ("hooks"."trigger" = 'stage') = ("hooks"."stage" IS NOT NULL));
ALTER TABLE "manager_chat_messages"
  ADD COLUMN "via" text,
  ADD CONSTRAINT "manager_chat_messages_via" CHECK ("manager_chat_messages"."via" IS NULL OR ("manager_chat_messages"."via" IN ('telegram', 'phone') AND "manager_chat_messages"."kind" = 'owner'));
ALTER TABLE "model_prices"
  DROP CONSTRAINT "model_prices_not_negative";
ALTER TABLE "model_prices"
  ADD COLUMN "audio_minute" double precision,
  ADD CONSTRAINT "model_prices_not_negative" CHECK ("model_prices"."input" >= 0 AND "model_prices"."output" >= 0 AND "model_prices"."cache_write" >= 0 AND "model_prices"."cache_read" >= 0 AND ("model_prices"."audio_minute" IS NULL OR "model_prices"."audio_minute" >= 0));
ALTER TABLE "office_settings"
  ADD COLUMN "dictation_model" text;

CREATE TABLE "hook_webhook_signatures" (
	"hook_id" bigint NOT NULL,
	"signature" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "hook_webhook_signatures_hook_id_signature_pk" PRIMARY KEY("hook_id","signature"),
	CONSTRAINT "hook_webhook_signatures_signature" CHECK ("hook_webhook_signatures"."signature" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "hook_webhooks" (
	"hook_id" bigint PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"secret" text NOT NULL,
	"header" text NOT NULL,
	"last_delivery_at" timestamp with time zone,
	"last_refused_at" timestamp with time zone,
	"last_refused_reason" text,
	"last_notice_at" timestamp with time zone,
	"runs_since_notice" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "hook_webhooks_address_unique" UNIQUE("address"),
	CONSTRAINT "hook_webhooks_address" CHECK ("hook_webhooks"."address" ~ '^[A-Za-z0-9_-]{32,64}$'),
	CONSTRAINT "hook_webhooks_secret" CHECK ("hook_webhooks"."secret" LIKE 'aio1:%'),
	CONSTRAINT "hook_webhooks_header" CHECK ("hook_webhooks"."header" ~ '^[a-z0-9-]{1,100}$'),
	CONSTRAINT "hook_webhooks_refused" CHECK (("hook_webhooks"."last_refused_at" IS NULL) = ("hook_webhooks"."last_refused_reason" IS NULL)),
	CONSTRAINT "hook_webhooks_runs" CHECK ("hook_webhooks"."runs_since_notice" >= 0)
);

CREATE TABLE "paid_feature_limits" (
	"limit_group" text PRIMARY KEY NOT NULL,
	"tokens" bigint,
	"amount" double precision,
	"currency" text,
	"usd" double precision,
	"warned_month" text,
	"warned_percent" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "paid_feature_limits_group" CHECK ("paid_feature_limits"."limit_group" IN ('telegram', 'texts_and_calls', 'dictation', 'webhook_hooks', 'skill_proposals')),
	CONSTRAINT "paid_feature_limits_limit" CHECK (("paid_feature_limits"."tokens" IS NOT NULL AND "paid_feature_limits"."tokens" > 0 AND "paid_feature_limits"."usd" IS NULL AND "paid_feature_limits"."amount" IS NULL AND "paid_feature_limits"."currency" IS NULL) OR ("paid_feature_limits"."tokens" IS NULL AND "paid_feature_limits"."usd" > 0 AND "paid_feature_limits"."amount" > 0 AND "paid_feature_limits"."currency" IS NOT NULL)),
	CONSTRAINT "paid_feature_limits_warned" CHECK ("paid_feature_limits"."warned_percent" IN (0, 80, 100) AND ("paid_feature_limits"."warned_month" IS NULL OR "paid_feature_limits"."warned_month" ~ '^[0-9]{4}-[0-9]{2}$'))
);

CREATE TABLE "paid_feature_uses" (
	"id" text PRIMARY KEY NOT NULL,
	"feature" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	"usd" double precision DEFAULT 0 NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "paid_feature_uses_feature" CHECK ("paid_feature_uses"."feature" IN ('telegram', 'texts', 'calls', 'dictation', 'webhook_hooks', 'skill_proposals')),
	CONSTRAINT "paid_feature_uses_amounts" CHECK ("paid_feature_uses"."tokens" >= 0 AND "paid_feature_uses"."usd" >= 0)
);

CREATE TABLE "paid_features" (
	"feature" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"imported_on" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "paid_features_feature" CHECK ("paid_features"."feature" IN ('telegram', 'texts', 'calls', 'dictation', 'webhook_hooks', 'skill_proposals'))
);

CREATE TABLE "phone_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"address_hash" text NOT NULL,
	"sid" text,
	"notice_ids" text[] NOT NULL,
	"asks" boolean NOT NULL,
	"state" text NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"pin_tries" integer DEFAULT 0 NOT NULL,
	"pin_passed" boolean DEFAULT false NOT NULL,
	"question" jsonb,
	"heard" text,
	"result" text,
	"use_id" text,
	"delivery_id" text,
	"placed_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "phone_calls_address_hash_unique" UNIQUE("address_hash"),
	CONSTRAINT "phone_calls_state" CHECK ("phone_calls"."state" IN ('placed', 'pin', 'asking', 'confirming', 'ended') AND ("phone_calls"."state" = 'ended') = ("phone_calls"."ended_at" IS NOT NULL)),
	CONSTRAINT "phone_calls_counts" CHECK ("phone_calls"."step" >= 0 AND "phone_calls"."pin_tries" BETWEEN 0 AND 3),
	CONSTRAINT "phone_calls_heard" CHECK ("phone_calls"."heard" IS NULL OR ("phone_calls"."heard" LIKE 'aio1:%' AND "phone_calls"."pin_passed" AND "phone_calls"."ended_at" IS NULL))
);

CREATE TABLE "phone_settings" (
	"connection_id" text PRIMARY KEY NOT NULL,
	"number" text,
	"number_hint" text,
	"number_confirmed_at" timestamp with time zone,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_tries" integer DEFAULT 0 NOT NULL,
	"pin_hash" text,
	"call_kinds" text[] DEFAULT '{}' NOT NULL,
	"wait_minutes" integer DEFAULT 15 NOT NULL,
	"calls_per_day" integer DEFAULT 5 NOT NULL,
	"texts_per_day" integer DEFAULT 20 NOT NULL,
	"text_price_usd" double precision,
	"call_minute_price_usd" double precision,
	CONSTRAINT "phone_settings_number" CHECK (("phone_settings"."number" IS NULL) = ("phone_settings"."number_hint" IS NULL) AND ("phone_settings"."number" IS NULL OR ("phone_settings"."number" LIKE 'aio1:%' AND "phone_settings"."number_hint" ~ '^[0-9]{3}$')) AND ("phone_settings"."number_confirmed_at" IS NULL OR "phone_settings"."number" IS NOT NULL)),
	CONSTRAINT "phone_settings_code" CHECK (("phone_settings"."code_hash" IS NULL) = ("phone_settings"."code_expires_at" IS NULL) AND "phone_settings"."code_tries" >= 0),
	CONSTRAINT "phone_settings_kinds" CHECK ("phone_settings"."call_kinds" <@ ARRAY['failed_deployments', 'production_errors', 'questions', 'other_actions']),
	CONSTRAINT "phone_settings_limits" CHECK ("phone_settings"."wait_minutes" BETWEEN 0 AND 240 AND "phone_settings"."calls_per_day" BETWEEN 0 AND 50 AND "phone_settings"."texts_per_day" BETWEEN 0 AND 200),
	CONSTRAINT "phone_settings_prices" CHECK (("phone_settings"."text_price_usd" IS NULL OR "phone_settings"."text_price_usd" > 0) AND ("phone_settings"."call_minute_price_usd" IS NULL OR "phone_settings"."call_minute_price_usd" > 0))
);

CREATE TABLE "phone_texts" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"sid" text NOT NULL,
	"use_id" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);

CREATE TABLE "phone_waits" (
	"notice_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "phone_waits_calls" CHECK ("phone_waits"."calls" BETWEEN 0 AND 2)
);

CREATE TABLE "skill_proposal_issues" (
	"proposal_id" bigint NOT NULL,
	"issue" integer NOT NULL,
	CONSTRAINT "skill_proposal_issues_proposal_id_issue_pk" PRIMARY KEY("proposal_id","issue"),
	CONSTRAINT "skill_proposal_issues_issue" CHECK ("skill_proposal_issues"."issue" > 0)
);

CREATE TABLE "skill_proposal_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "skill_proposal_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"proposed" boolean DEFAULT false NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "skill_proposal_runs_outcome" CHECK ("skill_proposal_runs"."outcome" IN ('running', 'finished', 'skipped', 'failed') AND ("skill_proposal_runs"."outcome" = 'running') = ("skill_proposal_runs"."finished_at" IS NULL)),
	CONSTRAINT "skill_proposal_runs_tokens" CHECK ("skill_proposal_runs"."tokens" >= 0)
);

CREATE TABLE "skill_proposals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "skill_proposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"content" text NOT NULL,
	"before" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"pull_request" integer,
	"url" text,
	CONSTRAINT "skill_proposals_name" CHECK ("skill_proposals"."name" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("skill_proposals"."name") <= 64),
	CONSTRAINT "skill_proposals_content" CHECK (length("skill_proposals"."content") BETWEEN 1 AND 20000),
	CONSTRAINT "skill_proposals_status" CHECK ("skill_proposals"."status" IN ('proposed', 'opened', 'rejected') AND ("skill_proposals"."status" = 'proposed') = ("skill_proposals"."decided_at" IS NULL) AND ("skill_proposals"."status" = 'opened') = ("skill_proposals"."pull_request" IS NOT NULL AND "skill_proposals"."url" IS NOT NULL))
);

CREATE TABLE "telegram_bots" (
	"connection_id" text PRIMARY KEY NOT NULL,
	"next_update_id" bigint DEFAULT 0 NOT NULL,
	"ignored" integer DEFAULT 0 NOT NULL,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_tries" integer DEFAULT 0 NOT NULL,
	"offered_user_id" text,
	"offered_chat_id" text,
	"offered_name" text,
	"linked_user_id" text,
	"linked_chat_id" text,
	"linked_name" text,
	"linked_at" timestamp with time zone,
	"floor_id" text,
	CONSTRAINT "telegram_bots_code" CHECK (("telegram_bots"."code_hash" IS NULL) = ("telegram_bots"."code_expires_at" IS NULL) AND "telegram_bots"."code_tries" >= 0 AND "telegram_bots"."ignored" >= 0),
	CONSTRAINT "telegram_bots_offered" CHECK (("telegram_bots"."offered_user_id" IS NULL) = ("telegram_bots"."offered_chat_id" IS NULL) AND ("telegram_bots"."offered_user_id" IS NULL) = ("telegram_bots"."offered_name" IS NULL)),
	CONSTRAINT "telegram_bots_linked" CHECK (("telegram_bots"."linked_user_id" IS NULL) = ("telegram_bots"."linked_chat_id" IS NULL) AND ("telegram_bots"."linked_user_id" IS NULL) = ("telegram_bots"."linked_at" IS NULL) AND ("telegram_bots"."linked_user_id" IS NULL) = ("telegram_bots"."linked_name" IS NULL))
);

CREATE TABLE "telegram_messages" (
	"connection_id" text NOT NULL,
	"update_id" bigint NOT NULL,
	"state" text NOT NULL,
	"text" text,
	"reply_to" bigint,
	"sent_at" timestamp with time zone NOT NULL,
	"reached_model" boolean DEFAULT false NOT NULL,
	"chat_message_id" bigint,
	"answered_at" timestamp with time zone,
	CONSTRAINT "telegram_messages_connection_id_update_id_pk" PRIMARY KEY("connection_id","update_id"),
	CONSTRAINT "telegram_messages_state" CHECK ("telegram_messages"."state" IN ('received', 'acting', 'done') AND ("telegram_messages"."state" = 'done' OR "telegram_messages"."text" IS NOT NULL))
);

CREATE TABLE "telegram_questions" (
	"connection_id" text NOT NULL,
	"message_id" bigint NOT NULL,
	"floor_id" text NOT NULL,
	"subject" text NOT NULL,
	"fingerprint" text NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "telegram_questions_connection_id_message_id_pk" PRIMARY KEY("connection_id","message_id")
);

ALTER TABLE "hook_webhook_signatures" ADD CONSTRAINT "hook_webhook_signatures_hook_id_hooks_id_fk" FOREIGN KEY ("hook_id") REFERENCES "public"."hooks"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "hook_webhooks" ADD CONSTRAINT "hook_webhooks_hook_id_hooks_id_fk" FOREIGN KEY ("hook_id") REFERENCES "public"."hooks"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "phone_settings" ADD CONSTRAINT "phone_settings_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "phone_texts" ADD CONSTRAINT "phone_texts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "phone_waits" ADD CONSTRAINT "phone_waits_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."notices"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "skill_proposal_issues" ADD CONSTRAINT "skill_proposal_issues_proposal_id_skill_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."skill_proposals"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "skill_proposal_runs" ADD CONSTRAINT "skill_proposal_runs_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "skill_proposals" ADD CONSTRAINT "skill_proposals_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "telegram_messages" ADD CONSTRAINT "telegram_messages_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "telegram_messages" ADD CONSTRAINT "telegram_messages_chat_message_id_manager_chat_messages_id_fk" FOREIGN KEY ("chat_message_id") REFERENCES "public"."manager_chat_messages"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "telegram_questions" ADD CONSTRAINT "telegram_questions_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "telegram_questions" ADD CONSTRAINT "telegram_questions_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "connections_one_telegram" ON "connections" USING btree ("type") WHERE "connections"."type" = 'telegram';
CREATE UNIQUE INDEX "connections_one_twilio" ON "connections" USING btree ("type") WHERE "connections"."type" = 'twilio';
CREATE INDEX "hook_webhook_signatures_seen" ON "hook_webhook_signatures" USING btree ("seen_at");
CREATE INDEX "paid_feature_uses_feature_at" ON "paid_feature_uses" USING btree ("feature","at");
CREATE INDEX "phone_calls_placed" ON "phone_calls" USING btree ("placed_at");
CREATE UNIQUE INDEX "phone_calls_one_going" ON "phone_calls" USING btree ("connection_id") WHERE "phone_calls"."ended_at" IS NULL;
CREATE INDEX "phone_waits_due" ON "phone_waits" USING btree ("due_at") WHERE "phone_waits"."done_at" IS NULL;
CREATE INDEX "skill_proposal_runs_floor" ON "skill_proposal_runs" USING btree ("floor_id","id");
CREATE INDEX "skill_proposals_floor" ON "skill_proposals" USING btree ("floor_id","status");
CREATE UNIQUE INDEX "skill_proposals_waiting" ON "skill_proposals" USING btree ("floor_id","name") WHERE "skill_proposals"."status" = 'proposed';
CREATE INDEX "telegram_messages_chat" ON "telegram_messages" USING btree ("chat_message_id");
CREATE INDEX "telegram_questions_subject" ON "telegram_questions" USING btree ("connection_id","floor_id","subject","fingerprint");
