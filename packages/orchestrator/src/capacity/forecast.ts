import type { EventBus, StoredEvent } from "@ai-office/events";
import {
  capPeriods,
  defaultIssueSize,
  isPipelineStage,
  stageOfLabel,
  stages,
  type BatchForecast,
  type Forecast,
  type ForecastRange,
  type IssueSize,
  type PipelineStage,
  type PlanItem,
  type Stage,
} from "@ai-office/shared";

import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { BatchRecord, PlanContent } from "../batches/store.ts";
import type { TokenCapService } from "../caps/token-caps.ts";
import type { FloorStore } from "../floors/store.ts";
import {
  inRole,
  reviewersFor,
  takesWork,
  takingSize,
} from "../manager/dispatch.ts";
import type { ScorecardStore } from "../scorecard/store.ts";
import type { WorkQueueStore, WorkTime } from "../work/store.ts";
import type { Estimates, UsualWork } from "./estimates.ts";
import { playOut, type CapLeft, type IssueLeft } from "./timeline.ts";
import type { WorkHoursService } from "./work-hours.ts";

// A Batch's Forecast (Capacity and forecasts PRD, FR-240 to FR-243): about
// how long its Plan takes and how many tokens it uses, or what is left of
// them once it runs, worked out afresh each time it is asked for, so an
// edited or replanned Plan, and each move of an issue, changes it. No model
// is called.
//
// - Each issue takes what finished issues of its Size took (`estimates.ts`),
//   once at the middle level and once at the 80% level: the two ends of
//   the range. Its Size is its triage's, or else its Spec's or its Plan's;
//   one with none counts as medium, and the Forecast names it.
// - The time is that of the issues played out together (`timeline.ts`),
//   with the Plan's dependencies, its Agents, sandboxes, Work Hours and
//   Token Caps.
// - An issue under way has its Stages from the one it is at. One sent back
//   to work after a review or QA has another run of work and those Stages
//   again, so a failed round lengthens the Forecast. One at
//   `ready-to-merge`, merged or closed has nothing left.
// - Time waiting for the Owner is no part of it: at `needs-human`, or at
//   `ready-to-merge` once a Notice asks for approval. It is added up beside
//   it, from the issues' events.

export interface ForecastsOptions {
  readonly estimates: Estimates;
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly work: Pick<WorkQueueStore, "workTimes">;
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly events: Pick<EventBus, "history">;
  readonly caps: Pick<TokenCapService, "capUse" | "issueCaps">;
  readonly workHours: WorkHoursService;
  /** An issue's Size, from its triage; null when it has none. */
  readonly sizeOf: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /** The work Role chosen for an issue, if any. */
  readonly roleOf: (
    floorId: string,
    issue: number,
  ) => Promise<string | null | undefined>;
  /** The Sizes of the issues filed from Specs, before their triage. */
  readonly specSizes?: (
    floorId: string,
  ) => Promise<ReadonlyMap<number, IssueSize | null>>;
  /** The office-wide limit on sandboxes at once. */
  readonly sandboxes: () => Promise<number>;
  readonly now?: () => Date;
}

/** How a Batch's time went: with Agents, and waiting for the Owner. */
export interface TimeSpent {
  /** At least one issue was at an Agent's Stage. */
  readonly workMs: number;
  /** At least one issue waited for the Owner. */
  readonly ownerMs: number;
  /** The issues that wait for the Owner now. */
  readonly waiting: readonly number[];
}

export interface Forecasts {
  /** A Batch's Forecast now; undefined once it has finished. */
  ofBatch(
    batch: BatchRecord,
    plan: Pick<PlanContent, "items">,
  ): Promise<BatchForecast | undefined>;
  /** How a Batch's time has gone since its work started. */
  spent(
    batch: BatchRecord,
    plan: Pick<PlanContent, "items">,
  ): Promise<TimeSpent>;
}

/** From one instant until another. */
type Span = readonly [from: number, to: number];

/** How long at least one of `spans` lasted. */
export function unionMs(spans: readonly Span[]): number {
  let total = 0;
  let reached = -Infinity;
  for (const [from, to] of spans.toSorted((a, b) => a[0] - b[0])) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return total;
}

