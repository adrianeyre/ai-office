import type { EventBus } from "@ai-office/events";
import {
  createRedactor,
  evidenceSummary,
  evidenceWidths,
  pullRequestPath,
  type EvidenceTaker,
  type Redactor,
} from "@ai-office/shared";

import { runGit } from "../git/command.ts";
import type { SandboxRun } from "../sandbox/runner.ts";
import { collectEvidence, type CollectedEvidence } from "./collect.ts";
import type { GivenScreenshot } from "./prompt.ts";
import type { NewVisualEvidence, VisualEvidenceStore } from "./store.ts";

// Visual Evidence (Seeing the change PRD, FR-250 to FR-256): takes what QA,
// or a designer, captured out of its sandbox's directory, keeps it, and
// words the part of the pull request comment that links to it. It never
// blocks a pull request: whatever goes wrong here is reported, and the
// round carries on without it.

/** A run whose screenshots are to be kept. */
export interface EvidenceRun {
  readonly floorId: string;
  readonly issue: number;
  readonly pullRequest: number;
  readonly agentId: string;
  readonly takenBy: EvidenceTaker;
  readonly run: Pick<SandboxRun, "workspace" | "branch" | "screenshots">;
  readonly defaultBranch: string;
  /** Where the issue's own work begins on a shared branch, if it is one. */
  readonly since: string | null;
  /** The pull request's head now, with what the run pushed. */
  readonly headSha: string;
}

/** A screenshot to mount in a designer's sandbox. */
export interface ScreenshotFile extends GivenScreenshot {
  readonly content: Buffer;
}

export interface VisualEvidenceKeeper {
  /**
   * Keeps what the run captured; its section of the comment on the pull
   * request, or none when there is nothing to say or it went wrong.
   */
  keep(run: EvidenceRun): Promise<readonly string[]>;
  /** The issue's screenshots, for its designer's sandbox (FR-253). */
  screenshots(
    floorId: string,
    issue: number,
  ): Promise<readonly ScreenshotFile[]>;
}

export interface VisualEvidenceOptions {
  readonly store: VisualEvidenceStore;
  readonly events: EventBus;
  /** AI Office's own address, which the comment links to. */
  readonly officeUrl: string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told of evidence that could not be kept. */
  readonly onError?: (error: unknown) => void;
}

/** What the comment says needs the Owner's sign-in (FR-255). */
const signIn = "Seeing them needs the Owner's sign-in to AI Office.";

const counted = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** The comment's section: a link, never an image (FR-255). */
export function evidenceCommentLines(
  evidence: Pick<CollectedEvidence, "outcome" | "reason" | "problems"> & {
    readonly images: readonly { readonly screen: string }[];
  },
  link: string,
): readonly string[] {
  if (evidence.outcome !== "captured") {
    return ["", "### Screenshots", "", evidenceSummary(evidence)];
  }
  const screens = new Set(evidence.images.map(({ screen }) => screen)).size;
  return [
    "",
    "### Screenshots",
    "",
    `${counted(screens, "screen", "screens")}, before and after the change, at ${evidenceWidths.map((width) => `${String(width)} px`).join(" and ")}: [see them in AI Office](${link}). ${signIn}`,
    ...(evidence.problems.length === 0
      ? []
      : [
          "",
          `${counted(evidence.problems.length, "note", "notes")} on what could not be captured ${evidence.problems.length === 1 ? "is" : "are"} there too.`,
        ]),
  ];
}

/** A file name for a screenshot, from its place in the evidence. */
const extensions = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;

export function createVisualEvidence(
  options: VisualEvidenceOptions,
): VisualEvidenceKeeper {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** The commit "before" shows: where the issue's own work began. */
  const baseSha = async (run: EvidenceRun): Promise<string> =>
    run.since ??
    (await runGit(
      "find the pull request's base",
      [
        "merge-base",
        `refs/heads/${run.defaultBranch}`,
        `refs/heads/${run.run.branch}`,
      ],
      { cwd: run.run.workspace },
    ));

  return {
    async keep(run) {
      try {
        if (run.run.screenshots === undefined) {
          return [];
        }
        const found = await collectEvidence(run.run.screenshots);
        const designer = run.takenBy === "designer";
        if (designer && found.images.length === 0) {
          // It took none: QA's stand as they are.
          return [];
        }
        const before = await baseSha(run);
        const evidence: NewVisualEvidence = {
          floorId: run.floorId,
          issue: run.issue,
          pullRequest: run.pullRequest,
          outcome: found.outcome,
          reason: redactor.redactText(found.reason),
          headSha: run.headSha,
          problems: found.problems.map(({ screen, reason }) => ({
            screen: redactor.redactText(screen),
            reason: redactor.redactText(reason),
          })),
          images: found.images.map((image) => ({
            screen: redactor.redactText(image.screen),
            side: image.side,
            width: image.width,
            sha: image.side === "before" ? before : run.headSha,
            headSha: run.headSha,
            takenBy: run.takenBy,
            mediaType: image.mediaType,
            content: image.content,
          })),
          createdAt: now(),
        };
        await (designer ? store.add(evidence) : store.replace(evidence));
        await events.publish({
          type: "visual_evidence.captured",
          version: 1,
          floorId: run.floorId,
          agentId: run.agentId,
          issue: run.issue,
          pullRequest: run.pullRequest,
          outcome: evidence.outcome,
          screens: new Set(evidence.images.map(({ screen }) => screen)).size,
        });
        return evidenceCommentLines(
          evidence,
          new URL(
            pullRequestPath(run.floorId, run.pullRequest),
            options.officeUrl,
          ).href,
        );
      } catch (error) {
        options.onError?.(error);
        return [];
      }
    },

    async screenshots(floorId, issue) {
      try {
        const images = await store.images(floorId, issue);
        return images.map((image, index) => ({
          // Its place, never a name an Agent chose.
          file: `${String(index + 1).padStart(2, "0")}-${image.side}-${String(image.width)}.${extensions[image.mediaType]}`,
          screen: image.screen,
          side: image.side,
          width: image.width,
          content: image.content,
        }));
      } catch (error) {
        options.onError?.(error);
        return [];
      }
    },
  };
}
