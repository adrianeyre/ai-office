-- from: 8b191e12865a4b2e2431b073b4f5e4513de61d62dd06ec28f353086f7e98a9b4
-- to: dabb6269053f8280247466c3db8e96d721ecee2f8341ee03bdc144e7311cdcf2
-- Agents can be deleted for good: a removed Floor's, and those no longer
-- used. Gateway Keys are never deleted, and work keeps its history, so both
-- keep the id of an Agent that is gone, as requests and reviews do. No row
-- changes: Agents left from before are the Owner's to delete.

ALTER TABLE "gateway_keys" DROP CONSTRAINT "gateway_keys_agent_id_agents_id_fk";
ALTER TABLE "work_queue" DROP CONSTRAINT "work_queue_agent_id_agents_id_fk";