/** Where an issue is, and how its time went. */
interface IssuePath {
  /** Its stage label now; null before its work started. */
  readonly at: PipelineStage | null;
  readonly merged: boolean;
  /** Its time at Agents' Stages. */
  readonly work: readonly Span[];
  /** Its time waiting for the Owner. */
  readonly owner: readonly Span[];
  readonly waiting: boolean;
}

/** The event types an issue's path is read from. */
const pathTypes = [
  "issue.label_changed",
  "pull_request.merged",
  "notice.raised",
] as const;

/** An issue's path from its events (any order), its spans within `within`. */
export function pathOf(
  events: readonly StoredEvent[],
  [from, to]: Span,
): IssuePath {
  let at: PipelineStage | null = null;
  let since = from;
  let owner = false;
  let merged = false;
  const spans: Record<"work" | "owner", Span[]> = { work: [], owner: [] };
  const until = (time: number): void => {
    const span: Span = [Math.max(since, from), Math.min(time, to)];
    if (span[1] > span[0]) {
      if (owner) {
        spans.owner.push(span);
      } else if (at !== null && stageOfLabel(at) !== undefined) {
        spans.work.push(span);
      }
    }
    since = time;
  };
  for (const { event, occurredAt } of events.toSorted((a, b) => a.id - b.id)) {
    const time = occurredAt.getTime();
    if (event.type === "issue.label_changed") {
      until(time);
      at = event.to !== null && isPipelineStage(event.to) ? event.to : null;
      owner = at === "needs-human";
      merged = false;
    } else if (event.type === "pull_request.merged") {
      until(time);
      at = null;
      owner = false;
      merged = true;
    } else if (
      event.type === "notice.raised" &&
      event.kind === "action" &&
      at === "ready-to-merge" &&
      !owner
    ) {
      until(time);
      owner = true;
    }
  }
  until(to);
  return { at, merged, ...spans, waiting: owner };
}

/** How much of each Stage is left, from 1 to 0. */
type Left = ReadonlyMap<Stage, number>;

/** The least of a Stage left while it runs, however long it has run. */
const leastLeft = 0.1;

/**
 * What is left of an issue at `label`, given its pieces of work so far
 * (oldest first): the Stage it is at, less what this visit has run, and
 * those after it. One sent back from a later Stage has one run of work.
 */
export function stagesLeft(
  label: PipelineStage | null,
  times: readonly WorkTime[],
  usual: UsualWork,
  stageMs: (stage: Stage) => number,
): Left {
  if (label === null) {
    return new Map(stages.map((stage) => [stage, 1]));
  }
  if (label === "ready-to-merge") {
    return new Map();
  }
  // Handed to the Owner, it carries on from where it was.
  const last = times.at(-1);
  const from = label === "needs-human" ? last?.stage : label;
  const at = (from === undefined ? undefined : stageOfLabel(from)) ?? "work";
  const index = stages.indexOf(at);
  const visit = times.slice(
    times.findLastIndex(({ stage }) => stage !== from) + 1,
  );
  const sentBack =
    at === "work" &&
    times.some(({ stage }) => {
      const other = stageOfLabel(stage);
      return other !== undefined && other !== "work";
    });
  const whole = sentBack ? 1 / usual.stages.work.runs : 1;
  const ran = visit.reduce((total, { workedMs }) => total + workedMs, 0);
  const ms = stageMs(at) * whole;
  const share = ms === 0 ? 1 : Math.max(leastLeft, 1 - ran / ms);
  return new Map(
    stages
      .slice(index)
      .map((stage) => [stage, stage === at ? whole * share : 1]),
  );
}

/** One of the Plan's issues, with what it still needs. */
interface PlannedIssue {
  readonly item: PlanItem;
  readonly usual: UsualWork;
  readonly path: IssuePath;
  readonly times: readonly WorkTime[];
  readonly anyway: boolean;
  readonly agents: readonly string[];
  readonly reviewers: readonly string[];
}

