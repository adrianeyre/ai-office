import type { EventBus } from "@ai-office/events";
import {
  issuesInWords,
  openDecisionPath,
  plainLine,
  progressFinishedDays,
  type OpenDecision,
  type PipelineStage,
  type Progress,
  type ProgressItem,
} from "@ai-office/shared";

import type { BatchStore } from "../batches/store.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { InFlightIssue, StatusReports } from "../manager/report.ts";

// **Check on progress** (Manager Screen PRD, FR-484): the Floor's status
// report as the Owner reads it, with no question asked: what is running,
// what is blocked and what it waits for, with a link to act on it, and what
// finished in the last week. From the same report "status" writes.

/** What happens to an issue at a stage, in plain words. */
const stageWords: Readonly<Record<PipelineStage, string>> = {
  "needs-work": "being written",
  "needs-review": "being reviewed",
  "needs-qa": "being tested",
  "needs-docs": "having its documents updated",
  "ready-to-merge": "ready to merge",
  "needs-human": "waiting for you",
};

const inFlightWords = (item: InFlightIssue): string => {
  const what = stageWords[item.stage];
  switch (item.status) {
    case "running":
      return item.agentName === null
        ? `It is ${what}.`
        : `It is ${what}, by ${item.agentName}.`;
    case "queued":
      return `It is next to be worked${item.agentName === null ? "" : ` by ${item.agentName}`}.`;
    case "waiting":
      return item.stage === "ready-to-merge"
        ? "It is ready, and waits for its checks."
        : "It waits for its turn.";
  }
};

export async function composeProgress(options: {
  readonly floor: FloorRecord;
  readonly reports: Pick<StatusReports, "compose">;
  readonly decisions: readonly OpenDecision[];
  readonly events: Pick<EventBus, "history">;
  readonly batches: Pick<BatchStore, "list" | "latestPlan">;
  readonly now: Date;
}): Promise<Progress> {
  const { floor, decisions } = options;
  const report = await options.reports.compose(floor.id);
  const actionFor = (decision: OpenDecision) => ({
    label: "Decide",
    href: openDecisionPath(floor.id, decision.id),
  });
  const running = report.inFlight.map((item): ProgressItem => ({
    issue: item.issue,
    title: item.title === null ? null : plainLine(item.title),
    url: item.url,
    detail: inFlightWords(item),
    action: null,
  }));
  const titles = new Map<number, string>();
  for (const batch of await options.batches.list(floor.id, 20)) {
    for (const item of (await options.batches.latestPlan(batch.id))?.items ??
      []) {
      titles.set(item.issue, plainLine(item.title));
    }
  }
  for (const item of [
    ...report.inFlight,
    ...report.blocked,
    ...report.needsOwner,
  ]) {
    if (item.issue !== null && item.title !== null) {
      titles.set(item.issue, plainLine(item.title));
    }
  }
  const blocked: ProgressItem[] = [
    ...decisions
      .filter(({ round }) => round === null)
      .map((decision): ProgressItem => ({
        issue: decision.issue?.number ?? null,
        title:
          decision.issue === null
            ? null
            : (titles.get(decision.issue.number) ?? null),
        url: decision.issue?.url ?? null,
        detail:
          decision.plan === null
            ? `It waits for you: ${decision.line}`
            : `${issuesInWords(decision.plan.issues)}: ${decision.line}`,
        action: actionFor(decision),
      })),
    ...report.blocked.map((item): ProgressItem => ({
      issue: item.issue,
      title: item.title === null ? null : plainLine(item.title),
      url: item.url,
      detail: `It is stuck: ${item.why}.`,
      // Its Agent may be paused, or its work may have to be started again.
      action: {
        label: "See its team",
        href: `/floor-settings/${encodeURIComponent(floor.id)}`,
      },
    })),
  ];
  const merged = await options.events.history({
    filter: { floorId: floor.id, types: ["pull_request.merged"] },
    from: new Date(options.now.getTime() - progressFinishedDays * 86_400_000),
    limit: 50,
  });
  const finished = merged.flatMap(({ event }): ProgressItem[] =>
    event.type === "pull_request.merged"
      ? [
          {
            issue: event.issue,
            title: titles.get(event.issue) ?? null,
            url: event.url,
            detail: `Merged, as pull request #${String(event.pullRequest)}.`,
            action: null,
          },
        ]
      : [],
  );
  return { running, blocked, finished, githubError: report.githubError };
}
