-- from: feab1b8512efe2383dffdf3dcef40dd16fc34a17a4f19d381184f0f8488658d2
-- to: 4ff9a2609cc6251c7a9f63d32dfc22a80176ffbd0bf517476b72232c044bc629
-- MCP Servers (MCP Servers PRD, §6.7 and §6.8): each server's Advanced
-- Configuration, sealed, which none has until the Owner saves one; and
-- Agents' requests to use a server. Who may use what does not change.

ALTER TABLE "mcp_servers" ADD COLUMN "advanced" text;
ALTER TABLE "mcp_servers" DROP CONSTRAINT "mcp_servers_sealed";
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_sealed" CHECK (("mcp_servers"."token" IS NULL OR "mcp_servers"."token" LIKE 'aio1:%') AND ("mcp_servers"."client_secret" IS NULL OR "mcp_servers"."client_secret" LIKE 'aio1:%') AND ("mcp_servers"."access_token" IS NULL OR "mcp_servers"."access_token" LIKE 'aio1:%') AND ("mcp_servers"."refresh_token" IS NULL OR "mcp_servers"."refresh_token" LIKE 'aio1:%') AND ("mcp_servers"."advanced" IS NULL OR "mcp_servers"."advanced" LIKE 'aio1:%'));
CREATE TABLE "mcp_access_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"reason" text NOT NULL,
	"status" text NOT NULL,
	"notice_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" text,
	CONSTRAINT "mcp_access_requests_status" CHECK ("mcp_access_requests"."status" IN ('waiting', 'accepted', 'declined', 'withdrawn') AND ("mcp_access_requests"."status" = 'waiting') = ("mcp_access_requests"."answered_at" IS NULL))
);
ALTER TABLE "mcp_access_requests" ADD CONSTRAINT "mcp_access_requests_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "mcp_access_requests_one_waiting" ON "mcp_access_requests" USING btree ("server_id","agent_id") WHERE "mcp_access_requests"."status" = 'waiting';
CREATE INDEX "mcp_access_requests_agent_idx" ON "mcp_access_requests" USING btree ("agent_id","created_at");
