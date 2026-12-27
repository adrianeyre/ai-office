import { z } from "zod";

// Flaky Test Quarantine (its own PRD; ADR 0037): tests that both passed and
// failed on one commit, and those the Owner let stop blocking merges for a
// while. The server and the web app share these.

/** The evidence a quarantine is proposed on (FR-539). */
export const flakyCommits = 2;
export const flakyDays = 14;
/** How long one lasts unless its fix merges first (FR-543). */
export const quarantineDays = 14;

/** The most CI checks a Floor names as its tests (FR-537). */
export const maxFlakyChecks = 20;
export const flakyChecksSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, { error: "Name a check as GitHub shows it, such as test." })
      .max(300, { error: "Use at most 300 characters for a check." })
      .regex(/^[^\n\r]+$/, { error: "A check's name is one line." }),
  )
  .max(maxFlakyChecks, {
    error: `Name at most ${String(maxFlakyChecks)} test checks.`,
  })
  .refine((names) => new Set(names).size === names.length, {
    error: "Name each test check once.",
  });

export const flakyTestStates = [
  /** Seen, but not on enough commits yet. */
  "suspected",
  /** Waiting for the Owner; it still blocks. */
  "proposed",
  "quarantined",
  /** The quarantine is over; it blocks again. */
  "ended",
  /** The Owner said no; it still blocks. */
  "declined",
] as const;
export type FlakyTestState = (typeof flakyTestStates)[number];

export const quarantineEndReasons = ["expired", "fix_merged", "owner"] as const;
export type QuarantineEndReason = (typeof quarantineEndReasons)[number];
export const quarantineEndTexts: Record<QuarantineEndReason, string> = {
  expired: `its ${String(quarantineDays)} days are over`,
  fix_merged: "its issue was closed",
  owner: "you ended it",
};

export const flakyEvidenceSchema = z.object({
  sha: z.string().min(1),
  /** The runs it failed and passed in. */
  failedUrl: z.url(),
  passedUrl: z.url(),
  seenAt: z.iso.datetime({ offset: true }),
});
export type FlakyEvidence = z.infer<typeof flakyEvidenceSchema>;

export const flakyTestSchema = z.object({
  id: z.string().min(1),
  /** The test as its runner names it: its file and its full name. */
  name: z.string().min(1).max(1000),
  state: z.enum(flakyTestStates),
  /** Newest first. */
  evidence: z.array(flakyEvidenceSchema),
  /** The issue filed to fix it. */
  issue: z
    .object({ number: z.number().int().positive(), url: z.url() })
    .nullable(),
  quarantinedAt: z.iso.datetime({ offset: true }).nullable(),
  endsAt: z.iso.datetime({ offset: true }).nullable(),
  endReason: z.enum(quarantineEndReasons).nullable(),
});
export type FlakyTest = z.infer<typeof flakyTestSchema>;

/** How reading the Floor's test reports last went (FR-538). */
export const flakyReadStatuses = [
  "not_read",
  "working",
  "no_reports",
  "not_permitted",
  "failed",
] as const;
export type FlakyReadStatus = (typeof flakyReadStatuses)[number];

/** The body of `GET /api/floors/:floorId/flaky-tests`. */
export const flakyTestsSchema = z.object({
  read: z.enum(flakyReadStatuses),
  tests: z.array(flakyTestSchema),
});
export type FlakyTests = z.infer<typeof flakyTestsSchema>;

export const flakyTestErrorCodes = {
  notFound: "flaky_test_not_found",
  /** It is not waiting for the Owner, or not quarantined. */
  wrongState: "flaky_test_wrong_state",
} as const;

/** The Owner's choices on a flaky test's Notice (FR-541). */
export const flakyTestActions = {
  quarantine: "quarantine_flaky_test",
  keepBlocking: "keep_flaky_test_blocking",
} as const;
