-- from: cc954aae9c1b912b80088bfe9384e4c0a93c0dda828fbf92d29cab60ca92ed78
-- to: 3e0d98916a388d0efa319aefc29dcdd268ce47b41662fdf05683205752aa87b5
-- Tool search (PRD "Tool search", FR-774): the office's switch, on while it
-- is null, and each Owner tool's key's own, off.

ALTER TABLE "office_settings" ADD COLUMN "look_up_tools" boolean;
ALTER TABLE "gateway_keys" ADD COLUMN "look_up_tools" boolean DEFAULT false NOT NULL;
ALTER TABLE "gateway_keys" ADD CONSTRAINT "gateway_keys_look_up_tools" CHECK (NOT "gateway_keys"."look_up_tools" OR "gateway_keys"."kind" = 'owner_tool');
