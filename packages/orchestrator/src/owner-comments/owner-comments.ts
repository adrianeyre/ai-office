import type { EventBus } from "@ai-office/events";
import type {
  GitHubApp,
  Issue,
  LabelEvent,
  RepositoryClient,
  WebhookComment,
} from "@ai-office/github";
import {
  causeIn,
  createRedactor,
  intakeLabel,
  isOwnerNoteFromAiOffice,
  isPipelineStage,
  maxOwnerCommentEventText,
  officeBranchOf,
  ownerCommentText,
  productionErrorLabel,
  type IntakeSettings,
  type OwnerCommentAction,
  type OwnerCommentKind,
  type Redactor,
} from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import { positionOf } from "../pipeline/pipeline.ts";
import {
  recordOwnerComment,
  type OwnerComment,
  type OwnerCommentContext,
  type OwnerCommentHandler,
  type OwnerCommentStage,
} from "./handler.ts";
import type { OwnerCommentStore } from "./store.ts";

// Owner Comments (Steering work in flight PRD, FR-181, FR-182, FR-187; ADR
// 0022): the Owner steers work in flight from GitHub with a comment that
// starts `@ai-office`. A comment on a Floor's issue, or on its pull
// request, as a review's body or an inline review comment, is an Owner
// Comment when
// - GitHub reports its author as the Owner login, as intake checks an
//   issue's (collaborators, and the App itself, never count);
// - its text as created starts with `@ai-office`, in any case, after any
//   whitespace, and is not the App's record of a note the Owner sent from
//   AI Office (FR-189), headed "From the Owner, via AI Office:", whoever
//   GitHub says wrote it;
// - its issue is in the pipeline, or waits on triage's questions; and
// - it was created after the issue entered the pipeline: after the first
//   stage label of its current stay in it, by GitHub's label events, or
//   after triage asked its questions.
// Only the text as created counts, and only its creation triggers anything
// (ADR 0022): anyone with write access can edit another's comment. A
// webhook's `created` (or a review's `submitted`) delivery carries the text
// as created, signed by GitHub; edits and deletions start nothing. Intake's
// poll lists, on each Floor, the comments and reviews on every issue and
// pull request in the pipeline written since its last run, and takes only
// those created since then, so an edit to an older comment never counts.
// One edited since it was created is read as created from GitHub's edit
// history; when GitHub no longer has that text, it is ignored, never read
// as it stands.
//
// Each is acted on once, by its kind and GitHub's id, whether a webhook,
// the poll or both saw it: the claim is kept in the database. The App
// reacts 👀, the handler decides what the comment does by where its issue
// is (`handler.ts`), and an `owner.comment` event records it.

/** What the poll asks for overlaps the last by this much, for clocks that differ. */
export const pollOverlapMs = 60_000;

/** Why a comment was not acted on. */
export type OwnerCommentIgnored =
  /** Its author is not the Owner login. */
  | "not_owner"
  /** Its text as created does not start with `@ai-office`. */
  | "no_prefix"
  /** GitHub no longer has its text as created. */
  | "text_unknown"
  /**
   * It is the App's record of a note the Owner sent from AI Office
   * (FR-189), which was acted on there.
   */
  | "from_ai_office"
  /** Its issue is not in the pipeline, nor waiting on triage. */
  | "not_in_pipeline"
  /** It was created before its issue entered the pipeline. */
  | "before_pipeline"
  /** It was acted on already. */
  | "repeated";

export type OwnerCommentResult =
  | { readonly status: "ignored"; readonly reason: OwnerCommentIgnored }
  | {
      readonly status: "acted";
      readonly issue: number;
      readonly action: OwnerCommentAction;
    };

/** What one poll of a Floor's comments did. */
export interface OwnerCommentsReport {
  /** The comments acted on, by kind and id. */
  readonly acted: readonly {
    readonly kind: OwnerCommentKind;
    readonly id: number;
    readonly issue: number;
  }[];
  /** Issues or pull requests whose comments could not be read. */
  readonly failed: readonly {
    readonly issue?: number;
    readonly error: unknown;
  }[];
}

export interface OwnerComments {
  /**
   * A comment a signed webhook delivery on the Floor's repository says was
   * written, with its text as created. Never rejects: a failure goes to
   * `onError`.
   */
  received(
    floor: FloorRecord,
    comment: WebhookComment,
  ): Promise<OwnerCommentResult | undefined>;
  /**
   * Reads the comments, reviews and inline review comments written on the
   * Floor's issues and pull requests in the pipeline since its last poll,
   * and acts on its Owner Comments: what intake's poll does for each Floor.
   * The next asks from when this one began, unless something failed.
   */
  poll(floor: FloorRecord): Promise<OwnerCommentsReport>;
}

