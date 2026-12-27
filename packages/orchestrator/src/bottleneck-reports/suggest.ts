import {
  issueSizeLabels,
  issueSizes,
  maxRoundCap,
  minWaitingShare,
  waitingPlaces,
  waitingPlaceText,
  waitText,
  type BottleneckFigures,
  type BottleneckSuggestion,
  type IssueSize,
  type ReportStage,
  type WaitingPlace,
} from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { Course, Stretch } from "./course.ts";
import { lengthOf, tooFewIssues, type FinishedIssue } from "./week.ts";

// The one change a report suggests (Bottleneck Report PRD, FR-521), by fixed
// rules, for where issues waited longest:
//
// - for a sandbox Stage, while the Floor worked as many issues at once as
//   its concurrency limit lets it: a higher limit;
// - for a sandbox Stage, mostly by issues of a Size one of its idle Agents
//   does not take: letting that Agent take it;
// - otherwise for a sandbox Stage: one more Agent in its Role;
// - for the Owner, mostly by issues that reached the Round Cap: a higher
//   Round Cap.
//
// Anything else has no setting that would shorten it: a review round starts
// whatever the limits and is every required reviewer's, so neither another
// reviewer nor a limit would, and the Owner answers when they can.

/** The Stages worked in sandboxes, which a concurrency limit holds back. */
const sandboxStages: readonly ReportStage[] = ["work", "qa", "docs"];
/** The highest concurrency limit a Floor may have. */
const maxConcurrency = 100;
/** How many rounds more a higher Round Cap gives. */
const moreRounds = 2;
/** An Agent that worked less of the week than this has room for more. */
const idleShare = 0.5;

export interface SuggestInput {
  readonly floor: Pick<
    FloorRecord,
    "roundCap" | "concurrencyLimit" | "mostAgents"
  >;
  readonly agents: readonly Pick<
    AgentRecord,
    | "id"
    | "name"
    | "role"
    | "stage"
    | "enabled"
    | "leavingAt"
    | "contractor"
    | "sizes"
  >[];
  readonly roleName: (role: string) => string;
  readonly issues: readonly FinishedIssue[];
  readonly figures: BottleneckFigures;
  /** Every issue the Floor worked meanwhile, finished or not. */
  readonly courses: readonly Course[];
  readonly week: { readonly from: Date; readonly to: Date };
}

export type Suggested =
  { readonly suggestion: BottleneckSuggestion } | { readonly none: string };

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

const percent = (share: number): string =>
  `${String(Math.round(share * 100))}%`;

const isSandboxStage = (place: WaitingPlace | null): place is ReportStage =>
  sandboxStages.some((stage) => stage === place);

/** The most of `parts` by weight, and its share of them all. */
function largest<Key>(
  parts: readonly (readonly [Key, number])[],
): { readonly key: Key; readonly share: number } | undefined {
  const totals = new Map<Key, number>();
  for (const [key, weight] of parts) {
    totals.set(key, (totals.get(key) ?? 0) + weight);
  }
  const all = sum([...totals.values()]);
  const [most] = [...totals].toSorted(([, a], [, b]) => b - a);
  return most === undefined || all === 0
    ? undefined
    : { key: most[0], share: most[1] / all };
}

/** How much of `waits` passed while `limit` sandboxes ran at once. */
function timeAtLimit(
  waits: readonly Stretch[],
  courses: readonly Course[],
  limit: number,
): number {
  const changes = courses
    .flatMap(({ stretches }) => stretches)
    .filter(({ place, working }) => working && isSandboxStage(place))
    .flatMap(({ from, to }) => [
      { at: from, by: 1 },
      { at: to, by: -1 },
    ])
    .toSorted((a, b) => a.at - b.at || a.by - b.by);
  let running = 0;
  let full: number | undefined;
  let total = 0;
  for (const { at, by } of changes) {
    running += by;
    if (running >= limit) {
      full ??= at;
    } else if (full !== undefined) {
      const began = full;
      total += sum(
        waits.map(({ from, to }) =>
          Math.max(0, Math.min(to, at) - Math.max(from, began)),
        ),
      );
      full = undefined;
    }
  }
  return total;
}

