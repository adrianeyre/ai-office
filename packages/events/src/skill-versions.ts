import { skillFileSchema, skillVersionChanges } from "@ai-office/shared";
import { z } from "zod";

import { changedBySchema } from "./schema.ts";

// A Skill's versions as the API gives them (Skill history PRD, FR-316 to
// FR-318). They are here, not beside the Skills in `shared`, because each
// names who made it as a change to a setting does.

/** One version of a Skill, without its files. */
export const skillVersionSchema = z.object({
  version: z.number().int().min(1),
  /** Whether it is the one the Skill holds now. */
  current: z.boolean(),
  name: z.string(),
  description: z.string(),
  /** How it was made. */
  change: z.enum(skillVersionChanges),
  at: z.iso.datetime({ offset: true }),
  /** Who made it; null when that is not known. */
  by: changedBySchema.nullable(),
  /** Whether the Owner reviewed it (FR-76). */
  reviewed: z.boolean(),
  /** The commit it was read at, for one from Git. */
  commit: z.string().nullable(),
});
export type SkillVersion = z.infer<typeof skillVersionSchema>;

/** `GET /api/skills/:id/versions`: newest first, the current one included. */
export const skillVersionListSchema = z.object({
  versions: z.array(skillVersionSchema),
});

/** `GET /api/skills/:id/versions/:version`: one with its files. */
export const skillVersionDetailSchema = skillVersionSchema.extend({
  files: z.array(skillFileSchema),
});
export type SkillVersionDetail = z.infer<typeof skillVersionDetailSchema>;