export interface OwnerCommentsOptions {
  readonly github: GitHubApp;
  readonly events: EventBus;
  readonly store: OwnerCommentStore;
  /** The Owner's login, read afresh for each comment. */
  readonly settings: () => Promise<Pick<IntakeSettings, "ownerLogin">>;
  /** Which issues wait on triage's questions, and since when. */
  readonly triage?: Pick<TriageStore, "get">;
  /**
   * The issue a one-pull-request Batch's pull request is for now: the one
   * being worked on its branch (ADR 0010). Without it, a comment on such
   * a pull request is not in the pipeline.
   */
  readonly batchIssue?: (
    floorId: string,
    batchId: number,
  ) => Promise<number | undefined>;
  /**
   * The issues filed for Production Errors, on which the Owner may say
   * which pull request caused one, in the pipeline or not (Production Watch
   * PRD, FR-459).
   */
  readonly productionErrors?: {
    isFiled(floorId: string, issue: number): Promise<boolean>;
    /** Keeps the Owner's word, and answers what to reply. */
    confirm(
      floorId: string,
      issue: number,
      pullRequest: number | null,
    ): Promise<string>;
  };
  /** What an Owner Comment does; `recordOwnerComment` unless given. */
  readonly handler?: OwnerCommentHandler;
  /** Redacts the comment's text in its event; the default patterns otherwise. */
  readonly redactor?: Redactor;
  /** Told of a delivery's comment that could not be acted on. */
  readonly onError?: (error: unknown, floorId: string) => void;
  readonly now?: () => Date;
}

const sameLogin = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

/**
 * When the issue entered the pipeline for its current stay, by its label
 * events, oldest first: the first stage label added while it had none.
 * Undefined when the events say it has no stage label.
 */
export function enteredPipelineAt(
  events: readonly LabelEvent[],
): string | undefined {
  const stages = new Set<string>();
  let entered: string | undefined;
  for (const event of events) {
    if (!isPipelineStage(event.label)) {
      continue;
    }
    if (event.action === "labeled") {
      if (stages.size === 0) {
        entered = event.createdAt;
      }
      stages.add(event.label);
    } else {
      stages.delete(event.label);
      if (stages.size === 0) {
        entered = undefined;
      }
    }
  }
  return entered;
}

/** A comment the poll or a delivery found, before it is recognised. */
interface Found {
  readonly kind: OwnerCommentKind;
  readonly id: number;
  readonly nodeId: string;
  /** The issue or pull request it is on. */
  readonly on: number;
  readonly onPullRequest: boolean;
  readonly author: string;
  /** Its text as created, or how to read it. */
  readonly body: string | (() => Promise<string | null>);
  readonly createdAt: string;
  readonly htmlUrl: string;
  readonly path?: string;
  readonly line?: number;
}