export function suggest(input: SuggestInput): Suggested {
  const { floor, figures, issues } = input;
  if (tooFewIssues(figures)) {
    return { none: "There was too little work to compare." };
  }
  const [aimsAt] = waitingPlaces.toSorted(
    (a, b) => figures.waiting[b].totalMs - figures.waiting[a].totalMs,
  );
  if (aimsAt === undefined) {
    return { none: "Nothing waited." };
  }
  const waited = figures.waiting[aimsAt];
  const share = figures.totalMs === 0 ? 0 : waited.totalMs / figures.totalMs;
  if (share < minWaitingShare) {
    return { none: "No one wait held issues up much." };
  }
  const longest = `Issues waited longest ${waitingPlaceText(aimsAt)}: ${waitText(waited.medianMs)} for the middle one, and ${percent(share)} of all their time.`;
  const nothing = (why: string): Suggested => ({ none: `${longest} ${why}` });

  if (aimsAt === "owner") {
    const capped = sum(
      issues
        .filter(({ course }) => course.rounds.review >= floor.roundCap)
        .flatMap(({ course }) => course.stretches)
        .filter(
          ({ place, sentFrom }) => place === "owner" && sentFrom === "review",
        )
        .map(lengthOf),
    );
    const atCap = capped / waited.totalMs;
    if (atCap <= 0.5 || floor.roundCap >= maxRoundCap) {
      return nothing("No setting would change that.");
    }
    return {
      suggestion: {
        kind: "round_cap",
        aimsAt,
        why: `${longest} ${percent(atCap)} of that was issues that had reached the Round Cap.`,
        from: floor.roundCap,
        to: Math.min(maxRoundCap, floor.roundCap + moreRounds),
      },
    };
  }
  if (!isSandboxStage(aimsAt)) {
    return nothing("No setting would change that.");
  }

  const team = input.agents.filter(
    ({ stage, enabled, leavingAt, contractor }) =>
      stage === aimsAt && enabled && leavingAt === null && contractor === null,
  );
  const waits = issues.map(({ size, roles, course }) => {
    const stretches = course.stretches.filter(
      ({ place, working }) => place === aimsAt && !working,
    );
    return {
      size,
      role: roles[aimsAt],
      stretches,
      ms: sum(stretches.map(lengthOf)),
    };
  });

  const limit = floor.concurrencyLimit;
  const sandboxed = input.agents.filter(
    ({ stage, enabled, leavingAt }) =>
      stage !== null && isSandboxStage(stage) && enabled && leavingAt === null,
  ).length;
  if (limit !== null) {
    const atLimit =
      timeAtLimit(
        waits.flatMap(({ stretches }) => stretches),
        input.courses,
        limit,
      ) / waited.totalMs;
    if (atLimit >= 0.5) {
      return limit >= maxConcurrency || limit >= sandboxed
        ? nothing(
            "The Floor worked as many at once as both its concurrency limit and its Agents allow, so no one change would shorten it.",
          )
        : {
            suggestion: {
              kind: "concurrency_limit",
              aimsAt,
              why: `${longest} For ${percent(atLimit)} of that the Floor worked as many issues at once as its limit lets it.`,
              from: limit,
              to: limit + 1,
            },
          };
    }
  }

  const role =
    largest(
      waits.flatMap(({ role: worked, ms }) =>
        worked !== undefined && team.some((agent) => agent.role === worked)
          ? [[worked, ms] as const]
          : [],
      ),
    )?.key ?? team[0]?.role;
  if (role === undefined) {
    return nothing("It has no Agent at work there to add to.");
  }
  const inRole = team.filter((agent) => agent.role === role);
  const agentsText = `${String(inRole.length)} ${inRole.length === 1 ? "Agent" : "Agents"}`;

  // Issues of one Size, while an Agent that does not take it had room.
  const ofSize = largest<IssueSize | null>(
    waits.map(({ size, ms }) => [size, ms] as const),
  );
  if (ofSize !== undefined && ofSize.key !== null && ofSize.share > 0.5) {
    const size = ofSize.key;
    const weekMs = input.week.to.getTime() - input.week.from.getTime();
    const busy = (agentId: string): number =>
      sum(
        input.courses
          .flatMap(({ stretches }) => stretches)
          .filter((stretch) => stretch.working && stretch.agentId === agentId)
          .map(({ from, to }) =>
            Math.max(
              0,
              Math.min(to, input.week.to.getTime()) -
                Math.max(from, input.week.from.getTime()),
            ),
          ),
      ) / weekMs;
    const [idle] = inRole
      .filter(
        (agent) => !agent.sizes.includes(size) && busy(agent.id) < idleShare,
      )
      .toSorted((a, b) => busy(a.id) - busy(b.id));
    // When none of them takes it, they all do (FR-133).
    if (
      idle !== undefined &&
      inRole.some((agent) => agent.sizes.includes(size))
    ) {
      return {
        suggestion: {
          kind: "agent_sizes",
          aimsAt,
          why: `${longest} ${percent(ofSize.share)} of that was ${issueSizeLabels[size].toLowerCase()} issues, which ${idle.name} does not take, and ${idle.name} worked ${percent(busy(idle.id))} of the week.`,
          agentId: idle.id,
          agentName: idle.name,
          from: [...idle.sizes],
          to: issueSizes.filter(
            (each) => each === size || idle.sizes.includes(each),
          ),
        },
      };
    }
  }

  // Counted as the Floor's "Most Agents" is: all but the Manager.
  const staying = input.agents.filter(
    ({ stage, leavingAt }) => stage !== null && leavingAt === null,
  ).length;
  if (floor.mostAgents !== null && staying >= floor.mostAgents) {
    return nothing(
      `The Floor has as many Agents as its “Most Agents” setting lets it, so none is suggested.`,
    );
  }
  const count = input.agents.filter(
    (agent) => agent.role === role && agent.leavingAt === null,
  ).length;
  return {
    suggestion: {
      kind: "add_agent",
      aimsAt,
      why: `${longest} The ${input.roleName(role)} Role has ${agentsText} at work.`,
      role,
      roleName: input.roleName(role),
      from: count,
      to: count + 1,
    },
  };
}
