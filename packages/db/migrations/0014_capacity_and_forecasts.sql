-- from: feab1b8512efe2383dffdf3dcef40dd16fc34a17a4f19d381184f0f8488658d2
-- to: 53fbc240c1ebc72679550d2c33dd00fe229a97e86ee46109bbe8e0943757e446
-- Capacity and forecasts (PRD, FR-230 to FR-249): Work Hours for a Floor,
-- the Headroom Check's waits, the events its Hooks wait
-- with, the Owner's "Start anyway", Spend Caps, and
-- each Batch's first Forecast. Every Floor works at any time and there is
-- no Spend Cap, as before; the Headroom Check is on by default.

ALTER TABLE "batches" ADD COLUMN "first_forecast" jsonb;
ALTER TABLE "floors" ADD COLUMN "work_hours" jsonb;
ALTER TABLE "office_settings" ADD COLUMN "headroom_check" boolean;
ALTER TABLE "office_settings" ADD COLUMN "spend_unpriced_models" boolean;

-- Work that has started keeps when it did, so its issue counts as under
-- way; how long it ran before it last went back in the queue is not known.
ALTER TABLE "work_queue" ADD COLUMN "first_started_at" timestamp with time zone;
ALTER TABLE "work_queue" ADD COLUMN "worked_ms" bigint DEFAULT 0 NOT NULL;
ALTER TABLE "work_queue" ADD CONSTRAINT "work_queue_worked_ms" CHECK ("work_queue"."worked_ms" >= 0);
UPDATE "work_queue" SET "first_started_at" = "started_at" WHERE "started_at" IS NOT NULL;
CREATE INDEX "work_queue_issue_idx" ON "work_queue" USING btree ("floor_id","issue");

-- Requests served by an AI Account billed by use count against Spend Caps:
-- those of an account since deleted cannot be told, and do not. A coding
-- plan's API key is a subscription, known by its AI Provider's own endpoint
-- for the plan (`subscriptionPlanOf`), and the Owner's Ollama is free.
ALTER TABLE "gateway_requests" ADD COLUMN "billed_by_use" boolean DEFAULT false NOT NULL;
UPDATE "gateway_requests" SET "billed_by_use" = true
FROM "ai_accounts"
WHERE "ai_accounts"."id" = "gateway_requests"."ai_account_id"
  AND "ai_accounts"."account_type" <> 'oauth'
  AND "ai_accounts"."ai_provider" <> 'Ollama'
  AND NOT ("ai_accounts"."account_type" = 'api_key' AND ("ai_accounts"."ai_provider", rtrim(coalesce("ai_accounts"."endpoint_url", ''), '/')) IN (
    ('Z.ai', 'https://api.z.ai/api/coding/paas/v4'),
    ('Kimi', 'https://api.kimi.ai/coding'),
    ('Qwen', 'https://coding-intl.dashscope.aliyuncs.com')
  ));

CREATE TABLE "headroom_waits" (
	"floor_id" text NOT NULL,
	"issue" integer NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"wait" jsonb NOT NULL,
	"notice_id" text,
	CONSTRAINT "headroom_waits_floor_id_issue_pk" PRIMARY KEY("floor_id","issue"),
	CONSTRAINT "headroom_waits_issue" CHECK ("headroom_waits"."issue" > 0)
);

CREATE TABLE "held_hook_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "held_hook_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"occurrence" jsonb NOT NULL,
	"causes" bigint[] NOT NULL,
	"held_at" timestamp with time zone NOT NULL
);

CREATE TABLE "spend_cap_pauses" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"floor_id" text NOT NULL,
	"cap_floor_id" text,
	"period" text NOT NULL,
	"issue" integer,
	"paused_at" timestamp with time zone NOT NULL,
	"resume_at" timestamp with time zone,
	CONSTRAINT "spend_cap_pauses_period" CHECK ("spend_cap_pauses"."period" IN ('daily', 'monthly'))
);

CREATE TABLE "spend_caps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "spend_caps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text,
	"period" text NOT NULL,
	"limit_usd" double precision NOT NULL,
	"amount" double precision NOT NULL,
	"currency" text NOT NULL,
	"set_at" timestamp with time zone NOT NULL,
	"warned_period" timestamp with time zone,
	"reached_period" timestamp with time zone,
	"notice_id" text,
	CONSTRAINT "spend_caps_one" UNIQUE NULLS NOT DISTINCT("floor_id","period"),
	CONSTRAINT "spend_caps_period" CHECK ("spend_caps"."period" IN ('daily', 'monthly')),
	CONSTRAINT "spend_caps_amounts" CHECK ("spend_caps"."limit_usd" > 0 AND "spend_caps"."amount" > 0)
);

CREATE TABLE "start_anyway" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "start_anyway_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"floor_id" text NOT NULL,
	"past" text NOT NULL,
	"issue" integer,
	"batch_id" bigint,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "start_anyway_once" UNIQUE NULLS NOT DISTINCT("floor_id","past","issue","batch_id"),
	CONSTRAINT "start_anyway_past" CHECK ("start_anyway"."past" IN ('headroom', 'work_hours')),
	CONSTRAINT "start_anyway_subject" CHECK (("start_anyway"."issue" IS NULL) <> ("start_anyway"."batch_id" IS NULL) AND ("start_anyway"."issue" IS NULL OR "start_anyway"."issue" > 0) AND ("start_anyway"."past" = 'work_hours' OR "start_anyway"."issue" IS NOT NULL))
);

ALTER TABLE "headroom_waits" ADD CONSTRAINT "headroom_waits_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "held_hook_events" ADD CONSTRAINT "held_hook_events_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "spend_cap_pauses" ADD CONSTRAINT "spend_cap_pauses_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "spend_cap_pauses" ADD CONSTRAINT "spend_cap_pauses_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "spend_cap_pauses" ADD CONSTRAINT "spend_cap_pauses_cap_floor_id_floors_id_fk" FOREIGN KEY ("cap_floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "spend_caps" ADD CONSTRAINT "spend_caps_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "start_anyway" ADD CONSTRAINT "start_anyway_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "start_anyway" ADD CONSTRAINT "start_anyway_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;
