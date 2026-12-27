import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  createRedactor,
  ownerNoteHeading,
  type PipelineStage,
  type Redactor,
} from "@ai-office/shared";

import { branchOf, type BatchBranches } from "../batches/one-pull-request.ts";
import type { Corrections } from "../corrections/corrections.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { IntakeQueue } from "../intake/intake.ts";
import type { Notices } from "../notices/notices.ts";
import { positionOf, type Pipeline } from "../pipeline/pipeline.ts";
import type {
  OwnerSendBackRecord,
  OwnerSendBackSource,
  ReviewLoopStore,
} from "../review/store.ts";
import type { ExecuteWork } from "../work/queue.ts";
import type { WorkTurns } from "../work/turns.ts";
import { inFlightStages, type OwnerCommentHandler } from "./handler.ts";
import { nothingToSendBack } from "./instructions.ts";

// Sending work in flight back to the coder (Steering work in flight PRD,
// FR-184 to FR-186, FR-189; ADR 0022). The Owner sends an issue at
// `needs-work`, `needs-review`, `needs-qa`, `needs-docs` or `needs-human`
// back with an instruction, by an Owner Comment on GitHub or (FR-189) from
// AI Office: the issue goes to `needs-work`, and the coder's next round
// takes the instruction as a blocking comment from the Owner, ahead of the
// reviewers', needing no Proof. That round, and the review of what the
// coder delivers in it, is the Owner's: it counts toward no Round Cap, and
// stall detection ignores it (`../review/owner-rounds.ts`). Token Caps
// apply to it as to any round.
//
// Work running on the issue finishes its current step first: it is never
// stopped. The send-back is kept `pending`, and applied as the step ends,
// after whatever label the step itself moved the issue to, so the step
// cannot undo it. A step of the issue's work that would start meanwhile
// (the next stage's, which the running step queued) ends at once, as the
// send-back is about to take the issue elsewhere. `around` wraps the work
// queue's execution to know which issues have a step running, and to
// apply what waits as each ends; a send-back made while none runs is
// applied at once. Each issue's send-backs are applied one at a time,
// never beside a step's start or end. After a restart, a send-back left
// pending is applied before the issue's next step starts.
//
// Applying one moves the issue to `needs-work` (from `needs-human`, also
// taking the label off its pull request and dismissing the issue's action
// Notices, which it answers), sends a fix to the work Role it concerns
// when a Plan gave the issue several, says so on the pull request's
// timeline, and queues the coder's work. A note sent from AI Office
// (FR-189) is posted there in full, headed "From the Owner, via AI
// Office:", so GitHub keeps the record; the Owner Comment reader never
// reads that comment again (`./owner-comments.ts`). An issue that became ready to
// merge, merged or closed meanwhile is not moved: the App replies that
// there is nothing to send back.

/** The most of an instruction kept, and given to the coder. */
export const maxOwnerInstruction = 10_000;

/** What the Owner asks the coder to do. */
export interface OwnerInstruction {
  readonly text: string;
  /** An inline review comment's file and line. */
  readonly path?: string;
  readonly line?: number;
}

export interface SendBackInput {
  readonly floorId: string;
  readonly issue: number;
  readonly instruction: OwnerInstruction;
  /** An Owner Comment (`comment`), or AI Office's own action (`ai-office`). */
  readonly source: OwnerSendBackSource;
  /** The comment on GitHub it came from, or that records it. */
  readonly url?: string;
  /**
   * Only from one of these stages: "Send back to the coder" (FR-189) is for
   * an issue at `needs-human`. Elsewhere nothing is sent back. Naming
   * `ready-to-merge` sends back one whose pull request waits for the Owner
   * to merge it, from the Manager Screen (its PRD, FR-492).
   */
  readonly onlyFrom?: readonly PipelineStage[];
}

/** Where the issue is when there is nothing to send back. */
export type SettledStage = "ready-to-merge" | "merged" | "closed";

export type SendBackResult =
  /**
   * Sent back: from where the issue was, at once (`now`) or once the step
   * running on it ends (`after_step`).
   */
  | {
      readonly status: "sent_back";
      readonly from: PipelineStage;
      readonly when: "now" | "after_step";
    }
  /** Ready to merge, merged or closed: nothing moved (FR-186). */
  | {
      readonly status: "nothing_to_send_back";
      readonly stage: SettledStage;
      /** "Nothing to send back: #14 is ready to merge". */
      readonly reply: string;
    }
  /** The issue is not in the pipeline: nothing moved. */
  | { readonly status: "not_in_pipeline" }
  /** The issue is in flight, but not at the stage asked for: nothing moved. */
  | { readonly status: "not_at_stage"; readonly stage: PipelineStage };

