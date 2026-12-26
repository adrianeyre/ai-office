import type { EventBus } from "@ai-office/events";
import {
  floorErrorCodes,
  isPipelineStage,
  pipelineStages,
  type FloorWallBoard,
  type HeldWork,
  type WallBoardIssue,
} from "@ai-office/shared";

import type { AgentStore } from "../agents/store.ts";
import type { Capacity } from "../capacity/capacity.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { qaRoundCap } from "../qa/caps.ts";
import type { MergeWatch } from "../merge-watch/merge-watch.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import {
  queuedStages,
  waitingBehindOwner,
  type WorkItem,
  type WorkQueueStore,
} from "../work/store.ts";

// A Floor's wall board (PRD FR-50, FR-57): every issue in progress, with
// the Agent working it (or that it waits for), its stage, its pull request
// and the rounds it has used, and the Floor's queues, by stage and by
// Agent. It is read from the work queue, the Review Loop's records and the
// events that name each issue's address and pull request. Its Notices and
// its tokens against caps are read from their own services. Each Agent's
// entry also says what the Office shows of it (FR-62): the issues it
// handed to review that wait on their verdicts, and whether it is paused
// at a Token Cap. Scheduled work (Steering work in flight PRD, FR-177) is
// marked, and says when it waits behind the Owner's work on any Floor; so
// is work its Floor's Work Hours hold, or that waits for headroom (Capacity
// and forecasts PRD, FR-234, FR-239), whose Agents are off shift.
// An issue handed to the Owner at `needs-human` is on it too, waiting for
// the Owner, by the latest stage its events moved it to: its card is where
// the Owner sends it back to the coder from (Steering work in flight PRD,
// FR-189). It also says how the default branch stands (Merge Watch PRD,
// FR-209).

export interface WallBoard {
  /** A Floor's wall board, archived or not. */
  floorBoard(floorId: string): Promise<FloorWallBoard>;
}

export interface WallBoardOptions {
  readonly floors: FloorStore;
  readonly agents: AgentStore;
  readonly work: Pick<WorkQueueStore, "active">;
  readonly reviews: Pick<
    ReviewLoopStore,
    "verdicts" | "qaReports" | "latestHandoff"
  >;
  readonly events: Pick<EventBus, "history">;
  /** How the default branch stands (Merge Watch PRD, FR-206, FR-209). */
  readonly mergeWatch?: Pick<MergeWatch, "status">;
  /** Whether an Agent is paused at a Token Cap; none is without it. */
  readonly capPaused?: (agentId: string) => boolean;
  /** Work Hours and the Headroom Check, which hold no work without them. */
  readonly capacity?: Pick<Capacity, "held" | "opening">;
}

/** Working first, then waiting; oldest first within each. */
const boardOrder = (a: WorkItem, b: WorkItem): number =>
  Number(a.status !== "running") - Number(b.status !== "running") ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id - b.id;

