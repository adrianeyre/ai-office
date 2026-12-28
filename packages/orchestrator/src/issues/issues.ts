import { createHash } from "node:crypto";

import type { EventBus, EventType, StoredEvent } from "@ai-office/events";
import {
  agentPath,
  issueErrorCodes,
  issuesShown,
  issueSizes,
  plainLine,
  previewPagePath,
  retentionCutoff,
  searchWordsOf,
  sizeOfLabels,
  workStateNames,
  workStates,
  whiteboardPath,
  type HeldWork,
  type IssueDetail,
  type IssueFilters,
  type IssueFloor,
  type IssueList,
  type IssueListRequest,
  type IssueRow,
  type IssueSize,
  type IssueSort,
  type OpenDecision,
  type PipelineStage,
  type WorkState,
  isPipelineStage,
  pipelineStages,
} from "@ai-office/shared";

import {
  assignedStageAt,
  type AssignedLookup,
} from "../assigned-agents/lookup.ts";
import type { AssignedAgentStore } from "../assigned-agents/store.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { BatchStore } from "../batches/store.ts";
import type { Capacity } from "../capacity/capacity.ts";
import type { FloorStopStore } from "../floors/stops.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import type { OpenDecisions } from "../manager-screen/decisions.ts";
import type { Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import {
  waitingBehindOwner,
  type WorkItem,
  type WorkQueueStore,
} from "../work/store.ts";
import type { IssueCopy } from "./copy.ts";
import {
  issueKey,
  type CopiedIssueLine,
  type IssueCopyStore,
} from "./store.ts";
import { timelineEvents, timelineOf, type TimelineAgent } from "./timeline.ts";
import {
  compareKeys,
  groupOrder,
  waitReason,
  workStateOf,
  type InBatch,
  type Placed,
  type SortKey,
} from "./work-state.ts";

// The Issues page (its PRD): every issue on the Floors in use, each in one
// Work State, from AI Office's own copy of them (`copy.ts`) and its records.
// All of them are placed, searched and sorted at once, which needs only a
// line of each; what only a row shows is then read for the few to be shown,
// so that 10,000 issues answer as soon as fifty (FR-796).
//
// Each row carries a mark of what is true of it. An action sent with one
// that no longer holds is refused, with what is true now (FR-802).

export class IssuesError extends Error {
  readonly code: "issue_not_found" | "issue_changed" | "floor_not_found";

  constructor(code: IssuesError["code"], message: string) {
    super(message);
    this.name = "IssuesError";
    this.code = code;
  }
}

export interface Issues {
  list(request: IssueListRequest): Promise<IssueList>;
  detail(floorId: string, issue: number): Promise<IssueDetail>;
  /** Reads the issues from GitHub again; one Floor's, or every Floor's. */
  refresh(floorId?: string): Promise<void>;
  /**
   * Refuses, with what is true now, unless `mark` still holds; the issue is
   * read from GitHub again first (FR-802).
   */
  unchanged(floorId: string, issue: number, mark: string): Promise<void>;
  /** The issue as it is now. */
  row(floorId: string, issue: number): Promise<IssueRow>;
}

export interface IssuesOptions {
  readonly store: IssueCopyStore;
  readonly copy: Pick<IssueCopy, "refresh" | "refreshIssue" | "problem">;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly work: Pick<WorkQueueStore, "active">;
  readonly batches: Pick<
    BatchStore,
    "list" | "open" | "latestPlan" | "started"
  >;
  readonly triage: Pick<TriageStore, "sizes">;
  readonly stops: Pick<FloorStopStore, "list">;
  /**
   * What waits for the Owner, made without GitHub: which issues are at
   * `needs-human` is read from the copy.
   */
  readonly decisions: Pick<OpenDecisions, "list">;
  readonly notices: Pick<Notices, "open">;
  readonly events: Pick<EventBus, "history" | "latestOfIssues">;
  readonly assigned: Pick<AssignedAgentStore, "list">;
  readonly lookup: AssignedLookup;
  /** Work Hours and the Headroom Check, which hold no work without them. */
  readonly capacity?: Pick<Capacity, "held">;
  /** The Agents paused at a Token Cap or a Spend Cap. */
  readonly pausedAgents?: () => readonly string[];
  /** Whether a pull request has a Preview to open. */
  readonly previewRunning?: (floorId: string, pullRequest: number) => boolean;
  /** How many days the Activity Feed's events are kept. */
  readonly activityDays: () => Promise<number>;
  readonly now?: () => Date;
}

/** Batches of a Floor looked at, for the filter and each issue's Plan. */
const batchesRead = 200;
/** The most of a description that is sent. */
const maxBody = 50_000;
/** The most events a timeline is made of. */
const maxTimeline = 2_000;

/** An issue placed: what every one of them has, shown or not. */
interface PlacedIssue extends Placed {
  readonly line: CopiedIssueLine;
  readonly floor: FloorRecord;
  readonly needsYou: boolean;
  readonly reason: string | null;
  readonly stage: PipelineStage | null;
  readonly size: IssueSize | null;
  readonly agents: readonly AgentRecord[];
  readonly assigned: { readonly id: string; readonly name: string } | null;
  readonly running: WorkItem | undefined;
  readonly held: HeldWork | undefined;
  /** The Batches it is in, the newest first. */
  readonly batchIds: readonly number[];
}

/** What a Floor's issues are placed with, read once for them all. */
interface FloorFacts {
  readonly floor: FloorRecord;
  readonly team: ReadonlyMap<string, AgentRecord>;
  readonly running: ReadonlyMap<number, WorkItem>;
  readonly queued: ReadonlyMap<number, WorkItem>;
  readonly decisions: ReadonlyMap<number, readonly OpenDecision[]>;
  readonly notices: readonly NoticeRecord[];
  readonly open: ReadonlyMap<number, InBatch>;
  readonly batchIds: ReadonlyMap<number, readonly number[]>;
  readonly sizes: ReadonlyMap<number, IssueSize>;
  readonly chosen: ReadonlySet<number>;
  readonly stopped: boolean;
  readonly closed: ReadonlySet<number>;
}

const add = <Key, Value>(
  map: Map<Key, Value[]>,
  key: Key,
  value: Value,
): void => {
  const there = map.get(key);
  if (there === undefined) {
    map.set(key, [value]);
  } else {
    there.push(value);
  }
};

/** What a row's links and rounds are read from. */
const rowEvents = [
  "pull_request.opened",
  "branch.pushed",
  "review.posted",
] as const satisfies readonly EventType[];

/** Where a branch is on GitHub. */
const branchUrl = (repository: string, branch: string): string =>
  `https://github.com/${repository}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`;

export function createIssues(options: IssuesOptions): Issues {
  const { store, floors, events } = options;
  const now = options.now ?? (() => new Date());

  const factsOf = async (
    floor: FloorRecord,
    lines: readonly CopiedIssueLine[],
    active: readonly WorkItem[],
    stops: ReadonlySet<string>,
  ): Promise<FloorFacts> => {
    const [team, decisions, notices, open, recent, sizes, chosen] =
      await Promise.all([
        options.agents.list(floor.id),
        options.decisions.list(floor.id),
        options.notices.open({ floorId: floor.id }),
        options.batches.open(floor.id),
        options.batches.list(floor.id, batchesRead),
        options.triage.sizes(floor.id),
        options.assigned.list(floor.id),
      ]);
    const running = new Map<number, WorkItem>();
    const queued = new Map<number, WorkItem>();
    for (const item of active) {
      if (item.floorId !== floor.id) {
        continue;
      }
      // At `ready-to-merge` only GitHub is asked, again and again: it waits.
      if (item.status === "running" && item.stage !== "ready-to-merge") {
        running.set(item.issue, item);
      } else if (!queued.has(item.issue)) {
        queued.set(item.issue, item);
      }
    }
    const about = new Map<number, OpenDecision[]>();
    for (const decision of decisions) {
      const issues = new Set([
        ...(decision.issue === null ? [] : [decision.issue.number]),
        ...(decision.plan?.issues ?? []),
      ]);
      for (const issue of issues) {
        add(about, issue, decision);
      }
    }
    const inBatch = new Map<number, InBatch>();
    const batchIds = new Map<number, number[]>();
    for (const batch of await Promise.all(
      open.map(async (each) => {
        const [plan, started] = await Promise.all([
          options.batches.latestPlan(each.id),
          options.batches.started(each.id),
        ]);
        return {
          id: each.id,
          awaitingApproval: each.status === "awaiting_approval",
          onePullRequest: each.onePullRequest,
          items: plan?.items ?? [],
          started: new Set(started.map(({ issue }) => issue)),
        };
      }),
    )) {
      for (const { issue } of batch.items) {
        inBatch.set(issue, batch);
      }
    }
    for (const batch of [
      ...recent,
      ...open.filter(({ id }) => !recent.some((each) => each.id === id)),
    ].sort((a, b) => b.id - a.id)) {
      for (const issue of new Set(batch.issues)) {
        add(batchIds, issue, batch.id);
      }
    }
    // An issue the Manager filed into a Plan is not one the Batch names.
    for (const [issue, { id }] of inBatch) {
      if (batchIds.get(issue)?.includes(id) !== true) {
        batchIds.set(issue, [id, ...(batchIds.get(issue) ?? [])]);
      }
    }
    return {
      floor,
      team: new Map(team.map((agent) => [agent.id, agent])),
      running,
      queued,
      decisions: about,
      notices,
      open: inBatch,
      batchIds,
      sizes,
      chosen: new Set(chosen.map(({ issue }) => issue)),
      stopped: stops.has(floor.id),
      closed: new Set(
        lines.flatMap(({ state, issue }) =>
          state === "closed" ? [issue] : [],
        ),
      ),
    };
  };

  /** Why an Agent takes no work now, as the reason says it. */
  const awayOf = (agent: AgentRecord): string | null =>
    agent.leavingAt !== null
      ? "is leaving"
      : !agent.enabled
        ? "is paused"
        : (options.pausedAgents?.() ?? []).includes(agent.id)
          ? "is paused at a cap"
          : null;

  /** The Agent the Owner chose for where an issue is now. */
  const assignedTo = async (
    facts: FloorFacts,
    issue: number,
    stage: PipelineStage | null,
  ): Promise<PlacedIssue["assigned"]> => {
    if (!facts.chosen.has(issue)) {
      return null;
    }
    const id =
      stage === null
        ? await options.lookup.forPlan(
            facts.floor.id,
            issue,
            facts.open.get(issue)?.items.find((item) => item.issue === issue)
              ?.roles ?? [],
          )
        : await options.lookup.of({
            floorId: facts.floor.id,
            issue,
            stage: assignedStageAt(stage) === undefined ? "needs-work" : stage,
          });
    return id === null
      ? null
      : { id, name: facts.team.get(id)?.name ?? "an Agent who has gone" };
  };

  const place = async (
    line: CopiedIssueLine,
    facts: FloorFacts,
    active: readonly WorkItem[],
    held: ReadonlyMap<number, HeldWork>,
    at: Date,
  ): Promise<PlacedIssue> => {
    const { floor, team } = facts;
    const { issue } = line;
    const stages = line.labels.filter(isPipelineStage);
    const conflicting = stages.length > 1 ? stages : [];
    const labelled = stages.length === 1 ? (stages[0] ?? null) : null;
    const open = line.state === "open";
    const running = facts.running.get(issue);
    const queued = facts.queued.get(issue);
    const batch = facts.open.get(issue);
    const decisions = facts.decisions.get(issue) ?? [];
    const forOwner =
      decisions.length > 0 || (open && labelled === "needs-human");
    const state = workStateOf({
      open,
      running: running !== undefined,
      forOwner,
      waiting: queued !== undefined || batch !== undefined || stages.length > 0,
    });
    const stage = running?.stage ?? labelled ?? queued?.stage ?? null;
    const assigned = open ? await assignedTo(facts, issue, stage) : null;
    const item = running ?? queued;
    const agentIds =
      item?.agentId != null
        ? [item.agentId]
        : item?.stage === "needs-review"
          ? floor.requiredReviewerAgentIds
          : item === undefined && assigned !== null
            ? [assigned.id]
            : [];
    const agents = agentIds.flatMap((id) => team.get(id) ?? []);
    const heldBy = queued === undefined ? undefined : held.get(queued.id);
    const [waitsFor] = agents;
    return {
      line,
      floor,
      floorId: floor.id,
      issue,
      changedAt: line.changedAt,
      state,
      needsYou: forOwner,
      reason:
        state === "needs_you"
          ? (decisions[0]?.line ?? "It is blocked and waits for you.")
          : state === "waiting"
            ? waitReason({
                issue,
                stage: labelled ?? queued?.stage ?? null,
                conflicting,
                queued,
                held: heldBy,
                stopped: facts.stopped,
                behindOwner:
                  queued !== undefined && waitingBehindOwner(queued, active),
                agent:
                  waitsFor === undefined
                    ? undefined
                    : {
                        name: waitsFor.name,
                        chosen: assigned?.id === waitsFor.id,
                        away: awayOf(waitsFor),
                      },
                batch,
                isClosed: (other) => facts.closed.has(other),
                now: at,
              })
            : null,
      stage,
      size: sizeOfLabels(line.labels) ?? facts.sizes.get(issue) ?? null,
      agents,
      assigned,
      running,
      queued,
      held: heldBy,
      since: running?.startedAt ?? null,
      decisions,
      stopsOthers:
        batch !== undefined &&
        !batch.awaitingApproval &&
        (batch.onePullRequest
          ? batch.items.length > 1
          : batch.items.some(({ dependsOn }) => dependsOn.includes(issue))),
      floorPriority: floor.priority,
      batch,
      batchIds: facts.batchIds.get(issue) ?? [],
    };
  };

  /** Why an issue cannot be started from the list (FR-801); null if it can. */
  const cannotStart = (each: PlacedIssue): string | null =>
    each.state === "closed" || each.line.state === "closed"
      ? "It is closed."
      : each.line.outside
        ? "Someone else opened it. Adopt it in the Request Inbox first."
        : each.state === "working"
          ? "It is being worked on."
          : each.batch !== undefined
            ? `It is in Batch ${String(each.batch.id)}.`
            : each.stage !== null || each.state === "waiting"
              ? "It is already started."
              : each.state === "needs_you"
                ? "It waits for you to answer first."
                : null;

  const markOf = (each: PlacedIssue): string =>
    createHash("sha256")
      .update(
        JSON.stringify([
          each.floorId,
          each.issue,
          each.line.state,
          each.line.title,
          [...each.line.labels].sort(),
          each.line.outside,
          each.state,
          each.stage,
          each.running === undefined
            ? null
            : [each.running.id, each.running.agentId],
          each.queued === undefined
            ? null
            : [each.queued.id, each.queued.agentId],
          each.held?.by ?? null,
          each.assigned?.id ?? null,
          each.decisions.map(({ id }) => id).sort(),
          each.batch?.id ?? null,
        ]),
      )
      .digest("base64url");

  /** The rows of some placed issues, with what only a row shows. */
  const rowsOf = async (
    placed: readonly PlacedIssue[],
    noticesOf: ReadonlyMap<string, readonly NoticeRecord[]>,
  ): Promise<IssueRow[]> => {
    const byFloor = new Map<string, number[]>();
    for (const { floorId, issue } of placed) {
      add(byFloor, floorId, issue);
    }
    const latest = new Map<string, StoredEvent>();
    await Promise.all(
      [...byFloor].map(async ([floorId, issues]) => {
        for (const stored of await events.latestOfIssues({
          floorId,
          issues,
          types: rowEvents,
        })) {
          if ("issue" in stored.event && stored.event.issue !== undefined) {
            latest.set(
              `${issueKey(floorId, stored.event.issue)} ${stored.event.type}`,
              stored,
            );
          }
        }
      }),
    );
    return placed.map((each) => {
      const { floor, line, running } = each;
      const key = issueKey(each.floorId, each.issue);
      const eventOf = (type: (typeof rowEvents)[number]) =>
        latest.get(`${key} ${type}`)?.event;
      const opened = eventOf("pull_request.opened");
      const pushed = eventOf("branch.pushed");
      const reviewed = eventOf("review.posted");
      const pullRequest =
        opened?.type === "pull_request.opened"
          ? { number: opened.pullRequest, url: opened.url }
          : null;
      const [batchId] = each.batchIds;
      return {
        floorId: each.floorId,
        issue: each.issue,
        title: plainLine(line.title, 300),
        url: line.url,
        state: each.state,
        needsYou: each.needsYou,
        reason: each.reason,
        labels: [...line.labels],
        size: each.size,
        openedBy: line.author,
        fromSomeoneElse: line.outside,
        changedAt: line.changedAt.toISOString(),
        stage: each.stage,
        agents: each.agents.map(({ id, name, role, avatar }) => ({
          id,
          name,
          role,
          avatar,
        })),
        assigned: each.assigned,
        since: each.since?.toISOString() ?? null,
        reviewRounds: reviewed?.type === "review.posted" ? reviewed.round : 0,
        links: {
          liveView:
            running?.agentId == null
              ? null
              : agentPath(each.floorId, running.agentId),
          pullRequest,
          preview:
            pullRequest !== null &&
            options.previewRunning?.(each.floorId, pullRequest.number) === true
              ? previewPagePath(each.floorId, pullRequest.number)
              : null,
          // Once it is closed, its branch is most likely gone.
          branch:
            pushed?.type === "branch.pushed" && line.state === "open"
              ? {
                  name: pushed.branch,
                  url: branchUrl(floor.repository, pushed.branch),
                }
              : null,
          plan:
            batchId === undefined
              ? null
              : { batchId, path: whiteboardPath(each.floorId, batchId) },
          notices: (noticesOf.get(key) ?? []).map(({ id, title }) => ({
            id,
            title: plainLine(title),
          })),
        },
        cannotStart: cannotStart(each),
        mark: markOf(each),
      };
    });
  };

  /** Every issue of these Floors, placed. */
  const placeAll = async (
    onto: readonly FloorRecord[],
    only?: number,
  ): Promise<{
    readonly placed: PlacedIssue[];
    readonly noticesOf: ReadonlyMap<string, readonly NoticeRecord[]>;
  }> => {
    const at = now();
    const [lines, active, stops] = await Promise.all([
      store.lines(onto.map(({ id }) => id)),
      options.work.active(),
      options.stops.list(),
    ]);
    const stopped = new Set(stops.map(({ floorId }) => floorId));
    const byFloor = new Map<string, CopiedIssueLine[]>();
    for (const line of lines) {
      add(byFloor, line.floorId, line);
    }
    const ids = new Set(onto.map(({ id }) => id));
    const [facts, held] = await Promise.all([
      Promise.all(
        onto.map((floor) =>
          factsOf(floor, byFloor.get(floor.id) ?? [], active, stopped),
        ),
      ),
      options.capacity?.held(
        active.filter(
          ({ floorId, status }) => ids.has(floorId) && status === "queued",
        ),
      ) ?? Promise.resolve(new Map<number, HeldWork>()),
    ]);
    const noticesOf = new Map<string, NoticeRecord[]>();
    const placed: PlacedIssue[] = [];
    for (const each of facts) {
      for (const notice of each.notices) {
        if (notice.issue !== null) {
          add(noticesOf, issueKey(each.floor.id, notice.issue.number), notice);
        }
      }
      for (const line of byFloor.get(each.floor.id) ?? []) {
        if (only === undefined || line.issue === only) {
          placed.push(await place(line, each, active, held, at));
        }
      }
    }
    return { placed, noticesOf };
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor?.archivedAt !== null) {
      throw new IssuesError(
        "floor_not_found",
        "There is no such Floor in use.",
      );
    }
    return floor;
  };

  const floorShown = async (floor: FloorRecord): Promise<IssueFloor> => ({
    id: floor.id,
    name: floor.name,
    repository: floor.repository,
    readAt: (await store.reads(floor.id))?.readAt.toISOString() ?? null,
    problem: options.copy.problem(floor.id) ?? null,
  });

  const matches = (
    each: PlacedIssue,
    filters: IssueFilters,
    found: ReadonlySet<string> | undefined,
  ): boolean =>
    (found === undefined || found.has(issueKey(each.floorId, each.issue))) &&
    (filters.state === undefined ||
      each.state === filters.state ||
      (filters.state === "needs_you" && each.needsYou)) &&
    (filters.stage === undefined || each.stage === filters.stage) &&
    (filters.agent === undefined ||
      each.assigned?.id === filters.agent ||
      each.agents.some(({ id }) => id === filters.agent)) &&
    (filters.label === undefined || each.line.labels.includes(filters.label)) &&
    (filters.size === undefined || each.size === filters.size) &&
    (filters.batch === undefined || each.batchIds.includes(filters.batch)) &&
    (filters.openedBy === undefined ||
      each.line.author.toLowerCase() === filters.openedBy.toLowerCase());

  const sortKey = (each: PlacedIssue, sort: IssueSort): SortKey => {
    switch (sort) {
      case "number":
        return each.issue;
      case "title":
        return each.line.title;
      case "stage":
        return each.stage === null ? null : pipelineStages.indexOf(each.stage);
      case "agent":
        return each.agents[0]?.name ?? null;
      case "size":
        return each.size === null ? null : issueSizes.indexOf(each.size);
      case "opened_by":
        return each.line.author;
      case "changed":
        return each.changedAt.getTime();
    }
  };

  /** One issue, placed, as it is now. */
  const one = async (floorId: string, issue: number) => {
    const floor = await floorOf(floorId);
    const { placed, noticesOf } = await placeAll([floor], issue);
    const [each] = placed;
    if (each === undefined) {
      throw new IssuesError(
        issueErrorCodes.notFound,
        `#${String(issue)} is not among this Floor's issues.`,
      );
    }
    const [row] = await rowsOf([each], noticesOf);
    if (row === undefined) {
      throw new Error("An issue placed has a row.");
    }
    return { floor, each, row };
  };

  /** What an issue is now, in one sentence. */
  const nowOf = (row: IssueRow): string =>
    row.reason !== null
      ? `${workStateNames[row.state]}: ${row.reason.replace(/\.$/, "")}`
      : row.state === "working" && row.agents.length > 0
        ? `${workStateNames.working}, with ${row.agents.map(({ name }) => plainLine(name, 80)).join(" and ")}`
        : workStateNames[row.state];

  /** Who the Agents of a timeline are, those that have gone included. */
  const agentsOf = async (
    floorId: string,
    stored: readonly StoredEvent[],
  ): Promise<ReadonlyMap<string, TimelineAgent>> => {
    const known = new Map<string, TimelineAgent>(
      (await options.agents.list(floorId)).map(({ id, name, stage }) => [
        id,
        { name, stage },
      ]),
    );
    const named = new Set(
      stored.flatMap(({ event }) =>
        ["agentId", "fromAgentId", "toAgentId"].flatMap((key) => {
          const id = (event as Record<string, unknown>)[key];
          return typeof id === "string" ? [id] : [];
        }),
      ),
    );
    for (const id of named) {
      if (known.has(id)) {
        continue;
      }
      const [created] = await events.history({
        filter: { floorId, agentId: id, types: ["agent.created"] },
        limit: 1,
      });
      if (created?.event.type === "agent.created") {
        known.set(id, { name: created.event.name, stage: null });
      }
    }
    return known;
  };

  const timeline = async (
    floorId: string,
    issue: number,
  ): Promise<StoredEvent[]> => {
    const read: StoredEvent[] = [];
    let beforeId: number | undefined;
    while (read.length < maxTimeline) {
      const page = await events.history({
        filter: { floorId, issue, types: [...timelineEvents] },
        beforeId,
        limit: 500,
      });
      read.push(...page);
      beforeId = page.at(-1)?.id;
      if (page.length < 500) {
        break;
      }
    }
    return read;
  };

  return {
    async list(request) {
      const inUse = await floors.list();
      const shown =
        request.floorId === undefined
          ? inUse
          : inUse.filter(({ id }) => id === request.floorId);
      if (request.floorId !== undefined && shown.length === 0) {
        throw new IssuesError(
          "floor_not_found",
          "There is no such Floor in use.",
        );
      }
      const filters = request.filters ?? {};
      const text = filters.text?.trim() ?? "";
      const words = searchWordsOf(text);
      const [{ placed, noticesOf }, found] = await Promise.all([
        placeAll(shown),
        text === ""
          ? Promise.resolve(undefined)
          : store.matching(
              shown.map(({ id }) => id),
              words,
            ),
      ]);
      const { sort } = request;
      const descending = request.descending ?? false;
      const groups = new Map<WorkState, PlacedIssue[]>();
      for (const each of placed) {
        if (matches(each, filters, found)) {
          add(groups, each.state, each);
        }
      }
      const cut = workStates.map((state) => {
        const all = (groups.get(state) ?? []).sort(
          (a, b) =>
            (sort === undefined
              ? 0
              : compareKeys(sortKey(a, sort), sortKey(b, sort), descending)) ||
            groupOrder(a, b),
        );
        return {
          state,
          count: all.length,
          show:
            state === "working"
              ? all
              : all.slice(0, request.show?.[state] ?? issuesShown),
        };
      });
      const rows = await rowsOf(
        cut.flatMap(({ show }) => show),
        noticesOf,
      );
      let from = 0;
      const agents = new Map(
        placed.flatMap((each) =>
          each.agents.map((agent) => [agent.id, { agent, on: each.floorId }]),
        ),
      );
      const batches = new Map(
        placed.flatMap((each) =>
          each.batchIds.map((id) => [id, each.floorId] as const),
        ),
      );
      const inWords = (a: string, b: string) =>
        a.localeCompare(b, "en", { sensitivity: "base" });
      return {
        floors: await Promise.all(shown.map(floorShown)),
        groups: cut.map(({ state, count, show }) => {
          const issues = rows.slice(from, from + show.length);
          from += show.length;
          return { state, count, issues };
        }),
        choices: {
          agents: [...agents.values()]
            .map(({ agent, on }) => ({
              id: agent.id,
              name: agent.name,
              floorId: on,
            }))
            .sort((a, b) => inWords(a.name, b.name)),
          labels: [...new Set(placed.flatMap(({ line }) => line.labels))].sort(
            inWords,
          ),
          batches: [...batches]
            .map(([id, floorId]) => ({ id, floorId }))
            .sort((a, b) => b.id - a.id),
          openedBy: [...new Set(placed.map(({ line }) => line.author))].sort(
            inWords,
          ),
        },
      };
    },

    async detail(floorId, issue) {
      const { floor, each, row } = await one(floorId, issue);
      const [copied, stored, shown, days] = await Promise.all([
        store.get(floorId, issue),
        timeline(floorId, issue),
        floorShown(floor),
        options.activityDays(),
      ]);
      const body = copied?.body ?? "";
      const cutoff = retentionCutoff(now(), days).getTime();
      const asks = each.decisions.find(
        ({ issue: about }) =>
          about?.number === issue && about.answer === "questions",
      )?.issue;
      return {
        floor: shown,
        issue: row,
        body: body.slice(0, maxBody),
        bodyCut: body.length > maxBody,
        can: {
          answer: asks?.questions ?? [],
          sendBack: each.line.state === "open" && each.stage === "needs-human",
          startAnyway: each.held !== undefined,
        },
        timeline: timelineOf(stored, await agentsOf(floorId, stored)),
        // From before the cutoff, on a Floor there was then, and without
        // the event that its story starts with.
        olderDeleted:
          each.line.createdAt.getTime() < cutoff &&
          floor.createdAt.getTime() < cutoff &&
          !stored.some(({ event }) => event.type === "issue.picked_up"),
      };
    },

    refresh: async (floorId) => {
      if (floorId !== undefined) {
        await floorOf(floorId);
      }
      await options.copy.refresh(floorId);
    },

    async unchanged(floorId, issue, mark) {
      await floorOf(floorId);
      await options.copy.refreshIssue(floorId, issue);
      const { row } = await one(floorId, issue);
      if (row.mark !== mark) {
        throw new IssuesError(
          issueErrorCodes.changed,
          `#${String(issue)} has changed since you read it, so nothing was done. It is now ${nowOf(row)}.`,
        );
      }
    },

    row: async (floorId, issue) => (await one(floorId, issue)).row,
  };
}
