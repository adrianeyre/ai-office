import {
  heldText,
  issuePriorities,
  plainLine,
  type HeldWork,
  type OpenDecision,
  type PipelineStage,
  type PlanItem,
  type WorkState,
} from "@ai-office/shared";

import { scheduledRank, type WorkItem } from "../work/store.ts";

// Where an issue stands for the Owner (Issues page PRD, FR-792), what it
// waits for, and the order of each group (FR-793): plain code, from what
// AI Office's own records and the issue's labels say.

/** Which Work State an issue is in: the first that fits. */
export function workStateOf(facts: {
  readonly open: boolean;
  /** An Agent, or a review round, is running on it. */
  readonly running: boolean;
  /** An Open Decision is about it, or it is at `needs-human`. */
  readonly forOwner: boolean;
  /** It is queued, held, in an open Batch or in the pipeline. */
  readonly waiting: boolean;
}): WorkState {
  if (facts.running) {
    return "working";
  }
  if (facts.forOwner) {
    return "needs_you";
  }
  if (!facts.open) {
    return "closed";
  }
  return facts.waiting ? "waiting" : "not_started";
}

/** An issue's place in an open Batch. */
export interface InBatch {
  readonly id: number;
  readonly awaitingApproval: boolean;
  readonly onePullRequest: boolean;
  readonly items: readonly PlanItem[];
  /** The issues of it whose work has started. */
  readonly started: ReadonlySet<number>;
}

export interface WaitFacts {
  readonly issue: number;
  readonly stage: PipelineStage | null;
  /** Its stage labels, when it has more than one. */
  readonly conflicting: readonly string[];
  readonly queued: WorkItem | undefined;
  readonly held: HeldWork | undefined;
  /** The Owner stopped everything on its Floor. */
  readonly stopped: boolean;
  /** Its scheduled work waits behind the Owner's (FR-177). */
  readonly behindOwner: boolean;
  /** Who it waits for. */
  readonly agent:
    | {
        readonly name: string;
        /** The Owner chose them. */
        readonly chosen: boolean;
        /** Why they take no work now, such as "is paused"; null if they do. */
        readonly away: string | null;
      }
    | undefined;
  readonly batch: InBatch | undefined;
  /** Whether another issue of its Batch is closed. */
  readonly isClosed: (issue: number) => boolean;
  readonly now: Date;
}

const listed = (issues: readonly number[]): string =>
  issues.map((issue) => `#${String(issue)}`).join(", ");

/** What a waiting issue waits for, in words (FR-792). */
export function waitReason(facts: WaitFacts): string {
  const { queued, agent, batch } = facts;
  if (facts.conflicting.length > 0) {
    return `It has more than one stage label (${facts.conflicting.join(", ")}). Remove all but one on GitHub.`;
  }
  if (facts.stage === "ready-to-merge") {
    return "Ready to merge: waiting for its checks, or to be merged";
  }
  if (queued !== undefined) {
    const name = agent === undefined ? null : plainLine(agent.name, 80);
    const who =
      queued.stage === "needs-review"
        ? "Waiting for its review to start"
        : name === null
          ? "No Agent on this Floor can take it"
          : `Waiting for ${name}${agent?.chosen === true ? " (your choice)" : ""}${agent?.away == null ? "" : `, who ${agent.away}`}`;
    const more = facts.stopped
      ? "You stopped everything on this Floor"
      : facts.held !== undefined
        ? heldText(facts.held, facts.now)
        : facts.behindOwner
          ? "Your own work goes first"
          : null;
    return more === null ? who : `${who}. ${more}`;
  }
  if (batch !== undefined && !batch.started.has(facts.issue)) {
    const inBatch = `In Batch ${String(batch.id)}`;
    if (batch.awaitingApproval) {
      return `${inBatch}, whose Plan waits for you to approve it`;
    }
    const at = batch.items.findIndex(({ issue }) => issue === facts.issue);
    const before = (
      batch.onePullRequest
        ? batch.items.slice(Math.max(0, at - 1), Math.max(0, at))
        : batch.items.filter(({ issue }) =>
            batch.items[at]?.dependsOn.includes(issue),
          )
    )
      .map(({ issue }) => issue)
      .filter((issue) => !facts.isClosed(issue));
    return before.length === 0
      ? `${inBatch}, about to start`
      : `${inBatch}, after ${listed(before)}`;
  }
  return facts.stage === null
    ? `In Batch ${String(batch?.id ?? "")}`
    : `At ${facts.stage}, waiting for its next step`;
}

