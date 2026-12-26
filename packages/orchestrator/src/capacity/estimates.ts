import {
  estimateDays,
  estimateIssues,
  stageOfLabel,
  stages,
  type IssueSize,
  type Stage,
  type TokenUsageRow,
} from "@ai-office/shared";

import type { ScorecardStore } from "../scorecard/store.ts";
import type { IssueKey, WorkQueueStore } from "../work/store.ts";

// What an issue of each Size usually takes (Capacity and forecasts PRD,
// FR-230), worked out from finished issues: those merged in the last 90
// days, as the Scorecard recorded them, so one handed to the Owner and
// never merged does not count. Tokens are the AI Gateway's own records,
// input and output, by every Agent on the issue, as an issue's Token Cap
// counts them. Working time is how long its pieces of work ran, by the work
// queue: waiting for the Owner, a cap or a sandbox is time in no piece of
// work. An issue with no recorded tokens or time says nothing and is left
// out. No model is called.

const dayMs = 24 * 60 * 60 * 1000;

/** The middle of past issues, and what 80% of them stayed within. */
export interface Levels {
  readonly middle: number;
  readonly high: number;
}

/** One Stage's part in the usual issue. */
export interface UsualStage {
  /** Its share of the issue's tokens and of its time, 0 to 1. */
  readonly tokenShare: number;
  readonly timeShare: number;
  /** How many times an issue goes through it: 1 or more. */
  readonly runs: number;
  /** What the Agent there that used most used, at the 80% level. */
  readonly agentTokens: number;
}

/** What an issue of one Size usually takes. */
export interface UsualWork {
  /** Whose issues it comes from: the Floor's, or else the Office's. */
  readonly from: "floor" | "office";
  /** How many. */
  readonly issues: number;
  readonly tokens: Levels;
  readonly workMs: Levels;
  readonly stages: Readonly<Record<Stage, UsualStage>>;
}

export interface Estimates {
  /**
   * What an issue of `size` usually takes: from the Floor's finished
   * issues of it when there are at least 10, otherwise from the Office's
   * when there are, otherwise undefined.
   */
  forSize(floorId: string, size: IssueSize): Promise<UsualWork | undefined>;
}

export interface EstimatesOptions {
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly work: Pick<WorkQueueStore, "workTimes">;
  /** The AI Gateway's request history, as Token Caps read it. */
  readonly usage: (from: Date, to: Date) => Promise<TokenUsageRow[]>;
  readonly now?: () => Date;
  /** How long what past issues took is kept; five minutes by default. */
  readonly keepMs?: number;
}