export function createWallBoard(options: WallBoardOptions): WallBoard {
  const { floors, agents, work, reviews, events } = options;
  const capPaused = options.capPaused ?? (() => false);

  /** The issue's address on GitHub, as intake saw it. */
  const issueUrl = async (floor: FloorRecord, issue: number) => {
    const [pickedUp] = await events.history({
      filter: { floorId: floor.id, issue, types: ["issue.picked_up"] },
      limit: 1,
    });
    return pickedUp?.event.type === "issue.picked_up"
      ? pickedUp.event.url
      : `https://github.com/${floor.repository}/issues/${String(issue)}`;
  };

  /** The issue's latest pull request, as the App opened it. */
  const pullRequestOf = async (floorId: string, issue: number) => {
    const [opened] = await events.history({
      filter: { floorId, issue, types: ["pull_request.opened"] },
      limit: 1,
    });
    return opened?.event.type === "pull_request.opened"
      ? { number: opened.event.pullRequest, url: opened.event.url }
      : null;
  };

  /**
   * Each issue at review and the Agent that handed it there: its coder,
   * waiting on the reviewers' verdicts.
   */
  const handedToReview = async (
    floorId: string,
    items: readonly WorkItem[],
  ): Promise<{ issue: number; agentId: string }[]> =>
    (
      await Promise.all(
        items
          .filter(({ stage }) => stage === "needs-review")
          .map(async ({ issue }) => {
            const handed = await reviews.latestHandoff(
              floorId,
              issue,
              "needs-review",
            );
            return handed === undefined
              ? []
              : [{ issue, agentId: handed.fromAgentId }];
          }),
      )
    ).flat();

  /**
   * The Floor's issues at `needs-human`, lowest first, by the latest stage
   * the events moved each to (and not merged since), among its last
   * `defaultReadLimit` moves. None is in the work queue: they wait for the
   * Owner.
   */
  const atNeedsHuman = async (
    floorId: string,
    queued: ReadonlySet<number>,
  ): Promise<number[]> => {
    const moves = await events.history({
      filter: {
        floorId,
        types: ["issue.label_changed", "pull_request.merged"],
      },
      limit: 500,
    });
    const latest = new Map<number, string>();
    // Newest first: the first stage move, or merge, of each issue decides.
    for (const { event } of moves) {
      if (event.type === "pull_request.merged") {
        if (!latest.has(event.issue)) {
          latest.set(event.issue, "merged");
        }
      } else if (
        event.type === "issue.label_changed" &&
        !latest.has(event.issue) &&
        ((event.to !== null && isPipelineStage(event.to)) ||
          (event.from !== null && isPipelineStage(event.from)))
      ) {
        latest.set(event.issue, event.to ?? "out");
      }
    }
    return [...latest]
      .filter(([issue, to]) => to === "needs-human" && !queued.has(issue))
      .map(([issue]) => issue)
      .sort((a, b) => a - b);
  };

  /** An issue handed to the Owner, waiting for them. */
  const needsHumanOf = async (
    floor: FloorRecord,
    issue: number,
  ): Promise<WallBoardIssue> => {
    const [url, pullRequest, verdicts, reports] = await Promise.all([
      issueUrl(floor, issue),
      pullRequestOf(floor.id, issue),
      reviews.verdicts(floor.id, issue),
      reviews.qaReports(floor.id, issue),
    ]);
    return {
      issue,
      url,
      stage: "needs-human",
      status: "waiting",
      agentIds: [],
      pullRequest,
      reviewRounds: new Set(verdicts.map(({ round }) => round)).size,
      qaRounds: reports.length,
    };
  };

  const issueOf = async (
    floor: FloorRecord,
    item: WorkItem,
    active: readonly WorkItem[],
    held: ReadonlyMap<number, HeldWork>,
  ): Promise<WallBoardIssue> => {
    const heldBy = held.get(item.id);
    const [url, pullRequest, verdicts, reports] = await Promise.all([
      issueUrl(floor, item.issue),
      pullRequestOf(floor.id, item.issue),
      reviews.verdicts(floor.id, item.issue),
      reviews.qaReports(floor.id, item.issue),
    ]);
    return {
      issue: item.issue,
      url,
      stage: item.stage,
      status: item.status === "running" ? "working" : "waiting",
      agentIds:
        item.agentId !== null
          ? [item.agentId]
          : item.stage === "needs-review"
            ? [...floor.requiredReviewerAgentIds]
            : [],
      pullRequest,
      reviewRounds: new Set(verdicts.map(({ round }) => round)).size,
      qaRounds: reports.length,
      ...(item.scheduled === true ? { scheduled: true } : {}),
      ...(waitingBehindOwner(item, active) ? { waitingBehindOwner: true } : {}),
      ...(heldBy === undefined ? {} : { held: heldBy }),
    };
  };

  return {
    async floorBoard(floorId) {
      const floor = await floors.get(floorId);
      if (floor === undefined) {
        throw new FloorError(
          floorErrorCodes.floorNotFound,
          `There is no Floor "${floorId}".`,
        );
      }
      const [active, team] = await Promise.all([
        work.active(),
        agents.list(floorId),
      ]);
      const onFloor = active
        .filter((item) => item.floorId === floorId)
        .sort(boardOrder);
      const held = (await options.capacity?.held(onFloor)) ?? new Map();
      const opens = await options.capacity?.opening(floorId);
      const waitingFor = (agentId: string) =>
        onFloor.filter(
          (item) => item.status === "queued" && item.agentId === agentId,
        ).length;
      const inReview = await handedToReview(floorId, onFloor);
      const handedToOwner = await atNeedsHuman(
        floorId,
        new Set(onFloor.map(({ issue }) => issue)),
      );
      const mergeWatch = await options.mergeWatch?.status(floorId);
      return {
        ...(mergeWatch === undefined ? {} : { mergeWatch }),
        floorId,
        roundCap: floor.roundCap,
        qaRoundCap,
        ...(opens === undefined ? {} : { opens }),
        issues: [
          ...(await Promise.all(
            onFloor.map((item) => issueOf(floor, item, active, held)),
          )),
          ...(await Promise.all(
            handedToOwner.map((issue) => needsHumanOf(floor, issue)),
          )),
        ],
        queues: pipelineStages
          .filter((stage) => queuedStages.includes(stage))
          .map((stage) => ({
            stage,
            waiting: onFloor.filter(
              (item) => item.stage === stage && item.status === "queued",
            ).length,
            working: onFloor.filter(
              (item) => item.stage === stage && item.status === "running",
            ).length,
          })),
        agents: team.map(({ id }) => ({
          agentId: id,
          waiting: waitingFor(id),
          awaitingReview: inReview
            .filter(({ agentId }) => agentId === id)
            .map(({ issue }) => issue),
          capped: capPaused(id),
          ...(opens !== undefined &&
          !onFloor.some(
            (item) => item.status === "running" && item.agentId === id,
          )
            ? { offShift: true as const }
            : {}),
        })),
      };
    },
  };
}