export interface OwnerSendBacks {
  /**
   * Sends the issue back to its coder with the Owner's instruction
   * (FR-184), at once or once the step running on it ends. The Owner
   * Comment handler and AI Office's "Send back to the coder" both call it.
   * Leaving `needs-human`, the issue's action Notices are dismissed.
   */
  sendBack(input: SendBackInput): Promise<SendBackResult>;
  /**
   * Wraps the work queue's execution: knows which issues have a step
   * running, and applies a send-back that waits as the step ends.
   */
  around(execute: ExecuteWork): ExecuteWork;
  /** The Owner Comment handler for an issue in flight (FR-184). */
  readonly inFlight: OwnerCommentHandler;
  /** The Owner Comment handler for one ready to merge, merged or closed (FR-186). */
  readonly settled: OwnerCommentHandler;
  /** Whether the Owner sent the issue back after `since`. */
  readonly sentBackSince: (
    floorId: string,
    issue: number,
    since: Date,
  ) => Promise<boolean>;
}

export interface OwnerSendBacksOptions {
  readonly floors: Pick<FloorStore, "get">;
  readonly github: GitHubApp;
  readonly pipeline: Pipeline;
  readonly notices: Pick<Notices, "open" | "dismiss">;
  readonly events: Pick<EventBus, "history">;
  /** Where send-backs are kept, with the Review Loop's records. */
  readonly reviews: Pick<
    ReviewLoopStore,
    "addOwnerSendBack" | "ownerSendBacks" | "updateOwnerSendBacks"
  >;
  /** Where the coder's work is queued. */
  readonly queue: IntakeQueue;
  /** The work Roles an issue's Plan gave it: a fix goes to the one it concerns. */
  readonly turns?: Pick<WorkTurns, "get" | "sendBack">;
  /** The Batches handed over "in one PR" (ADR 0010), for their pull request. */
  readonly batchBranches?: BatchBranches;
  /** Records what the Owner had put right (Learning from corrections PRD). */
  readonly corrections?: Corrections;
  /** Removes credentials from what the Owner asked, before it is kept. */
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told of what went wrong after the send-back was made. */
  readonly onError?: (error: unknown) => void;
}

const keyOf = (floorId: string, issue: number): string =>
  `${floorId}#${String(issue)}`;

