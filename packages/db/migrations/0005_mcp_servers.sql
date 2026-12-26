-- from: a2af993c430ea94944186a8e708b3002e448513c9d9437f57181beddbbd50a86
-- to: 73dd8fe368424f164409ab43c03cc92156eee65e4c98584f12c6b90f9e0e1bf5
-- MCP Servers (ADR 0027): the servers the Owner adds, their tools, who may
-- use them and the calls made. There are none until the Owner adds one. A
-- Notice can also hold what it is about word for word: the inputs of a call
-- that waits for the Owner.

ALTER TABLE "notices" ADD COLUMN "details" text;
CREATE TABLE "mcp_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"server_name" text NOT NULL,
	"caller_kind" text NOT NULL,
	"caller_id" text NOT NULL,
	"caller_name" text NOT NULL,
	"floor_id" text,
	"issue" integer,
	"tool" text NOT NULL,
	"outcome" text NOT NULL,
	"place" text,
	"error_kind" text,
	"refusal" text,
	"inputs" text NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"answered_by" text,
	"notice_id" text,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer,
	CONSTRAINT "mcp_calls_caller_kind" CHECK ("mcp_calls"."caller_kind" IN ('agent', 'key')),
	CONSTRAINT "mcp_calls_outcome" CHECK ("mcp_calls"."outcome" IN ('waiting', 'ok', 'tool_error', 'failed', 'refused', 'not_answered')),
	CONSTRAINT "mcp_calls_place" CHECK ("mcp_calls"."place" IS NULL OR "mcp_calls"."place" IN ('caller', 'ai_office', 'server')),
	CONSTRAINT "mcp_calls_answer" CHECK ("mcp_calls"."answer" IS NULL OR ("mcp_calls"."answer" IN ('allowed', 'refused') AND "mcp_calls"."answered_at" IS NOT NULL))
);

CREATE TABLE "mcp_server_access" (
	"server_id" text NOT NULL,
	"caller_kind" text NOT NULL,
	"caller_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_server_access_server_id_caller_kind_caller_id_pk" PRIMARY KEY("server_id","caller_kind","caller_id"),
	CONSTRAINT "mcp_server_access_caller_kind" CHECK ("mcp_server_access"."caller_kind" IN ('agent', 'key'))
);

CREATE TABLE "mcp_server_tools" (
	"server_id" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"title" text,
	"description" text,
	"input_schema" jsonb NOT NULL,
	"read_only" boolean,
	"setting" text NOT NULL,
	"suggestion" text NOT NULL,
	"review" text,
	"previous" jsonb,
	"present" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_server_tools_server_id_name_pk" PRIMARY KEY("server_id","name"),
	CONSTRAINT "mcp_server_tools_setting" CHECK ("mcp_server_tools"."setting" IN ('allow', 'ask', 'off') AND "mcp_server_tools"."suggestion" IN ('allow', 'ask', 'off')),
	CONSTRAINT "mcp_server_tools_review" CHECK ("mcp_server_tools"."review" IS NULL OR ("mcp_server_tools"."review" IN ('new', 'changed') AND "mcp_server_tools"."setting" = 'off'))
);

CREATE TABLE "mcp_servers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"service" text,
	"url" text NOT NULL,
	"auth" text NOT NULL,
	"token" text,
	"client_secret" text,
	"access_token" text,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"oauth" jsonb,
	"paused" boolean DEFAULT false NOT NULL,
	"protocol_version" text,
	"state" text NOT NULL,
	"state_since" timestamp with time zone NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"error_kind" text,
	"error_details" text,
	"error_since" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"latency_ms" integer,
	"calls_per_minute" integer DEFAULT 60 NOT NULL,
	"max_result_bytes" integer DEFAULT 1048576 NOT NULL,
	"notice_id" text,
	"tools_notice_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_servers_slug_unique" UNIQUE("slug"),
	CONSTRAINT "mcp_servers_name" CHECK (length("mcp_servers"."name") BETWEEN 1 AND 60 AND "mcp_servers"."name" = btrim("mcp_servers"."name")),
	CONSTRAINT "mcp_servers_slug" CHECK ("mcp_servers"."slug" ~ '^[a-z0-9_]{1,24}$'),
	CONSTRAINT "mcp_servers_auth" CHECK ("mcp_servers"."auth" IN ('none', 'token', 'oauth')),
	CONSTRAINT "mcp_servers_sealed" CHECK (("mcp_servers"."token" IS NULL OR "mcp_servers"."token" LIKE 'aio1:%') AND ("mcp_servers"."client_secret" IS NULL OR "mcp_servers"."client_secret" LIKE 'aio1:%') AND ("mcp_servers"."access_token" IS NULL OR "mcp_servers"."access_token" LIKE 'aio1:%') AND ("mcp_servers"."refresh_token" IS NULL OR "mcp_servers"."refresh_token" LIKE 'aio1:%')),
	CONSTRAINT "mcp_servers_state" CHECK ("mcp_servers"."state" IN ('checking', 'working', 'slow', 'sign_in_needed', 'not_working')),
	CONSTRAINT "mcp_servers_error" CHECK (("mcp_servers"."error_kind" IS NULL) = ("mcp_servers"."error_since" IS NULL)),
	CONSTRAINT "mcp_servers_limits" CHECK ("mcp_servers"."calls_per_minute" > 0 AND "mcp_servers"."max_result_bytes" > 0 AND "mcp_servers"."failures" >= 0)
);

ALTER TABLE "mcp_server_access" ADD CONSTRAINT "mcp_server_access_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "mcp_server_tools" ADD CONSTRAINT "mcp_server_tools_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "mcp_calls_server_idx" ON "mcp_calls" USING btree ("server_id","started_at");
CREATE INDEX "mcp_calls_caller_idx" ON "mcp_calls" USING btree ("caller_kind","caller_id","started_at");
CREATE INDEX "mcp_calls_started_at_idx" ON "mcp_calls" USING btree ("started_at");
CREATE INDEX "mcp_server_access_caller_idx" ON "mcp_server_access" USING btree ("caller_kind","caller_id");
CREATE UNIQUE INDEX "mcp_servers_name_unique" ON "mcp_servers" USING btree (lower("name"));
