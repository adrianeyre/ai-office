import { z } from "zod";

// Releases (Releases PRD, FR-380 to FR-393): the Owner types "release" in a
// Floor's Manager chat, AI Office proposes a version and notes from the
// pull requests merged since the last release, in plain code, and once the
// Owner approves it tags the commit it showed and publishes a GitHub
// release. The server, the web app and the orchestrator share these.

/** The longest notes GitHub takes for a release. */
export const maxReleaseNotesLength = 125_000;

/** A version's parts, and whether it is written `v1.2.3` or `1.2.3`. */
export interface ReleaseVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prefix: "" | "v";
}

const number = "(0|[1-9]\\d{0,8})";
const versionPattern = new RegExp(`^(v?)${number}\\.${number}\\.${number}$`);

/**
 * `v1.2.3` or `1.2.3`, read; undefined for anything else, a pre-release
 * such as `1.2.3-rc.1` included, which AI Office does not make.
 */
export function parseReleaseVersion(text: string): ReleaseVersion | undefined {
  const match = versionPattern.exec(text);
  return match === null
    ? undefined
    : {
        major: Number(match[2]),
        minor: Number(match[3]),
        patch: Number(match[4]),
        prefix: match[1] === "v" ? "v" : "",
      };
}

export const releaseVersionText = (version: ReleaseVersion): string =>
  `${version.prefix}${String(version.major)}.${String(version.minor)}.${String(version.patch)}`;

/**
 * The tag for the version the Owner gave: in the last release's form
 * (FR-384), whichever way it was typed; as typed for a first release.
 */
export function releaseTag(typed: string, last: string | null): string {
  const version = parseReleaseVersion(typed.trim());
  const form = last === null ? undefined : parseReleaseVersion(last);
  return version === undefined
    ? typed.trim()
    : releaseVersionText({ ...version, prefix: (form ?? version).prefix });
}

/** What the checks on the proposed commit say (FR-388). */
export const releaseChecksSchema = z.object({
  state: z.enum([
    "passed",
    "failed",
    "pending",
    /** The commit has none, so it may be released. */
    "none",
    /** GitHub could not be asked just now; approving asks again. */
    "unknown",
  ]),
  /** Those that failed or are still running, each in words. */
  problems: z.array(
    z.object({
      name: z.string(),
      /** "failed", "timed out", "is still running"… */
      outcome: z.string(),
      url: z.string().nullable(),
    }),
  ),
  /**
   * Whether commit statuses could be read too: a GitHub App is not given
   * them, so CI that reports only a commit status is not seen.
   */
  statusesRead: z.boolean(),
});
export type ReleaseChecks = z.infer<typeof releaseChecksSchema>;

/** A Floor's open release proposal, as the Manager chat shows it. */
export const releaseProposalSchema = z.object({
  id: z.number().int().positive(),
  /** `owner/name`. */
  repository: z.string(),
  /**
   * `open` until the Owner approves it; then `publishing` until GitHub has
   * its release, and still so when AI Office stopped or GitHub failed on
   * the way: approving it again finishes the same release (FR-391).
   */
  state: z.enum(["open", "publishing"]),
  /** The tag it proposes, such as `v1.5.0`. */
  version: z.string(),
  /** The last release's tag; null for a first release. */
  lastVersion: z.string().nullable(),
  /** The commit it was proposed from, which the tag goes on (FR-390). */
  commitSha: z.string(),
  /** The default branch, whose latest commit that was. */
  branch: z.string(),
  notes: z.string(),
  /** How many pull requests it covers (FR-385). */
  pullRequests: z.number().int().positive(),
  /** The workflows that run when its tag is pushed (FR-387). */
  workflows: z.array(z.string()),
  checks: releaseChecksSchema,
  createdAt: z.iso.datetime({ offset: true }),
});
export type ReleaseProposal = z.infer<typeof releaseProposalSchema>;

/** `GET /api/floors/:floorId/release`; null when none is open. */
export const releaseResponseSchema = z.object({
  proposal: releaseProposalSchema.nullable(),
});
export type ReleaseResponse = z.infer<typeof releaseResponseSchema>;

/** `POST /api/floors/:floorId/release/:id/approve` (FR-386, FR-388). */
export const releaseApprovalSchema = z.strictObject({
  version: z
    .string()
    .trim()
    .refine((text) => parseReleaseVersion(text) !== undefined, {
      error:
        "Give the version as three numbers, such as v1.5.0 or 1.5.0. AI Office does not make pre-releases.",
    }),
  notes: z.string().max(maxReleaseNotesLength, {
    error: `Notes are at most ${maxReleaseNotesLength.toLocaleString("en-GB")} characters.`,
  }),
  /** Released though a check failed or is still running. */
  releaseAnyway: z.boolean(),
});
export type ReleaseApproval = z.infer<typeof releaseApprovalSchema>;

/** What approving answers: the release published. */
export const publishedReleaseSchema = z.object({
  version: z.string(),
  url: z.string(),
});
export type PublishedRelease = z.infer<typeof publishedReleaseSchema>;

export const releaseErrorCodes = {
  /** The Floor has no such proposal. */
  notFound: "release_not_found",
  /** It was replaced by a newer one, or discarded. */
  closed: "release_closed",
  /** A tag of that version exists already. */
  versionTaken: "release_version_taken",
  /** A check failed or is still running, and Release anyway is not ticked. */
  checksFailing: "release_checks_failing",
  /** GitHub does not let the App, or access token, tag or publish. */
  permissionMissing: "release_permission_missing",
  /** GitHub refused, or could not be reached. */
  githubFailed: "release_github_failed",
} as const;
export type ReleaseErrorCode =
  (typeof releaseErrorCodes)[keyof typeof releaseErrorCodes];
