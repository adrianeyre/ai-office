import { z } from "zod";

// Visual Evidence (Seeing the change PRD, FR-250 to FR-256): the screens a
// pull request changes, as QA captured them on its base and on its head,
// at two widths. AI Office takes the images out of the sandbox, checks
// them by content and keeps them behind the Owner's sign-in; nothing is
// committed. It never decides whether a pull request passes.

/** The widths each screen is captured at, in CSS pixels (FR-251). */
export const evidenceWidths = [1280, 390] as const;
export type EvidenceWidth = (typeof evidenceWidths)[number];

/** Which commit a screenshot shows: the base, or the head. */
export const evidenceSides = ["before", "after"] as const;
export type EvidenceSide = (typeof evidenceSides)[number];

/** Who took a screenshot. */
export const evidenceTakers = ["qa", "designer"] as const;
export type EvidenceTaker = (typeof evidenceTakers)[number];

/** The image types taken out of a sandbox (FR-254), checked by content. */
export const evidenceMediaTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
export type EvidenceMediaType = (typeof evidenceMediaTypes)[number];

/** The most screens one round captures (FR-251). */
export const maxEvidenceScreens = 20;
/** The most images one round keeps: each screen, both sides, both widths. */
export const maxEvidenceImages =
  maxEvidenceScreens * evidenceSides.length * evidenceWidths.length;
/** The largest one image may be. */
export const maxEvidenceImageBytes = 4 * 1024 * 1024;
/** The most one round's images take together. */
export const maxEvidenceTotalBytes = 60 * 1024 * 1024;
/** The longest name a screen has. */
export const maxEvidenceScreenName = 100;
/** The longest reason the evidence gives. */
export const maxEvidenceReason = 1000;

/**
 * How a round's capture went: screenshots were taken, the change has no
 * screens, or there are none and the reason says why (FR-252).
 */
export const evidenceOutcomes = ["captured", "no_screens", "failed"] as const;
export type EvidenceOutcome = (typeof evidenceOutcomes)[number];

/** One screenshot, without its bytes. */
export const evidenceImageSchema = z.object({
  id: z.string().min(1),
  /** The screen, as its Agent names it. */
  screen: z.string().min(1),
  side: z.enum(evidenceSides),
  width: z.union([z.literal(evidenceWidths[0]), z.literal(evidenceWidths[1])]),
  /** The commit it shows. */
  sha: z.string().min(1),
  takenBy: z.enum(evidenceTakers),
  /**
   * The pull request's head when it was taken; it is out of date once the
   * head has moved on (FR-253).
   */
  headSha: z.string().min(1),
});
export type EvidenceImage = z.infer<typeof evidenceImageSchema>;

/** A screen that could not be captured, and why (FR-252). */
export const evidenceProblemSchema = z.object({
  screen: z.string().min(1),
  reason: z.string().min(1),
});
export type EvidenceProblem = z.infer<typeof evidenceProblemSchema>;

/** An issue's Visual Evidence: its latest round of QA's. */
export const visualEvidenceSchema = z.object({
  issue: z.number().int().positive(),
  pullRequest: z.number().int().positive(),
  outcome: z.enum(evidenceOutcomes),
  /** Why there are no screenshots; empty when there are. */
  reason: z.string(),
  headSha: z.string().min(1),
  images: z.array(evidenceImageSchema),
  problems: z.array(evidenceProblemSchema),
  createdAt: z.iso.datetime({ offset: true }),
});
export type VisualEvidence = z.infer<typeof visualEvidenceSchema>;

/** `GET /api/floors/:floorId/pull-requests/:pullRequest/evidence`. */
export const pullRequestEvidenceSchema = z.object({
  pullRequest: z
    .object({
      number: z.number().int().positive(),
      title: z.string(),
      url: z.string(),
      open: z.boolean(),
      /** Its head now, which each screenshot is held against. */
      headSha: z.string(),
    })
    .nullable(),
  /** One for each of the pull request's issues that QA has checked. */
  evidence: z.array(visualEvidenceSchema),
});
export type PullRequestEvidence = z.infer<typeof pullRequestEvidenceSchema>;

export const evidenceErrorCodes = {
  imageNotFound: "evidence_image_not_found",
} as const;

/** AI Office's own page about a pull request: its evidence and Preview. */
export const pullRequestPath = (floorId: string, pullRequest: number): string =>
  `/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}`;

/** What the evidence says when there are no screenshots. */
export function evidenceSummary(
  evidence: Pick<VisualEvidence, "outcome" | "reason">,
): string {
  switch (evidence.outcome) {
    case "captured":
      return "";
    case "no_screens":
      return "No screenshots: this change has no screens.";
    case "failed":
      return `No screenshots: ${evidence.reason}`;
  }
}

/** A screen at one width: before the change and after it. */
export interface EvidencePair {
  readonly screen: string;
  readonly width: EvidenceWidth;
  /** Null for a new screen. */
  readonly before: EvidenceImage | null;
  readonly after: EvidenceImage | null;
}

/** The images as pairs, by screen in the order taken, widest first. */
export function evidencePairs(
  images: readonly EvidenceImage[],
): readonly EvidencePair[] {
  const pairs: EvidencePair[] = [];
  for (const screen of new Set(images.map((image) => image.screen))) {
    for (const width of evidenceWidths) {
      const of = (side: EvidenceSide): EvidenceImage | null =>
        images.find(
          (image) =>
            image.screen === screen &&
            image.width === width &&
            image.side === side,
        ) ?? null;
      const before = of("before");
      const after = of("after");
      if (before !== null || after !== null) {
        pairs.push({ screen, width, before, after });
      }
    }
  }
  return pairs;
}

/**
 * Where a sandbox that takes screenshots saves them, with a manifest: the
 * one mount it may write to besides its clone, so none can be committed.
 */
export const sandboxScreenshotsDirectory = "/home/agent/.ai-office/screenshots";

/** Where a designer's sandbox has QA's screenshots, read-only (FR-253). */
export const sandboxQaScreenshotsDirectory =
  "/home/agent/.ai-office/qa-screenshots";
