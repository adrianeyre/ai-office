import { z } from "zod";

import { timeOfDaySchema } from "./recurring-goals.ts";

// Dependency Upkeep (Dependency Upkeep PRD, FR-649 to FR-660): one pull
// request of tested upgrades a week for each Floor that turns it on, which
// only the Owner merges. The server, the web app and the orchestrator
// share these.

/** The label on the issue it files; what holds its merge is never a label. */
export const dependencyUpkeepLabel = {
  name: "dependency-upkeep",
  color: "0366d6",
  description: "Filed by AI Office: this week's dependency upgrades",
} as const;

/** How many days ago a version must have been published (FR-651). */
export const upkeepVersionAgeDays = 7;
/** The most upgrades one week's pull request makes; the rest wait. */
export const maxWeeklyUpgrades = 40;

/** When it runs (FR-649), in the Office's time zone. */
export const dependencyUpkeepSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** The day of the week: 0 is Sunday. */
  day: z
    .number({ error: "Choose a day of the week." })
    .int()
    .min(0, { error: "Choose a day of the week." })
    .max(6, { error: "Choose a day of the week." }),
  time: timeOfDaySchema,
});
export type DependencyUpkeepSettings = z.infer<
  typeof dependencyUpkeepSettingsSchema
>;

export const defaultDependencyUpkeep: DependencyUpkeepSettings = {
  enabled: false,
  day: 1,
  time: "09:00",
};

/**
 * Where a week's run is: `choosing` its upgrades; `working`, its issue
 * filed; `merged` or `closed` once its issue has gone; `nothing` when there
 * was no upgrade to make; `failed`.
 */
export const upkeepRunStatuses = [
  "choosing",
  "working",
  "merged",
  "closed",
  "nothing",
  "failed",
] as const;
export type UpkeepRunStatus = (typeof upkeepRunStatuses)[number];

/** One upgrade of a run (FR-657). */
export const upkeepUpgradeSchema = z.object({
  name: z.string(),
  from: z.string(),
  to: z.string(),
  /** The `package.json` files that name it. */
  manifests: z.array(z.string()),
  /** Release notes: untrusted, redacted and cut; empty when none were read. */
  notes: z.string(),
  /** The Security Alert issue it fixes, when it fixes one (FR-653). */
  alert: z.object({ issue: z.number().int().positive().nullable() }).nullable(),
  /** Whether the pull request makes it; null until the coder has finished. */
  made: z.boolean().nullable(),
  /** What the coder said changed, and had to be fixed. */
  changed: z.string(),
  fixed: z.string(),
  /** Why it was left out; empty when it was made. */
  reason: z.string(),
});
export type UpkeepUpgrade = z.infer<typeof upkeepUpgradeSchema>;

/** A newer major version, listed and not made (FR-652). */
export const upkeepMajorSchema = z.object({
  name: z.string(),
  from: z.string(),
  to: z.string(),
  /** The issue the Owner had filed for it. */
  issue: z.number().int().positive().nullable(),
  url: z.string().nullable(),
});
export type UpkeepMajor = z.infer<typeof upkeepMajorSchema>;

export const upkeepLeftOutSchema = z.object({
  name: z.string(),
  reason: z.string(),
});
export type UpkeepLeftOut = z.infer<typeof upkeepLeftOutSchema>;

export const upkeepRunSchema = z.object({
  id: z.string(),
  /** The Monday of its week, `YYYY-MM-DD`. */
  week: z.string(),
  status: z.enum(upkeepRunStatuses),
  issue: z.number().int().positive().nullable(),
  url: z.string().nullable(),
  pullRequest: z.number().int().positive().nullable(),
  upgrades: z.array(upkeepUpgradeSchema.omit({ notes: true })),
  leftOut: z.array(upkeepLeftOutSchema),
  majors: z.array(upkeepMajorSchema),
  /** Why it failed; empty otherwise. */
  reason: z.string(),
  startedAt: z.iso.datetime(),
});
export type UpkeepRun = z.infer<typeof upkeepRunSchema>;

/** `GET /api/floors/:floorId/dependency-upkeep`. */
export const dependencyUpkeepSchema = z.object({
  settings: dependencyUpkeepSettingsSchema,
  nextRunAt: z.iso.datetime().nullable(),
  timeZone: z.string(),
  /** Newest first. */
  runs: z.array(upkeepRunSchema),
});
export type DependencyUpkeepOverview = z.infer<typeof dependencyUpkeepSchema>;

/** `POST …/dependency-upkeep/runs/:runId/majors`: files an issue for one. */
export const fileMajorSchema = z.strictObject({
  name: z.string().min(1).max(214),
});

/** What the coder says of each upgrade, in its closing message (FR-657). */
export const upkeepReportSchema = z.object({
  upgrades: z
    .array(
      z.object({
        name: z.string().max(214),
        made: z.boolean(),
        changed: z.string().default(""),
        fixed: z.string().default(""),
        reason: z.string().default(""),
      }),
    )
    .max(500),
});
export type UpkeepReport = z.infer<typeof upkeepReportSchema>["upgrades"];

export const dependencyUpkeepErrorCodes = {
  /** The repository has no `package.json`. */
  noManifest: "dependency_upkeep_no_manifest",
  /** This week's was made, or an earlier one is still open (FR-650). */
  notNow: "dependency_upkeep_not_now",
  notFound: "dependency_upkeep_not_found",
} as const;
export type DependencyUpkeepErrorCode =
  (typeof dependencyUpkeepErrorCodes)[keyof typeof dependencyUpkeepErrorCodes];