export function createOwnerSendBacks(
  options: OwnerSendBacksOptions,
): OwnerSendBacks {
  const { github, pipeline, notices, reviews, queue } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  /** How many steps of each issue's work are running here. */
  const running = new Map<string, number>();
  /** Each issue's send-backs are applied one at a time, with its steps. */
  const chains = new Map<string, Promise<unknown>>();
  const serially = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const before = chains.get(key) ?? Promise.resolve();
    const next = before.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    chains.set(key, settled);
    void settled.then(() => {
      if (chains.get(key) === settled) {
        chains.delete(key);
      }
    });
    return next;
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new Error(`There is no Floor "${floorId}".`);
    }
    return floor;
  };

  /**
   * Where the issue is now: in flight, settled, or out of the pipeline.
   * With `stepEnded`, `ready-to-merge` is in flight: the step that ran
   * after the Owner sent it back took it there.
   */
  const placeOf = async (
    floor: FloorRecord,
    number: number,
    stepEnded = false,
  ): Promise<
    | { readonly kind: "in_flight"; readonly stage: PipelineStage }
    | { readonly kind: "settled"; readonly stage: SettledStage }
    | { readonly kind: "out" }
  > => {
    const issue = await github.repository(floor.repository).getIssue(number);
    const { stage } = positionOf(issue.number, issue.labels);
    if (issue.state === "closed") {
      const [merged] = await options.events.history({
        filter: {
          floorId: floor.id,
          issue: number,
          types: ["pull_request.merged"],
        },
        limit: 1,
      });
      return {
        kind: "settled",
        stage: merged === undefined ? "closed" : "merged",
      };
    }
    if (stage === "ready-to-merge" && !stepEnded) {
      return { kind: "settled", stage };
    }
    if (
      stage !== null &&
      (stage === "ready-to-merge" || inFlightStages.includes(stage))
    ) {
      return { kind: "in_flight", stage };
    }
    return { kind: "out" };
  };

  /** The issue's pull request, if it has one open. */
  const pullRequestOf = async (floor: FloorRecord, number: number) => {
    const client = github.repository(floor.repository);
    const issue = await client.getIssue(number);
    const { branch } = await branchOf(options.batchBranches, floor.id, issue);
    const [pullRequest] = await client.listPullRequests({ head: branch });
    return pullRequest;
  };

  /**
   * Applies the issue's pending send-backs: to `needs-work`, and the
   * coder's work queued (unless `queued` says it is about to run).
   */
  const apply = async (
    floorId: string,
    number: number,
    queued = false,
  ): Promise<void> => {
    const pending = (await reviews.ownerSendBacks(floorId, number)).filter(
      ({ status }) => status === "pending",
    );
    if (pending.length === 0) {
      return;
    }
    const ids = pending.map(({ id }) => id);
    const floor = await floorOf(floorId);
    const client = github.repository(floor.repository);
    const place = await placeOf(floor, number, true);
    if (place.kind !== "in_flight") {
      // It was merged or closed, or left the pipeline, meanwhile.
      await reviews.updateOwnerSendBacks(ids, { status: "dropped" });
      if (place.kind === "settled") {
        await client
          .createComment(number, nothingToSendBack(number, place.stage))
          .catch(report);
      }
      return;
    }
    const from = place.stage;
    if (from !== "needs-work") {
      await pipeline.move(floor, number, "needs-work", { sentBack: true });
    }
    await reviews.updateOwnerSendBacks(ids, {
      status: "applied",
      fromStage: from,
      appliedAt: now(),
    });
    // It sent the work back, so it is a Correction (Learning from
    // corrections PRD, FR-221): a comment's by its address, so one that
    // arrives by webhook and by polling is one.
    for (const { id, source, text, path, url, createdAt } of pending) {
      await options.corrections?.record({
        floorId,
        issue: number,
        source: source === "comment" ? "owner_comment" : "send_back",
        sourceKey:
          source === "comment" && url !== undefined
            ? `comment:${url}`
            : `send-back:${String(id)}`,
        path: path ?? null,
        text,
        createdAt,
      });
    }
    // A fix goes to the work Role it concerns, once review has begun.
    const turns = await options.turns?.get(floor.id, number);
    if (turns?.reviewing === true) {
      await options.turns?.sendBack(
        floor.id,
        number,
        pending.flatMap(({ path }) => (path === undefined ? [] : [path])),
      );
    }
    const pullRequest = await pullRequestOf(floor, number).catch(
      (error: unknown) => {
        report(error);
        return undefined;
      },
    );
    if (from === "needs-human" || from === "ready-to-merge") {
      // The Owner has answered it: off the pull request, and its Notices.
      if (from === "needs-human" && pullRequest !== undefined) {
        await client
          .removeLabel(pullRequest.number, "needs-human")
          .catch(report);
      }
      for (const notice of await notices.open({ floorId: floor.id })) {
        if (
          notice.kind === "action" &&
          (notice.issue?.number === number ||
            (pullRequest !== undefined &&
              notice.pullRequest?.number === pullRequest.number))
        ) {
          await notices.dismiss(notice.id).catch(report);
        }
      }
    }
    if (pullRequest !== undefined) {
      const links = pending.flatMap(({ url }) =>
        url === undefined ? [] : [url],
      );
      // Notes sent from AI Office (FR-189): posted in full, so GitHub keeps
      // the record, under the heading the Owner Comment reader skips.
      const notes = pending.filter(({ source }) => source === "ai-office");
      await client
        .createComment(
          pullRequest.number,
          [
            ...(notes.length === 0
              ? []
              : [
                  ownerNoteHeading,
                  "",
                  ...notes.flatMap(({ text }, index) => [
                    ...(index === 0 ? [] : [""]),
                    ...text.split("\n").map((line) => `> ${line}`),
                  ]),
                  "",
                ]),
            `**Sent back by the Owner** in AI Office${from === "needs-work" ? "" : `, from \`${from}\``}.`,
            "",
            `The coder's next round takes the Owner's ${pending.length === 1 ? "comment" : `${String(pending.length)} comments`} first, as blocking, ahead of the reviewers', needing no Proof. It is the Owner's round: it counts toward no Round Cap.${
              links.length === 0
                ? ""
                : ` ${links.map((url, index) => `[The Owner's comment${links.length === 1 ? "" : ` ${String(index + 1)}`}](${url})`).join(", ")}.`
            }`,
          ].join("\n"),
        )
        .catch(report);
    }
    if (!queued) {
      await queue.enqueue({
        floorId: floor.id,
        issue: number,
        stage: "needs-work",
      });
    }
  };

  const hasPending = async (floorId: string, issue: number) =>
    (await reviews.ownerSendBacks(floorId, issue)).some(
      ({ status }) => status === "pending",
    );

  const sendBack = async (input: SendBackInput): Promise<SendBackResult> => {
    const floor = await floorOf(input.floorId);
    const place = await placeOf(
      floor,
      input.issue,
      input.onlyFrom?.includes("ready-to-merge") === true,
    );
    if (place.kind === "settled") {
      return {
        status: "nothing_to_send_back",
        stage: place.stage,
        reply: nothingToSendBack(input.issue, place.stage),
      };
    }
    if (place.kind === "out") {
      return { status: "not_in_pipeline" };
    }
    if (input.onlyFrom?.includes(place.stage) === false) {
      return { status: "not_at_stage", stage: place.stage };
    }
    const text = redactor.redactText(input.instruction.text).trim();
    const key = keyOf(floor.id, input.issue);
    return serially(key, async () => {
      const { path, line } = input.instruction;
      await reviews.addOwnerSendBack({
        floorId: floor.id,
        issue: input.issue,
        source: input.source,
        text:
          text.length <= maxOwnerInstruction
            ? text
            : `${text.slice(0, maxOwnerInstruction - 1)}…`,
        ...(path === undefined ? {} : { path }),
        ...(line === undefined ? {} : { line }),
        ...(input.url === undefined ? {} : { url: input.url }),
        createdAt: now(),
      });
      if ((running.get(key) ?? 0) > 0) {
        return {
          status: "sent_back",
          from: place.stage,
          when: "after_step",
        } as const;
      }
      await apply(floor.id, input.issue);
      return { status: "sent_back", from: place.stage, when: "now" } as const;
    });
  };

  const around =
    (execute: ExecuteWork): ExecuteWork =>
    async (work, signal) => {
      const key = keyOf(work.floorId, work.issue);
      const start = await serially(key, async () => {
        if (await hasPending(work.floorId, work.issue)) {
          if ((running.get(key) ?? 0) > 0) {
            // The step running applies it as it ends: this one would only
            // be undone.
            return "skip";
          }
          // Left pending by a restart: applied before the step starts.
          // The coder's own work needs no more queued.
          await apply(work.floorId, work.issue, work.stage === "needs-work");
        }
        running.set(key, (running.get(key) ?? 0) + 1);
        return "run";
      });
      if (start === "skip") {
        return "finished";
      }
      try {
        return await execute(work, signal);
      } finally {
        await serially(key, async () => {
          const left = (running.get(key) ?? 1) - 1;
          if (left > 0) {
            running.set(key, left);
            return;
          }
          running.delete(key);
          // Stopping: applied as the issue's work starts again.
          if (!signal.aborted) {
            await apply(work.floorId, work.issue).catch(report);
          }
        });
      }
    };

  const inFlight: OwnerCommentHandler = async ({ floor, issue, comment }) => {
    if (comment.text === "") {
      // Nothing asked: there is nothing to send back with.
      return { action: "recorded" };
    }
    const result = await sendBack({
      floorId: floor.id,
      issue: issue.number,
      instruction: {
        text: comment.text,
        ...(comment.path === undefined ? {} : { path: comment.path }),
        ...(comment.line === undefined ? {} : { line: comment.line }),
      },
      source: "comment",
      url: comment.htmlUrl,
    });
    switch (result.status) {
      case "sent_back":
        return { action: "sent_back" };
      case "nothing_to_send_back":
        return {
          action: "nothing_to_send_back",
          reply: nothingToSendBack(
            comment.pullRequest ?? issue.number,
            result.stage,
          ),
        };
      case "not_in_pipeline":
      case "not_at_stage":
        return { action: "recorded" };
    }
  };

  const settled: OwnerCommentHandler = ({ issue, stage, comment }) =>
    Promise.resolve({
      action: "nothing_to_send_back",
      reply: nothingToSendBack(
        comment.pullRequest ?? issue.number,
        stage === "merged" || stage === "closed" ? stage : "ready-to-merge",
      ),
    });

  return {
    sendBack,
    around,
    inFlight,
    settled,
    async sentBackSince(floorId, issue, since) {
      return (await reviews.ownerSendBacks(floorId, issue)).some(
        ({ status, createdAt }: OwnerSendBackRecord) =>
          status !== "dropped" && createdAt.getTime() > since.getTime(),
      );
    },
  };
}
