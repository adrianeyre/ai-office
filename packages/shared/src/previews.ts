import { z } from "zod";

// Previews (Seeing the change PRD, FR-257 to FR-266; ADR 0025): a pull
// request's branch, run in a container of its own for the Owner to use in
// their browser. It is served only under a preview domain, a different
// site from AI Office's own address, through a preview relay.

/** A Floor's Start command (FR-257): empty for no Previews. */
export const previewCommandSchema = z
  .string({ error: "The Start command is a command." })
  .max(4000, { error: "Use at most 4000 characters for a command." });

/** The port the Start command serves on; null until it is set. */
export const previewPortSchema = z
  .number({ error: "The Port is a whole number from 1024 to 65535." })
  .int({ error: "The Port is a whole number from 1024 to 65535." })
  .min(1024, { error: "The Port is a whole number from 1024 to 65535." })
  .max(65_535, { error: "The Port is a whole number from 1024 to 65535." })
  .nullable();

/** How many Previews may run at once until the Owner chooses (FR-260). */
export const defaultPreviewLimit = 1;
export const maxPreviewLimit = 10;

/** What a local install serves Previews under. */
export const localPreviewDomain = "localhost";

/** A domain name, such as `previews.example.net`; its case does not count. */
export const previewDomainSchema = z
  .string({ error: "The preview domain is a domain name." })
  .trim()
  .toLowerCase()
  .max(200, { error: "Use at most 200 characters for the preview domain." })
  .regex(
    /^(localhost|([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?)$/,
    {
      error:
        "The preview domain is a domain name on its own, such as previews.example.net.",
    },
  );

/** The body of `PUT /api/office/previews`. */
export const previewSettingsSchema = z.strictObject({
  /** The domain Previews are served under; null turns them off. */
  domain: previewDomainSchema.nullable(),
  limit: z
    .number({ error: "The limit is a whole number of Previews." })
    .int({ error: "The limit is a whole number of Previews." })
    .min(1, { error: "Allow at least 1 Preview at once." })
    .max(maxPreviewLimit, {
      error: `Allow at most ${String(maxPreviewLimit)} Previews at once.`,
    }),
});
export type PreviewSettings = z.infer<typeof previewSettingsSchema>;

/** The body of `GET /api/office/previews`. */
export const previewSettingsStateSchema = previewSettingsSchema.extend({
  /**
   * The domain in force: the Owner's, or `localhost` on a local install
   * with none set; null while Previews are off.
   */
  effectiveDomain: z.string().nullable(),
});
export type PreviewSettingsState = z.infer<typeof previewSettingsStateSchema>;

export const previewStates = [
  "starting",
  "running",
  "failed",
  "stopped",
] as const;
export type PreviewState = (typeof previewStates)[number];

/** Whether a Preview in this state has a container. */
export const previewIsLive = (state: PreviewState): boolean =>
  state === "starting" || state === "running";

/** Why a Preview stopped (FR-259). */
export const previewStopReasons = [
  "owner",
  "idle",
  "pull_request_closed",
  "ai_office_restarted",
  "exited",
  "settings_changed",
] as const;
export type PreviewStopReason = (typeof previewStopReasons)[number];

/** Each reason, as the Owner reads it. */
export const previewStopReasonText: Readonly<
  Record<PreviewStopReason, string>
> = {
  owner: "you stopped it",
  idle: "nobody used it for 30 minutes",
  pull_request_closed: "its pull request closed",
  ai_office_restarted: "AI Office restarted",
  exited: "its app ended",
  settings_changed: "the preview domain changed",
};

/** Minutes without a request after which a Preview stops (FR-259). */
export const previewIdleMinutes = 30;

/** One pull request's Preview, as the web app sees it. */
export const previewSchema = z.object({
  id: z.string().min(1),
  floorId: z.string().min(1),
  pullRequest: z.number().int().positive(),
  state: z.enum(previewStates),
  /** The commit it runs (FR-264). */
  headSha: z.string().min(1),
  /** The pull request's head now. */
  latestSha: z.string().min(1),
  /** Commits it is behind; null when that cannot be counted. */
  behind: z.number().int().min(0).nullable(),
  /** Why it failed or stopped; empty while it is live. */
  reason: z.string(),
  /** Its recent output, redacted: while it starts and once it failed. */
  output: z.string(),
  startedAt: z.iso.datetime({ offset: true }),
  endedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Preview = z.infer<typeof previewSchema>;

/** Why a Preview cannot be opened at all, for the button to explain. */
export const previewUnavailableReasons = [
  "no_domain",
  "no_start_command",
  "no_sandboxes",
] as const;
export type PreviewUnavailableReason =
  (typeof previewUnavailableReasons)[number];

/** `GET /api/floors/:floorId/pull-requests/:pullRequest/preview`. */
export const previewStatusSchema = z.object({
  /** Null when a Preview can be opened. */
  unavailable: z.enum(previewUnavailableReasons).nullable(),
  /** The pull request's latest Preview; null when it never had one. */
  preview: previewSchema.nullable(),
  /**
   * The commit of the latest Preview the Owner opened; null when they
   * opened none (FR-265).
   */
  openedSha: z.string().nullable(),
});
export type PreviewStatus = z.infer<typeof previewStatusSchema>;

/** `POST …/preview/link`: the address that opens it, once (FR-262). */
export const previewLinkSchema = z.object({ url: z.string().min(1) });
export type PreviewLink = z.infer<typeof previewLinkSchema>;

/** `POST /api/floors/:floorId/preview-suggestion` (FR-257): never saved. */
export const previewSuggestionSchema = z.object({
  command: previewCommandSchema,
  port: previewPortSchema,
  /** What it was read from, or why there is none. */
  note: z.string().max(1000),
});
export type PreviewSuggestion = z.infer<typeof previewSuggestionSchema>;

export const previewErrorCodes = {
  unavailable: "preview_unavailable",
  limitReached: "preview_limit_reached",
  pullRequestClosed: "preview_pull_request_closed",
  notRunning: "preview_not_running",
  sameSite: "preview_domain_same_site",
  noSuggestion: "preview_no_suggestion",
} as const;

/** The page that starts a Preview and goes on to it. */
export const previewPagePath = (floorId: string, pullRequest: number): string =>
  `/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}/preview`;

/** A commit, as pages show it. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/**
 * What to say beside **Approve and merge** (FR-265): the Owner opened a
 * Preview of this pull request, but not of the commit about to merge; null
 * when there is nothing to say.
 */
export function previewApprovalWarning(
  openedSha: string | null,
  mergingSha: string | null,
): string | null {
  if (openedSha === null || mergingSha === null || openedSha === mergingSha) {
    return null;
  }
  return `You previewed ${shortSha(openedSha)}, not ${shortSha(mergingSha)}, the commit about to merge.`;
}
