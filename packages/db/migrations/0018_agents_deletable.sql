-- from: 70f52ff3950dd4de76830daf18898128cda33b6b23160645fcbf1f7d95c5b214
-- to: 88eaabcbc7e5cbf477cba7c4bbb32a04687301071f36783e8ed81d4d39b36ea5
-- Agents can be deleted for good: a removed Floor's, and those no longer
-- used. Gateway Keys are never deleted, and work keeps its history, so both
-- keep the id of an Agent that is gone, as requests and reviews do. No row
-- changes: Agents left from before are the Owner's to delete.

ALTER TABLE "gateway_keys" DROP CONSTRAINT "gateway_keys_agent_id_agents_id_fk";
ALTER TABLE "work_queue" DROP CONSTRAINT "work_queue_agent_id_agents_id_fk";
