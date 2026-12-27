import { z } from "zod";

// Migration Campaigns (Migration Campaigns PRD, FR-561 to FR-573): one
// large change made as many small pull requests, one after another,
// following a sample the Owner merged. The server, the web app and the
// orchestrator share these.

/** The label on each issue a Campaign files. */
export const campaignLabel = {
  name: "campaign",
  color: "5319e7",
  description: "Filed by AI Office: one group of a Campaign",
} as const;

export const defaultCampaignGroupSize = 10;
export const maxCampaignGroupSize = 25;
/** The most files the sample changes (FR-564). */
export const maxSampleFiles = 5;
/** The most Places one Campaign has. */
export const maxCampaignPlaces = 5000;
/** How many groups failing in a row stop a Campaign (FR-567). */
export const campaignFailuresToStop = 2;

/** A Floor's Campaigns page; with an id, that Campaign's board. */
export const floorCampaignsPath = (floorId: string, id?: number): string =>
  `/floors/${encodeURIComponent(floorId)}/campaigns${id === undefined ? "" : `?campaign=${String(id)}`}`;

// eslint-disable-next-line no-control-regex -- control characters are refused
const oneLine = /^[^\u0000-\u001f\u007f]*$/;

/** What is searched for (FR-562): an extended regular expression. */
export const campaignPatternSchema = z
  .string({ error: "Give a search pattern." })
  .min(1, { error: "Give a search pattern." })
  .max(500, { error: "Use at most 500 characters for the pattern." })
  .regex(oneLine, { error: "Give the pattern on one line." })
  .refine((pattern) => pattern.trim() !== "", {
    error: "Give a search pattern.",
  });

/** Which files are searched, such as `src/**`; `!` in front leaves out. */
export const campaignGlobsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, { error: "Leave no file glob empty." })
      .max(200, { error: "Use at most 200 characters for a file glob." })
      .regex(oneLine, { error: "Give each file glob on one line." })
      .refine((glob) => glob !== "!", { error: "Leave no file glob empty." }),
  )
  .max(20, { error: "Give at most 20 file globs." });

const instructions = z
  .string({ error: "Say what to change." })
  .trim()
  .min(1, { error: "Say what to change." })
  .max(8000, { error: "Use at most 8,000 characters for the instructions." });
const groupSize = z
  .number({ error: "Give the group size as a whole number." })
  .int({ error: "Give the group size as a whole number." })
  .min(1, { error: "A group has at least 1 file." })
  .max(maxCampaignGroupSize, {
    error: `A group has at most ${String(maxCampaignGroupSize)} files.`,
  });

/** `POST /api/floors/:floorId/campaigns` (FR-561). */
export const campaignInputSchema = z.strictObject({
  name: z
    .string({ error: "Give the Campaign a name." })
    .trim()
    .min(1, { error: "Give the Campaign a name." })
    .max(100, { error: "Use at most 100 characters for the name." })
    .regex(oneLine, { error: "Give the name on one line." }),
  instructions,
  pattern: campaignPatternSchema,
  globs: campaignGlobsSchema.default([]),
  groupSize: groupSize.default(defaultCampaignGroupSize),
});
export type CampaignInput = z.infer<typeof campaignInputSchema>;

/** `PATCH …/campaigns/:id`: while it waits for the Owner. */
export const campaignUpdateSchema = z
  .strictObject({ instructions, groupSize })
  .partial()
  .refine((update) => Object.keys(update).length > 0, {
    error: "Change at least one thing.",
  });
export type CampaignUpdate = z.infer<typeof campaignUpdateSchema>;

/** `POST …/campaigns/:id/confirm`: the Places the Owner leaves out. */
export const confirmCampaignSchema = z.strictObject({
  leaveOut: z.array(z.string().min(1)).max(maxCampaignPlaces).default([]),
});

/** `POST …/campaigns/propose`: the Manager proposes a pattern (FR-563). */
export const proposeCampaignSchema = z.strictObject({ words: instructions });
export const campaignProposalSchema = z.object({
  pattern: campaignPatternSchema,
  globs: campaignGlobsSchema.default([]),
});
export type CampaignProposal = z.infer<typeof campaignProposalSchema>;

/**
 * Where a Campaign is: `confirming` its Places; `running`, its sample
 * first; `paused` by the Owner; `stopped` as two groups in a row failed;
 * `finished` with nothing left; `ended` by the Owner.
 */
export const campaignStatuses = [
  "confirming",
  "running",
  "paused",
  "stopped",
  "finished",
  "ended",
] as const;
export type CampaignStatus = (typeof campaignStatuses)[number];

/**
 * Where a Place is: `left`; `under_way` in a group; `done`; `left_out` by
 * the Owner; or `still_matches` after its group merged (FR-570).
 */
export const placeStates = [
  "left",
  "under_way",
  "done",
  "left_out",
  "still_matches",
] as const;
export type PlaceState = (typeof placeStates)[number];

/**
 * Where a group is: `filing` its issue; `working`; `merged`, waiting for
 * the default branch's checks; `done`; `failed`.
 */
export const campaignGroupStatuses = [
  "filing",
  "working",
  "merged",
  "done",
  "failed",
] as const;
export type CampaignGroupStatus = (typeof campaignGroupStatuses)[number];

export const campaignPlaceSchema = z.object({
  path: z.string(),
  state: z.enum(placeStates),
  /** The group it is, or was last, in. */
  group: z.number().int().positive().nullable(),
});
export type CampaignPlace = z.infer<typeof campaignPlaceSchema>;

export const campaignGroupSchema = z.object({
  /** 1 for the first. */
  number: z.number().int().positive(),
  sample: z.boolean(),
  status: z.enum(campaignGroupStatuses),
  files: z.array(z.string()),
  issue: z.number().int().positive().nullable(),
  url: z.string().nullable(),
  pullRequest: z
    .object({ number: z.number().int().positive(), url: z.string() })
    .nullable(),
  /** Why it failed; empty otherwise. */
  reason: z.string(),
});
export type CampaignGroup = z.infer<typeof campaignGroupSchema>;

export const campaignSummarySchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.enum(campaignStatuses),
  /** What it waits for, or why it stopped; empty otherwise. */
  waiting: z.string(),
  counts: z.record(z.enum(placeStates), z.number().int().min(0)),
  createdAt: z.iso.datetime(),
});
export type CampaignSummary = z.infer<typeof campaignSummarySchema>;

/** `GET …/campaigns/:id`: its board (FR-571). */
export const campaignSchema = campaignSummarySchema.extend({
  instructions: z.string(),
  pattern: z.string(),
  globs: z.array(z.string()),
  groupSize: z.number().int(),
  sampleApproved: z.boolean(),
  places: z.array(campaignPlaceSchema),
  groups: z.array(campaignGroupSchema),
});
export type Campaign = z.infer<typeof campaignSchema>;

/** `GET /api/floors/:floorId/campaigns`, newest first. */
export const campaignListSchema = z.object({
  campaigns: z.array(campaignSummarySchema),
});

export const campaignErrorCodes = {
  notFound: "campaign_not_found",
  /** The pattern cannot be read, took too long, or found nothing. */
  search: "campaign_search",
  /** Not from where it is, or another one runs on the Floor. */
  notNow: "campaign_not_now",
  /** The Manager proposed nothing usable. */
  proposal: "campaign_proposal",
} as const;
export type CampaignErrorCode =
  (typeof campaignErrorCodes)[keyof typeof campaignErrorCodes];
