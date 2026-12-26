import {
  capPeriods,
  neverEnough,
  periodBounds,
  type CapUse,
  type HeadroomWait,
  type IssueSize,
  type PeriodCapUse,
  type Stage,
  type TokenUsageRow,
} from "@ai-office/shared";

import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { TokenCapService } from "../caps/token-caps.ts";
import type { FloorStore } from "../floors/store.ts";
import { reviewersFor, takesWork } from "../manager/dispatch.ts";
import type { IssueKey, WorkItem, WorkQueueStore } from "../work/store.ts";
import type { Estimates, UsualWork } from "./estimates.ts";

// The Headroom Check (Capacity and forecasts PRD, FR-231, FR-232): whether
// there is room for an issue whose first work is about to start. Its
// estimate, the tokens 80% of finished issues of its Size stayed within,
// must fit what is left of every Token Cap that applies:
//
// - its work Agent's daily and monthly caps in force (the issue's own, when
//   it has one), which must hold the whole estimate;
// - those of the Agents every issue on the Floor goes through: its required
//   reviewers, and the QA or docs Agent when there is only one. Each needs
//   room for the part such an Agent usually has in an issue.
//
// What issues already under way may still need (their estimates, less what
// they have used, since that is already counted against the caps) is set
// aside first, so two issues never claim the same room. An issue without a
// Size, or of a Size with too few finished issues, is not measured against
// caps. Either way an AI Account must be able to serve the work Agent's
// Model now.

/** What the AI Accounts say of an Agent's Model. */
export type AgentAvailability =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly why: string;
      readonly until?: Date;
    };

export interface HeadroomOptions {
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly caps: Pick<TokenCapService, "capUse">;
  readonly work: Pick<WorkQueueStore, "active" | "workTimes">;
  readonly estimates: Estimates;
  /** An issue's Size, from its triage; null when it has none. */
  readonly sizeOf: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /** The AI Gateway's request history, as Token Caps read it. */
  readonly usage: (from: Date, to: Date) => Promise<TokenUsageRow[]>;
  /** Whether an AI Account can serve the Agent's Model now. */
  readonly available: (agent: AgentRecord) => Promise<AgentAvailability>;
  readonly now?: () => Date;
}

export interface Headroom {
  /** Whether an issue's first work has started. */
  underWay(issue: IssueKey): Promise<boolean>;
  /** What the issue's first work, by `agentId`, lacks; none when it fits. */
  lacking(work: WorkItem): Promise<HeadroomWait | undefined>;
}

/** An issue under way, with what it may still need. */
interface UnderWay extends IssueKey {
  readonly usual: UsualWork;
  /** The Agent at its work Stage. */
  readonly workAgentId: string | null;
  readonly usedBy: (agentId?: string) => number;
}