/** The value that `share` of `values` are within: the nearest rank. */
export function levelOf(values: readonly number[], share: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

const levels = (values: readonly number[]): Levels => ({
  middle: levelOf(values, 0.5),
  high: levelOf(values, 0.8),
});

/** One finished issue: what it took, and at which Stages. */
interface FinishedIssue extends IssueKey {
  readonly size: IssueSize;
  readonly tokens: number;
  readonly workMs: number;
  readonly stages: Readonly<
    Record<
      Stage,
      {
        readonly tokens: number;
        readonly agentTokens: number;
        readonly workMs: number;
        readonly runs: number;
      }
    >
  >;
}

const keyOf = ({ floorId, issue }: IssueKey): string =>
  `${floorId}#${String(issue)}`;

const byStage = <Value>(
  of: (stage: Stage) => Value,
): Readonly<Record<Stage, Value>> =>
  Object.fromEntries(stages.map((stage) => [stage, of(stage)])) as Record<
    Stage,
    Value
  >;

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

function usualOf(
  from: UsualWork["from"],
  finished: readonly FinishedIssue[],
): UsualWork {
  const allTokens = sum(finished.map(({ tokens }) => tokens));
  const allMs = sum(finished.map(({ workMs }) => workMs));
  return {
    from,
    issues: finished.length,
    tokens: levels(finished.map(({ tokens }) => tokens)),
    workMs: levels(finished.map(({ workMs }) => workMs)),
    stages: byStage((stage) => {
      const parts = finished.map((issue) => issue.stages[stage]);
      const through = parts.filter(({ runs }) => runs > 0);
      return {
        tokenShare: sum(parts.map(({ tokens }) => tokens)) / allTokens,
        timeShare: sum(parts.map(({ workMs }) => workMs)) / allMs,
        runs:
          through.length === 0
            ? 1
            : sum(through.map(({ runs }) => runs)) / through.length,
        agentTokens: levelOf(
          parts.map(({ agentTokens }) => agentTokens),
          0.8,
        ),
      };
    }),
  };
}

export function createEstimates(options: EstimatesOptions): Estimates {
  const now = options.now ?? (() => new Date());
  const keepMs = options.keepMs ?? 5 * 60 * 1000;

  const read = async (at: Date): Promise<FinishedIssue[]> => {
    const since = new Date(at.getTime() - estimateDays * dayMs);
    const merged = new Map<
      string,
      IssueKey & { size: IssueSize; stageOf: Map<string, Stage> }
    >();
    // The end of the range is not in it, and one may have ended just now.
    for (const entry of await options.scorecards.list(
      since,
      new Date(at.getTime() + 1),
    )) {
      if (entry.outcome !== "merged" || entry.size === null) {
        continue;
      }
      const key = keyOf(entry);
      const issue = merged.get(key) ?? {
        floorId: entry.floorId,
        issue: entry.issue,
        size: entry.size,
        stageOf: new Map<string, Stage>(),
      };
      issue.stageOf.set(entry.agentId, entry.stage);
      merged.set(key, issue);
    }
    if (merged.size === 0) {
      return [];
    }
    const times = await options.work.workTimes([...merged.values()], at);
    // An issue that ended in the 90 days may have begun before them.
    const began = Math.min(
      since.getTime(),
      ...times.flatMap(({ firstStartedAt }) =>
        firstStartedAt === null ? [] : [firstStartedAt.getTime()],
      ),
    );
    const usage = new Map<string, TokenUsageRow[]>();
    for (const row of await options.usage(new Date(began), at)) {
      if (row.floorId === null || row.issue === null) {
        continue;
      }
      const key = keyOf({ floorId: row.floorId, issue: row.issue });
      if (merged.has(key)) {
        usage.set(key, [...(usage.get(key) ?? []), row]);
      }
    }
    return [...merged].flatMap(([key, { floorId, issue, size, stageOf }]) => {
      const rows = usage.get(key) ?? [];
      const ran = times.filter(
        (time) =>
          keyOf(time) === key &&
          time.firstStartedAt !== null &&
          stageOfLabel(time.stage) !== undefined,
      );
      const tokens = sum(rows.map(({ totals }) => totals.tokens));
      const workMs = sum(ran.map((time) => time.workedMs));
      if (tokens === 0 || workMs === 0) {
        return [];
      }
      return [
        {
          floorId,
          issue,
          size,
          tokens,
          workMs,
          stages: byStage((stage) => {
            const byAgent = new Map<string, number>();
            for (const { agentId, totals } of rows) {
              if (agentId !== null && stageOf.get(agentId) === stage) {
                byAgent.set(
                  agentId,
                  (byAgent.get(agentId) ?? 0) + totals.tokens,
                );
              }
            }
            const at = ran.filter((time) => stageOfLabel(time.stage) === stage);
            return {
              tokens: sum([...byAgent.values()]),
              agentTokens: Math.max(0, ...byAgent.values()),
              workMs: sum(at.map((time) => time.workedMs)),
              runs: at.length,
            };
          }),
        },
      ];
    });
  };

  let kept: { until: number; finished: Promise<FinishedIssue[]> } | undefined;
  const finishedIssues = (): Promise<FinishedIssue[]> => {
    const at = now();
    if (kept === undefined || kept.until <= at.getTime()) {
      const finished = read(at);
      const next = { until: at.getTime() + keepMs, finished };
      kept = next;
      // One that failed is read again when next asked for.
      finished.catch(() => {
        if (kept === next) {
          kept = undefined;
        }
      });
    }
    return kept.finished;
  };

  return {
    async forSize(floorId, size) {
      const ofSize = (await finishedIssues()).filter(
        (issue) => issue.size === size,
      );
      const onFloor = ofSize.filter((issue) => issue.floorId === floorId);
      if (onFloor.length >= estimateIssues) {
        return usualOf("floor", onFloor);
      }
      return ofSize.length >= estimateIssues
        ? usualOf("office", ofSize)
        : undefined;
    },
  };
}