export function createOwnerComments(
  options: OwnerCommentsOptions,
): OwnerComments {
  const { github, events, store } = options;
  const handler = options.handler ?? recordOwnerComment;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** The issue a pull request of the Floor's is for, if AI Office opened it. */
  const issueOfPullRequest = async (
    floor: FloorRecord,
    head: string,
  ): Promise<number | undefined> => {
    const branch = officeBranchOf(head);
    if (branch?.kind === "issue") {
      return branch.issue;
    }
    if (branch?.kind === "batch") {
      return options.batchIssue?.(floor.id, branch.batchId);
    }
    return undefined;
  };

  /** Where the issue is, and since when, if it is in the pipeline. */
  const placeOf = async (
    floor: FloorRecord,
    repository: RepositoryClient,
    number: number,
  ): Promise<
    | {
        readonly issue: Issue;
        readonly stage: OwnerCommentStage;
        readonly enteredAt: string;
      }
    | undefined
  > => {
    const issue = await repository.getIssue(number);
    const { stage } = positionOf(issue.number, issue.labels);
    if (stage !== null) {
      const enteredAt = enteredPipelineAt(
        await repository.labelEvents(issue.number),
      );
      if (enteredAt === undefined) {
        return undefined;
      }
      if (issue.state === "open") {
        return { issue, stage, enteredAt };
      }
      // Closed: by its pull request's merge, or by hand.
      const [merged] = await events.history({
        filter: {
          floorId: floor.id,
          issue: issue.number,
          types: ["pull_request.merged"],
        },
        limit: 1,
      });
      return {
        issue,
        stage: merged === undefined ? "closed" : "merged",
        enteredAt,
      };
    }
    // Out of the pipeline, waiting for the Owner's answers to triage.
    const triaged =
      issue.state === "open" &&
      issue.labels.some((label) => sameLogin(label, intakeLabel))
        ? await options.triage?.get(floor.id, issue.number)
        : undefined;
    return triaged?.status === "waiting"
      ? { issue, stage: "triage", enteredAt: triaged.triagedAt.toISOString() }
      : undefined;
  };

  /** The Owner's word on what caused a Production Error. */
  const actOnCause = async (
    floor: FloorRecord,
    found: Found,
    pullRequest: number | null,
  ): Promise<OwnerCommentResult> => {
    if (
      !(await store.claim(
        {
          floorId: floor.id,
          kind: found.kind,
          commentId: found.id,
          issue: found.on,
        },
        now(),
      ))
    ) {
      return { status: "ignored", reason: "repeated" };
    }
    const repository = github.repository(floor.repository);
    // As for any other: one that cannot be given stops nothing.
    await repository.react(found.nodeId, "eyes").catch((error: unknown) => {
      options.onError?.(error, floor.id);
    });
    const reply = await options.productionErrors?.confirm(
      floor.id,
      found.on,
      pullRequest,
    );
    if (reply !== undefined) {
      await repository.createComment(found.on, reply);
    }
    return { status: "acted", issue: found.on, action: "recorded" };
  };

  const act = async (
    floor: FloorRecord,
    found: Found,
    seenBy: OwnerCommentContext["seenBy"],
  ): Promise<OwnerCommentResult> => {
    const { ownerLogin } = await options.settings();
    // GitHub's author stays whoever wrote it, whoever edits it.
    if (!sameLogin(found.author, ownerLogin)) {
      return { status: "ignored", reason: "not_owner" };
    }
    const body =
      typeof found.body === "string" ? found.body : await found.body();
    if (body === null) {
      return { status: "ignored", reason: "text_unknown" };
    }
    // The note the Owner sent from AI Office was acted on there: its
    // record on GitHub is never acted on again.
    if (isOwnerNoteFromAiOffice(body)) {
      return { status: "ignored", reason: "from_ai_office" };
    }
    const text = ownerCommentText(body);
    if (text === undefined) {
      return { status: "ignored", reason: "no_prefix" };
    }
    const cause = found.onPullRequest ? undefined : causeIn(text);
    if (
      cause !== undefined &&
      (await options.productionErrors?.isFiled(floor.id, found.on)) === true
    ) {
      return actOnCause(floor, found, cause);
    }
    const repository = github.repository(floor.repository);
    let number = found.on;
    if (found.onPullRequest) {
      const pull = await repository.getPullRequest(found.on);
      const issue = await issueOfPullRequest(floor, pull.head.name);
      if (issue === undefined) {
        return { status: "ignored", reason: "not_in_pipeline" };
      }
      number = issue;
    }
    const place = await placeOf(floor, repository, number);
    if (place === undefined) {
      return { status: "ignored", reason: "not_in_pipeline" };
    }
    if (Date.parse(found.createdAt) <= Date.parse(place.enteredAt)) {
      return { status: "ignored", reason: "before_pipeline" };
    }
    if (
      !(await store.claim(
        {
          floorId: floor.id,
          kind: found.kind,
          commentId: found.id,
          issue: number,
        },
        now(),
      ))
    ) {
      return { status: "ignored", reason: "repeated" };
    }
    const comment: OwnerComment = {
      kind: found.kind,
      id: found.id,
      nodeId: found.nodeId,
      ...(found.onPullRequest ? { pullRequest: found.on } : {}),
      author: found.author,
      body,
      text,
      createdAt: found.createdAt,
      htmlUrl: found.htmlUrl,
      ...(found.path === undefined ? {} : { path: found.path }),
      ...(found.line === undefined ? {} : { line: found.line }),
    };
    const failures: unknown[] = [];
    // 👀: the Owner can tell a comment being worked from one ignored. One
    // that cannot be given still lets the comment be acted on.
    try {
      await repository.react(found.nodeId, "eyes");
    } catch (error) {
      failures.push(error);
    }
    let action: OwnerCommentAction;
    let reply: string | undefined;
    try {
      const outcome = await handler({
        floor,
        issue: place.issue,
        stage: place.stage,
        comment,
        seenBy,
      });
      action = outcome.action;
      reply = outcome.reply;
    } catch (error) {
      action = "failed";
      failures.push(error);
    }
    if (reply !== undefined) {
      try {
        await repository.createComment(found.on, reply);
      } catch (error) {
        failures.push(error);
      }
    }
    await events.publish({
      type: "owner.comment",
      version: 1,
      floorId: floor.id,
      issue: number,
      ...(found.onPullRequest ? { pullRequest: found.on } : {}),
      kind: found.kind,
      commentId: found.id,
      action,
      // Redacted whole, then cut: a secret cut short would not be found.
      text: redactor.redactText(body).slice(0, maxOwnerCommentEventText),
      url: found.htmlUrl,
      ...(found.path === undefined ? {} : { path: found.path }),
      ...(found.line === undefined ? {} : { line: found.line }),
    });
    if (failures.length > 0) {
      throw failures.length === 1
        ? failures[0]
        : new AggregateError(
            failures,
            "An Owner Comment was not acted on fully.",
          );
    }
    return { status: "acted", issue: number, action };
  };

  return {
    async received(floor, comment) {
      try {
        return await act(floor, { ...comment, on: comment.issue }, "webhook");
      } catch (error) {
        options.onError?.(error, floor.id);
        return undefined;
      }
    },

    async poll(floor) {
      const startedAt = now();
      const last = (await store.polledAt(floor.id)) ?? startedAt;
      const since = new Date(last.getTime() - pollOverlapMs).toISOString();
      const createdSince = (createdAt: string): boolean =>
        Date.parse(createdAt) >= Date.parse(since);
      const repository = github.repository(floor.repository);
      const acted: { kind: OwnerCommentKind; id: number; issue: number }[] = [];
      const failed: { issue?: number; error: unknown }[] = [];

      // The issues in the pipeline, and those waiting on triage.
      const inPipeline = new Set<number>();
      for (const issue of await repository.listIssues({ state: "open" })) {
        if (
          issue.labels.some(isPipelineStage) ||
          (issue.labels.some((label) => sameLogin(label, intakeLabel)) &&
            (await options.triage?.get(floor.id, issue.number))?.status ===
              "waiting")
        ) {
          inPipeline.add(issue.number);
        }
      }
      // Those filed for Production Errors that changed, open or closed.
      if (floor.productionWatch !== null) {
        for (const issue of await repository.listIssues({
          labels: [productionErrorLabel.name],
          state: "all",
          since,
        })) {
          inPipeline.add(issue.number);
        }
      }
      // Their pull requests, as AI Office opened them.
      const pulls: number[] = [];
      for (const pull of await repository.listPullRequests({ state: "open" })) {
        const issue = await issueOfPullRequest(floor, pull.head.name);
        if (issue !== undefined && inPipeline.has(issue)) {
          pulls.push(pull.number);
        }
      }

      const found: Found[] = [];
      const read = async (on: number, list: () => Promise<Found[]>) => {
        try {
          found.push(...(await list()));
        } catch (error) {
          failed.push({ issue: on, error });
        }
      };
      /** Its text as created: as it stands, unless edited since. */
      const asCreated =
        (nodeId: string, body: string, edited: boolean) =>
        (): Promise<string | null> =>
          edited ? repository.commentAsCreated(nodeId) : Promise.resolve(body);
      const onPullRequest = new Set(pulls);
      for (const number of [...inPipeline, ...pulls]) {
        await read(number, async () =>
          (await repository.listComments(number, { since }))
            .filter(({ createdAt }) => createdSince(createdAt))
            .map((comment) => ({
              kind: "comment",
              id: comment.id,
              nodeId: comment.nodeId,
              on: number,
              onPullRequest: onPullRequest.has(number),
              author: comment.author,
              body: asCreated(
                comment.nodeId,
                comment.body,
                comment.updatedAt !== comment.createdAt,
              ),
              createdAt: comment.createdAt,
              htmlUrl: comment.htmlUrl,
            })),
        );
      }
      for (const number of pulls) {
        // GitHub lists a pull request's reviews whole: no `since`.
        await read(number, async () =>
          (await repository.listReviews(number)).flatMap((review): Found[] =>
            review.submittedAt !== null && createdSince(review.submittedAt)
              ? [
                  {
                    kind: "review",
                    id: review.id,
                    nodeId: review.nodeId,
                    on: number,
                    onPullRequest: true,
                    author: review.author,
                    // GitHub does not say whether a review was edited.
                    body: asCreated(review.nodeId, review.body, true),
                    createdAt: review.submittedAt,
                    htmlUrl: review.htmlUrl,
                  },
                ]
              : [],
          ),
        );
        await read(number, async () =>
          (await repository.listReviewComments(number, { since }))
            .filter(({ createdAt }) => createdSince(createdAt))
            .map((comment) => ({
              kind: "review-comment",
              id: comment.id,
              nodeId: comment.nodeId,
              on: number,
              onPullRequest: true,
              author: comment.author,
              body: asCreated(
                comment.nodeId,
                comment.body,
                comment.updatedAt !== comment.createdAt,
              ),
              createdAt: comment.createdAt,
              htmlUrl: comment.htmlUrl,
              path: comment.path,
              ...(comment.line === null ? {} : { line: comment.line }),
            })),
        );
      }

      // Oldest first, as the Owner wrote them.
      found.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      for (const each of found) {
        try {
          const result = await act(floor, each, "poll");
          if (result.status === "acted") {
            acted.push({ kind: each.kind, id: each.id, issue: result.issue });
          }
        } catch (error) {
          failed.push({ issue: each.on, error });
        }
      }
      // Something missed is read again next time, from the same point.
      if (failed.length === 0) {
        await store.setPolledAt(floor.id, startedAt);
      }
      return { acted, failed };
    },
  };
}