export function createHeadroom(options: HeadroomOptions): Headroom {
  const now = options.now ?? (() => new Date());

  const usualFor = async ({
    floorId,
    issue,
  }: IssueKey): Promise<UsualWork | undefined> => {
    const size = await options.sizeOf(floorId, issue);
    return size === null ? undefined : options.estimates.forSize(floorId, size);
  };

  /** The other issues begun and still queued or running, with estimates. */
  const othersUnderWay = async (work: WorkItem): Promise<UnderWay[]> => {
    const at = now();
    const active = (await options.work.active()).filter(
      (item) => item.floorId === work.floorId && item.issue !== work.issue,
    );
    const issues = [...new Set(active.map(({ issue }) => issue))].map(
      (issue) => ({ floorId: work.floorId, issue }),
    );
    const times = (await options.work.workTimes(issues, at)).filter(
      ({ firstStartedAt }) => firstStartedAt !== null,
    );
    const begun = issues.filter(({ issue }) =>
      times.some((time) => time.issue === issue),
    );
    if (begun.length === 0) {
      return [];
    }
    const from = Math.min(
      ...times.map(({ firstStartedAt }) => (firstStartedAt ?? at).getTime()),
    );
    // The end of the range is not in it: count what started just now.
    const rows = (
      await options.usage(new Date(from), new Date(at.getTime() + 1))
    ).filter(({ floorId }) => floorId === work.floorId);
    return (
      await Promise.all(
        begun.map(async (key) => {
          const usual = await usualFor(key);
          return usual === undefined
            ? []
            : [
                {
                  ...key,
                  usual,
                  workAgentId:
                    times.findLast(
                      ({ issue, stage }) =>
                        issue === key.issue && stage === "needs-work",
                    )?.agentId ?? null,
                  usedBy: (agentId?: string) =>
                    rows
                      .filter(
                        (row) =>
                          row.issue === key.issue &&
                          (agentId === undefined || row.agentId === agentId),
                      )
                      .reduce((total, { totals }) => total + totals.tokens, 0),
                },
              ];
        }),
      )
    ).flat();
  };

  /** The Agents besides `workAgent` that every issue goes through. */
  const passedThrough = (
    team: readonly AgentRecord[],
    requiredReviewers: readonly string[],
    size: IssueSize | null,
    workAgentId: string,
  ): { readonly agent: AgentRecord; readonly stage: Stage }[] => {
    const reviewers = reviewersFor(requiredReviewers, team, size).flatMap(
      (id) => team.filter((agent) => agent.id === id),
    );
    const only = (["qa", "docs"] as const).flatMap((stage) => {
      const there = team.filter(
        (agent) => agent.stage === stage && takesWork(agent),
      );
      const [agent] = there;
      return agent === undefined || there.length > 1 ? [] : [{ agent, stage }];
    });
    return [
      ...reviewers.map((agent) => ({ agent, stage: "review" as const })),
      ...only,
    ].filter(({ agent }) => agent.id !== workAgentId);
  };

  /** The cap with no room for `estimate`; the hardest to wait for. */
  const short = (
    agent: AgentRecord,
    estimate: number,
    use: PeriodCapUse,
    setAside: (use: CapUse) => number,
  ): Extract<HeadroomWait, { lacks: "tokens" }>[] =>
    capPeriods.flatMap((period) => {
      const inForce = use[period];
      const left = Math.max(0, inForce.cap - inForce.used - setAside(inForce));
      return estimate <= left
        ? []
        : [
            {
              lacks: "tokens" as const,
              agentId: agent.id,
              agentName: agent.name,
              estimate,
              level: inForce.level,
              period,
              cap: inForce.cap,
              left,
              resetsAt: periodBounds(period, now()).to.toISOString(),
            },
          ];
    });

  return {
    async underWay(issue) {
      return (await options.work.workTimes([issue], now())).some(
        ({ firstStartedAt }) => firstStartedAt !== null,
      );
    },

    async lacking(work) {
      const { floorId, issue, agentId } = work;
      const [floor, team] = await Promise.all([
        options.floors.get(floorId),
        options.agents.list(floorId),
      ]);
      const agent = team.find(({ id }) => id === agentId);
      if (floor === undefined || agent === undefined) {
        return undefined;
      }
      const usual = await usualFor(work);
      if (usual !== undefined) {
        const others = await othersUnderWay(work);
        const lacks = short(
          agent,
          usual.tokens.high,
          await options.caps.capUse({ floorId, agentId: agent.id, issue }),
          // An issue's own cap is for it alone.
          ({ level }) =>
            level === "issue"
              ? 0
              : others
                  .filter(({ workAgentId }) => workAgentId === agent.id)
                  .reduce(
                    (total, other) =>
                      total +
                      Math.max(0, other.usual.tokens.high - other.usedBy()),
                    0,
                  ),
        );
        for (const { agent: next, stage } of passedThrough(
          team,
          floor.requiredReviewerAgentIds,
          await options.sizeOf(floorId, issue),
          agent.id,
        )) {
          const use = await options.caps.capUse({
            floorId,
            agentId: next.id,
            issue,
          });
          lacks.push(
            ...short(
              next,
              usual.stages[stage].agentTokens,
              use,
              ({ level }) =>
                level === "issue"
                  ? 0
                  : others.reduce(
                      (total, other) =>
                        total +
                        Math.max(
                          0,
                          other.usual.stages[stage].agentTokens -
                            other.usedBy(next.id),
                        ),
                      0,
                    ),
              // Its issue's cap was checked with the whole estimate above.
            ).filter(({ level }) => level !== "issue"),
          );
        }
        // One waiting cannot help with comes first, then the last to reset.
        const [worst] = lacks.sort(
          (a, b) =>
            Number(neverEnough(b)) - Number(neverEnough(a)) ||
            b.resetsAt.localeCompare(a.resetsAt),
        );
        if (worst !== undefined) {
          return worst;
        }
      }
      const account = await options.available(agent);
      return account.available
        ? undefined
        : {
            lacks: "account",
            agentId: agent.id,
            agentName: agent.name,
            estimate: usual?.tokens.high ?? null,
            why: account.why,
            until: account.until?.toISOString() ?? null,
          };
    },
  };
}
