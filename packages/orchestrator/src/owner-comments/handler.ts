import type { Issue } from "@ai-office/github";
import type {
  OwnerCommentAction,
  OwnerCommentKind,
  PipelineStage,
} from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";

// What an Owner Comment does (Steering work in flight PRD, FR-183 to
// FR-186; ADR 0022) depends on where its issue is. `owner-comments.ts`
// recognises one, once, and hands it here with where its issue is; the
// handler decides what it does and answers what it did, which the
// `owner.comment` event records. `routeOwnerComments` picks a handler by
// the issue's place:
// - waiting on triage's questions: the Owner's answer (FR-183);
// - at `needs-work`, `needs-review`, `needs-qa`, `needs-docs` or
//   `needs-human`: sent back to the coder (FR-184, FR-185);
// - at `ready-to-merge`, merged or closed: nothing to send back (FR-186).
// Until those are built, each place only records the comment.

/**
 * Where the issue an Owner Comment steers is, as its labels and triage say
 * when the comment is acted on: a pipeline stage; `triage`, waiting out of
 * the pipeline for the Owner's answers to triage's questions; or `merged`
 * or `closed`, out of it.
 */
export type OwnerCommentStage = PipelineStage | "triage" | "merged" | "closed";

/** An Owner Comment, with its text as created. */
export interface OwnerComment {
  readonly kind: OwnerCommentKind;
  /** GitHub's id for it, within its kind. */
  readonly id: number;
  /** GitHub's global id, for its GraphQL API. */
  readonly nodeId: string;
  /** The pull request it was written on, when it was on one. */
  readonly pullRequest?: number;
  /** The Owner's login, as GitHub reports the comment's author. */
  readonly author: string;
  /** Its whole text as created, `@ai-office` and all. */
  readonly body: string;
  /** What the Owner asked: the text after `@ai-office`, trimmed. */
  readonly text: string;
  readonly createdAt: string;
  readonly htmlUrl: string;
  /** An inline review comment's file. */
  readonly path?: string;
  /** An inline review comment's line, in the new version of the file. */
  readonly line?: number;
}

/** What a handler is told of an Owner Comment it is to act on. */
export interface OwnerCommentContext {
  readonly floor: FloorRecord;
  /** The issue it steers, as GitHub has it now. */
  readonly issue: Issue;
  /** Where that issue is. */
  readonly stage: OwnerCommentStage;
  readonly comment: OwnerComment;
  /** What saw it first: a webhook delivery, or intake's poll. */
  readonly seenBy: "webhook" | "poll";
}

/** What a handler did with an Owner Comment. */
export interface OwnerCommentOutcome {
  /** For the `owner.comment` event. */
  readonly action: Exclude<OwnerCommentAction, "failed">;
  /**
   * A comment the App posts in reply on the issue or pull request it was
   * written on, such as "Nothing to send back: #14 is ready to merge".
   */
  readonly reply?: string;
}

/**
 * Acts on an Owner Comment, once: it has been claimed and 👀 given before
 * it is called. A throw is recorded as `failed`; the comment is not acted
 * on again.
 */
export type OwnerCommentHandler = (
  context: OwnerCommentContext,
) => Promise<OwnerCommentOutcome>;

/** Records the comment and does nothing else. */
export const recordOwnerComment: OwnerCommentHandler = () =>
  Promise.resolve({ action: "recorded" });

/** Where an issue is in flight: an Owner Comment there sends it back. */
export const inFlightStages: readonly OwnerCommentStage[] = [
  "needs-work",
  "needs-review",
  "needs-qa",
  "needs-docs",
  "needs-human",
];

/** Where an issue has passed its pipeline or left it: nothing to steer. */
export const settledStages: readonly OwnerCommentStage[] = [
  "ready-to-merge",
  "merged",
  "closed",
];

/**
 * A handler for each place an issue can be, each `recordOwnerComment`
 * unless given: `atTriage` for an issue waiting on triage's questions,
 * `inFlight` for one at `needs-work` to `needs-human`, `settled` for one
 * ready to merge, merged or closed.
 */
export function routeOwnerComments(
  routes: {
    readonly atTriage?: OwnerCommentHandler;
    readonly inFlight?: OwnerCommentHandler;
    readonly settled?: OwnerCommentHandler;
  } = {},
): OwnerCommentHandler {
  return (context) => {
    const handler =
      context.stage === "triage"
        ? routes.atTriage
        : inFlightStages.includes(context.stage)
          ? routes.inFlight
          : routes.settled;
    return (handler ?? recordOwnerComment)(context);
  };
}