/** What the order within a group is made from. */
export interface Placed {
  readonly floorId: string;
  readonly issue: number;
  readonly changedAt: Date;
  readonly state: WorkState;
  /** Since when it has been worked on. */
  readonly since: Date | null;
  readonly decisions: readonly OpenDecision[];
  /** Whether other work waits for it, when no Open Decision says so. */
  readonly stopsOthers: boolean;
  readonly queued: WorkItem | undefined;
  readonly floorPriority: number;
  readonly batch: InBatch | undefined;
}

const rankOf = (item: WorkItem): number =>
  issuePriorities.indexOf(item.priority);

const newestFirst = (a: Placed, b: Placed): number =>
  b.changedAt.getTime() - a.changedAt.getTime() ||
  a.floorId.localeCompare(b.floorId) ||
  b.issue - a.issue;

/** Since when an issue has waited for the Owner. */
const askedAt = (placed: Placed): number =>
  placed.decisions.length === 0
    ? placed.changedAt.getTime()
    : Math.min(
        ...placed.decisions.map(({ since }) => new Date(since).getTime()),
      );

const stopsWork = (placed: Placed): boolean =>
  placed.stopsOthers || placed.decisions.some(({ blocking }) => blocking);

/** Where work not queued waits: a Batch's next issues, before the rest. */
const placeInBatch = ({ batch, issue }: Placed): number =>
  batch?.items.findIndex((item) => item.issue === issue) ?? -1;

/** The order of a group (FR-793): both issues are in the same one. */
export function groupOrder(a: Placed, b: Placed): number {
  switch (a.state) {
    case "working":
      return (
        (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0) ||
        newestFirst(a, b)
      );
    case "needs_you":
      return (
        Number(stopsWork(b)) - Number(stopsWork(a)) ||
        askedAt(a) - askedAt(b) ||
        newestFirst(a, b)
      );
    case "waiting": {
      const [first, second] = [a.queued, b.queued];
      if (first !== undefined && second !== undefined) {
        // As `claimNext` takes them from the queue.
        return (
          scheduledRank(first) - scheduledRank(second) ||
          b.floorPriority - a.floorPriority ||
          Number(second.front ?? false) - Number(first.front ?? false) ||
          rankOf(second) - rankOf(first) ||
          first.createdAt.getTime() - second.createdAt.getTime() ||
          first.id - second.id
        );
      }
      if (first !== undefined || second !== undefined) {
        return first === undefined ? 1 : -1;
      }
      const [here, there] = [placeInBatch(a), placeInBatch(b)];
      if (here >= 0 && there >= 0) {
        return (
          b.floorPriority - a.floorPriority ||
          (a.batch?.id ?? 0) - (b.batch?.id ?? 0) ||
          here - there
        );
      }
      return here < 0 && there < 0 ? newestFirst(a, b) : here < 0 ? 1 : -1;
    }
    case "not_started":
    case "closed":
      return newestFirst(a, b);
  }
}

// One for every comparison: `localeCompare` would make its own each time,
// which 10,000 titles notice (FR-796).
const inWords = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** What a column sorts by; null comes last, whichever way it sorts. */
export type SortKey = string | number | null;

export const compareKeys = (
  a: SortKey,
  b: SortKey,
  descending: boolean,
): number => {
  if (a === null || b === null) {
    return Number(a === null) - Number(b === null);
  }
  const order =
    typeof a === "number" && typeof b === "number"
      ? a - b
      : inWords.compare(String(a), String(b));
  return descending ? -order : order;
};