export function createForecasts(options: ForecastsOptions): Forecasts {
  const now = options.now ?? (() => new Date());

  const pathsOf = async (
    batch: BatchRecord,
    issues: readonly number[],
    at: Date,
  ): Promise<Map<number, IssuePath>> => {
    const within: Span = [(batch.startedAt ?? at).getTime(), at.getTime()];
    return new Map(
      await Promise.all(
        issues.map(async (issue) => {
          const history = await options.events.history({
            filter: { floorId: batch.floorId, issue, types: [...pathTypes] },
          });
          return [issue, pathOf(history, within)] as const;
        }),
      ),
    );
  };

  const spentOf = (paths: ReadonlyMap<number, IssuePath>): TimeSpent => ({
    workMs: unionMs([...paths.values()].flatMap(({ work }) => work)),
    ownerMs: unionMs([...paths.values()].flatMap(({ owner }) => owner)),
    waiting: [...paths].flatMap(([issue, { waiting }]) =>
      waiting ? [issue] : [],
    ),
  });

  const forecast = async (
    batch: BatchRecord,
    items: readonly PlanItem[],
    paths: ReadonlyMap<number, IssuePath>,
    at: Date,
  ): Promise<Forecast> => {
    const { floorId } = batch;
    const running = batch.status === "in_progress";
    // Closed without a merge: the Scorecard's sweep records it.
    const closed = new Set(
      running
        ? (
            await options.scorecards.list(
              batch.startedAt ?? batch.createdAt,
              new Date(at.getTime() + 1),
            )
          ).flatMap((entry) =>
            entry.floorId === floorId && entry.outcome === "closed"
              ? [entry.issue]
              : [],
          )
        : [],
    );
    const left = items.filter(
      ({ issue }) =>
        paths.get(issue)?.merged !== true &&
        paths.get(issue)?.at !== "ready-to-merge" &&
        !closed.has(issue),
    );
    const [floor, team, limit, specSizes, allTimes] = await Promise.all([
      options.floors.get(floorId),
      options.agents.list(floorId),
      options.sandboxes(),
      options.specSizes?.(floorId),
      running
        ? options.work.workTimes(
            left.map(({ issue }) => ({ floorId, issue })),
            at,
          )
        : [],
    ]);

    const unsized: number[] = [];
    const lacking = new Set<IssueSize>();
    const planned: PlannedIssue[] = [];
    for (const item of left) {
      const known =
        (await options.sizeOf(floorId, item.issue)) ??
        specSizes?.get(item.issue) ??
        item.size ??
        null;
      if (known === null) {
        unsized.push(item.issue);
      }
      const size = known ?? defaultIssueSize;
      const usual = await options.estimates.forSize(floorId, size);
      if (usual === undefined) {
        lacking.add(size);
        continue;
      }
      // Its work Role, and the Agents that take it, the Plan's own first.
      const role =
        item.roles?.[0] ?? (await options.roleOf(floorId, item.issue)) ?? null;
      const able = takingSize(
        inRole(
          team.filter((agent) => agent.stage === "work"),
          role,
        ),
        size,
      )
        .filter(takesWork)
        .map(({ id }) => id);
      const times = allTimes.filter(({ issue }) => issue === item.issue);
      const own = [
        times.findLast(({ stage }) => stage === "needs-work")?.agentId,
        item.agentId,
      ].find((id) => id != null && team.some((agent) => agent.id === id));
      planned.push({
        item,
        usual,
        times,
        path: paths.get(item.issue) ?? pathOf([], [0, 0]),
        anyway: await options.workHours.startedAnyway({
          floorId,
          issue: item.issue,
        }),
        agents: [...new Set([...(own == null ? [] : [own]), ...able])],
        reviewers: reviewersFor(
          floor?.requiredReviewerAgentIds ?? [],
          team,
          size,
        ),
      });
    }
    if (lacking.size > 0) {
      return { known: false, why: "little_history", sizes: [...lacking] };
    }

    // The Token Caps: each Agent's own, and an issue's where it has one.
    const caps = new Map<string, CapLeft>();
    const agentCaps = new Map<string, string[]>();
    const issueCaps = new Map<number, Map<string, string>>();
    for (const agent of team) {
      const use = await options.caps.capUse({ floorId, agentId: agent.id });
      agentCaps.set(
        agent.id,
        capPeriods.map((period) => {
          const name = `${agent.id}:${period}`;
          caps.set(name, { period, ...use[period] });
          return name;
        }),
      );
    }
    const [anyAgent] = team;
    for (const { item } of planned) {
      const own = await options.caps.issueCaps(floorId, item.issue);
      const held = capPeriods.filter((period) => own[period] !== null);
      if (held.length === 0 || anyAgent === undefined) {
        continue;
      }
      const use = await options.caps.capUse({
        floorId,
        agentId: anyAgent.id,
        issue: item.issue,
      });
      issueCaps.set(
        item.issue,
        new Map(
          held.map((period) => {
            const name = `#${String(item.issue)}:${period}`;
            caps.set(name, { period, ...use[period] });
            return [period, name];
          }),
        ),
      );
    }
    const capsOf = (issue: number, agentId: string): string[] => {
      const own = issueCaps.get(issue);
      return capPeriods.flatMap((period, index) => {
        const name = own?.get(period) ?? agentCaps.get(agentId)?.[index];
        return name === undefined ? [] : [name];
      });
    };

    const sandboxes = Math.max(
      1,
      Math.min(limit, floor?.concurrencyLimit ?? limit),
    );
    const opening = await options.workHours.openings(floorId);
    const only = (stage: Stage): AgentRecord[] => {
      const there = team.filter(
        (agent) => agent.stage === stage && takesWork(agent),
      );
      return there.length === 1 ? there : [];
    };

    /** The time and tokens at one level of what past issues took. */
    const atLevel = (level: "middle" | "high") => {
      let tokens = 0;
      const issues = planned.map((issue, index): IssueLeft => {
        const { item, usual, path, times, reviewers } = issue;
        const { stages: usually } = usual;
        const shares = stages.reduce(
          (total, stage) => total + usually[stage].tokenShare,
          0,
        );
        const stageMs = (stage: Stage) =>
          usual.workMs[level] * usually[stage].timeShare;
        // Tokens no Stage's Agent is known to have used go by the time.
        const stageTokens = (stage: Stage) =>
          usual.tokens[level] *
          (shares === 0
            ? usually[stage].timeShare
            : usually[stage].tokenShare / shares);
        const remaining = stagesLeft(path.at, times, usual, stageMs);
        const last = times.at(-1);
        return {
          issue: item.issue,
          dependsOn: batch.onePullRequest
            ? planned.slice(0, index).map((each) => each.item.issue)
            : item.dependsOn,
          agents: issue.agents,
          anyway: issue.anyway,
          underWay: running && path.at !== null && times.length > 0,
          running: running && last?.status === "running",
          stages: [...remaining].map(([stage, share]) => {
            const used = stageTokens(stage) * share;
            tokens += used;
            const by =
              stage === "work"
                ? ["worker"]
                : stage === "review"
                  ? reviewers
                  : only(stage).map(({ id }) => id);
            return {
              ms: stageMs(stage) * share,
              tokens: by.map((agentId) => ({
                agentId,
                tokens: used / by.length,
              })),
            };
          }),
        };
      });
      const timeline = playOut(issues, {
        at,
        sandboxes,
        opening,
        caps,
        capsOf,
      });
      return timeline === undefined
        ? undefined
        : { ...timeline, tokens: Math.round(tokens) };
    };
    const middle = atLevel("middle");
    const high = atLevel("high");
    if (middle === undefined || high === undefined) {
      return { known: false, why: "too_long", sizes: [] };
    }
    const range = (a: number, b: number): ForecastRange => ({
      low: Math.min(a, b),
      high: Math.max(a, b),
    });
    return {
      known: true,
      time: range(middle.ms, high.ms),
      tokens: range(middle.tokens, high.tokens),
      delays: [...new Set([...middle.delays, ...high.delays])],
      unsized,
    };
  };

  const issuesOf = (plan: Pick<PlanContent, "items">): number[] =>
    plan.items.map(({ issue }) => issue);

  return {
    async ofBatch(batch, plan) {
      if (batch.status === "finished") {
        return undefined;
      }
      const at = now();
      const paths: ReadonlyMap<number, IssuePath> =
        batch.status === "in_progress"
          ? await pathsOf(batch, issuesOf(plan), at)
          : new Map<number, IssuePath>();
      const { ownerMs, waiting } = spentOf(paths);
      return {
        forecast: await forecast(batch, plan.items, paths, at),
        owner: { waitedMs: ownerMs, waiting: [...waiting] },
      };
    },

    async spent(batch, plan) {
      return spentOf(
        await pathsOf(batch, issuesOf(plan), batch.finishedAt ?? now()),
      );
    },
  };
}
