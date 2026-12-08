-- from: 0dde90b34701bc933e41b465278a596d8ba5e19b915a39f27680f71f412b44c5
-- to: 2dbae3d727ff856d0da2f32f391921f1ee5d784a91d4bcaa31dba2b09e63b1be
-- Issue #70: the Round Cap is now 1 to 100 (it was 1 to 10, kept by the
-- API), defaulting to 10 instead of 3, and each Floor can turn stall
-- detection off. Every existing Floor keeps stall detection on.
--
-- The data: Floors still at the old default Round Cap, 3, move to the new
-- one, 10. Any other Round Cap the Owner chose is left as it is. Issues and
-- pull requests already labelled needs-human stay as they are; nothing here
-- touches them. (schema.sql's header comment changed too, which needs no SQL.)

ALTER TABLE "floors" ADD COLUMN "stall_detection" boolean DEFAULT true NOT NULL;
ALTER TABLE "floors" ALTER COLUMN "round_cap" SET DEFAULT 10;
UPDATE "floors" SET "round_cap" = 10 WHERE "round_cap" = 3;
ALTER TABLE "floors" DROP CONSTRAINT "floors_round_cap";
ALTER TABLE "floors" ADD CONSTRAINT "floors_round_cap" CHECK ("floors"."round_cap" >= 1 AND "floors"."round_cap" <= 100);
