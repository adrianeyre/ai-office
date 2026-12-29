import type { EventType } from "@ai-office/events/schema";
import {
  batchDetailSchema,
  batchListSchema,
  amendSpecText,
  batchStatusLabels,
  durationText,
  estimateDays,
  estimateIssues,
  forecastText,
  timeRangeText,
  tokenRangeText,
  tokensShort,
  maxPlanAnnotationLength,
  maxPlanChangeRequestLength,
  planFindingKindLabels,
  wrapUpOutcomeLabels,
  type Acknowledgement,
  type Batch,
  type BatchDetail,
  type BatchForecast,
  type ForecastDelay,
  type ForecastResult,
  type Floor,
  type IssueSize,
  type Plan,
  type PlanCheck,
  type PlanItem,
  type WrapUp,
  type WrapUpDesignCheck,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  Check,
  MessageSquareReply,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { Select } from "@/components/ui/select.tsx";
import { LoadingMessage, Spinner } from "@/components/ui/spinner.tsx";
import { cn } from "@/lib/utils.ts";

import { AgentLink } from "./agent-link.tsx";
import { getJson, postJson, readApiError } from "./api.ts";
import { formatMoney, useMoney } from "./money.ts";
import {
  deploymentEventTypes,
  mergedIssuesQuery,
  ReachedEnvironments,
} from "./deployments.tsx";
import { useEventStream } from "./event-stream.ts";
import { agentsQuery, floorQuery } from "./floors.ts";
import { GrillingWhiteboard } from "./grilling.tsx";
import { OffShiftNote, StartAnyway } from "./held-work.tsx";
import { JointBatches, useJointOfBatches } from "./joint-batches.tsx";
import { rolesQuery } from "./role-library.tsx";
import { sessionQuery } from "./session.ts";
import { wallBoardQuery } from "./wall-board.ts";

// A Floor's whiteboard (PRD FR-25.3, FR-58): the Plans of its Batches,
// current and past, each with every version. The latest version of a Plan
// awaiting approval can be edited here (move its issues up and down, drop
// some, write a note on any) and saved, and the Manager replans it as the
// next version; or the Owner can ask for changes in a note (Steering work
// in flight PRD, FR-188), which the Manager replans against as the next
// version, showing the note; or approved, and its work starts in its order. An issue
// the Plan gives several work Roles shows them in the order they take
// turns on its branch, and they can be reordered or removed too (FR-25
// (1)). The Kickoff's acknowledgements fill it in as each assigned Agent
// gives one, "OK" or a concern (FR-25.2), and a finished Batch shows its
// Wrap-up's results: each issue's outcome and pull request, rounds, tokens
// and estimated cost (FR-25.6). Batches change live, as their events
// arrive. While a Grilling Session runs, it also shows the session's live
// outline and the decisions settled so far (FR-80). This 2D page holds the
// panel; the Joint Batches the Floor is part of stand above its own Batches
// (their PRD, FR-335), and a Batch that works a part of one says so. The meeting-room whiteboard in the 3D office opens the same one.

const batchesUrl = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/batches`;

/** A Floor's Batches, newest first (`GET /api/floors/:floorId/batches`). */
export const batchesQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "batches"],
    queryFn: () => getJson(batchesUrl(floorId), batchListSchema),
  });

/** One Batch, with every version of its Plan. */
export const batchQuery = (floorId: string, batchId: number) =>
  queryOptions({
    queryKey: ["floors", floorId, "batches", batchId],
    queryFn: () =>
      getJson(`${batchesUrl(floorId)}/${String(batchId)}`, batchDetailSchema),
  });

/** The events that change a Floor's Batches. */
const batchEventTypes: readonly EventType[] = [
  "batch.planned",
  "plan.checked",
  "plan.changes_requested",
  "batch.approved",
  "batch.started",
  "batch.kickoff_started",
  "batch.acknowledged",
  "batch.kickoff_ended",
  "batch.finished",
  // What a Forecast goes by (Capacity and forecasts PRD, FR-242).
  "issue.label_changed",
  "issue.triaged",
  "pull_request.merged",
  ...deploymentEventTypes,
  "notice.raised",
  "agent.queue_changed",
  "cap.reached",
  "config.changed",
];

/** The Batch the whiteboard opens on: the newest awaiting approval, or else the newest. */
export const currentBatch = (batches: readonly Batch[]): Batch | undefined =>
  batches.find(({ status }) => status === "awaiting_approval") ?? batches[0];

const issueList = (issues: readonly number[]): string => {
  const named = issues.map((issue) => `#${String(issue)}`);
  return named.length <= 1
    ? (named[0] ?? "")
    : `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
};

const when = (at: string): string =>
  new Date(at).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** What a version of a Plan is, such as "replanned after your edits to version 1". */
function versionText(plan: Plan): string {
  const by = plan.draftedBy === "rules" ? " by AI Office's rules" : "";
  return plan.editedFrom === null
    ? `drafted${by}`
    : plan.changesRequested === null
      ? `replanned${by} after your edits to version ${String(plan.editedFrom)}`
      : `replanned${by} after you asked for changes to version ${String(plan.editedFrom)}`;
}

/** The note a version answers, when the Owner asked for changes to the one before. */
function ChangesRequested({ plan }: { plan: Plan }) {
  if (plan.changesRequested === null || plan.editedFrom === null) {
    return null;
  }
  return (
    <figure
      aria-label="The changes you asked for"
      className="space-y-1 rounded-md border-l-2 border-primary bg-muted/50 p-2 text-sm"
    >
      <figcaption className="text-xs text-muted-foreground">
        You asked for changes to version {plan.editedFrom}:
      </figcaption>
      <blockquote className="whitespace-pre-wrap break-words">
        {plan.changesRequested}
      </blockquote>
    </figure>
  );
}

function IssueLink({
  floor,
  issue,
}: {
  floor: Floor | undefined;
  issue: number;
}) {
  return floor === undefined ? (
    <>#{issue}</>
  ) : (
    <a
      href={`https://github.com/${floor.repository}/issues/${String(issue)}`}
      target="_blank"
      rel="noreferrer"
      className="font-medium hover:underline"
    >
      #{issue}
    </a>
  );
}

/** A work Role's name from the Role library; its id until that is read. */
function useRoleName(): (id: string) => string {
  const { data: roles } = useQuery(rolesQuery);
  return (id) => roles?.find((role) => role.id === id)?.name ?? id;
}

/** "small", "small and medium": the Sizes an Agent takes, in words. */
const sizesInWords = (sizes: readonly IssueSize[]): string =>
  sizes.length <= 1
    ? (sizes[0] ?? "")
    : `${sizes.slice(0, -1).join(", ")} and ${sizes.at(-1) ?? ""}`;

/** Each issue's Size, from a Batch's detail (FR-134). */
const sizesOf = (detail: BatchDetail): ReadonlyMap<number, IssueSize> =>
  new Map(detail.sizes.map(({ issue, size }) => [issue, size]));

/**
 * The flag on an issue the Plan gives to a coder that does not take its
 * Size (Scorecards PRD, FR-134): the Plan stands as the Owner approves it,
 * but they see it first.
 */
function SizeFlag({
  floorId,
  agentId,
  issue,
  size,
}: {
  floorId: string;
  agentId: string | null;
  issue: number;
  size: IssueSize | undefined;
}) {
  const { data: agents } = useQuery(agentsQuery(floorId));
  const agent = agents?.find(({ id }) => id === agentId);
  if (size === undefined || agent === undefined || agent.sizes.includes(size)) {
    return null;
  }
  return (
    <p role="note">
      <Badge tone="warning">
        {agent.name} takes only {sizesInWords(agent.sizes)} issues
      </Badge>{" "}
      <span className="text-xs text-muted-foreground">
        #{issue} is {size}: the Plan gives it to {agent.name} all the same, as
        you approve it.
      </span>
    </p>
  );
}

/** What a Plan says about one issue, after its number and title. */
function ItemDetails({
  floorId,
  item,
  size,
  showRoles = true,
}: {
  floorId: string;
  item: Pick<
    PlanItem,
    "issue" | "agentId" | "dependsOn" | "files" | "note" | "roles"
  >;
  /** The issue's Size from its triage, if it has one. */
  size?: IssueSize | undefined;
  /** Whether to list its work Roles, unless the editor does. */
  showRoles?: boolean;
}) {
  const roleName = useRoleName();
  const roles = item.roles ?? [];
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {showRoles && roles.length > 0 && (
        <p>
          {roles.length === 1
            ? `Work Role: ${roleName(roles[0] ?? "")}`
            : `Work Roles, in turn: ${roles.map(roleName).join(", then ")}`}
        </p>
      )}
      <p>
        {item.agentId === null ? (
          "No coder yet"
        ) : (
          <AgentLink floorId={floorId} agentId={item.agentId} />
        )}
        {item.dependsOn.length > 0 && <>, after {issueList(item.dependsOn)}</>}
      </p>
      {item.files.length > 0 && (
        <p>
          Likely files:{" "}
          <span className="font-mono break-all">{item.files.join(", ")}</span>
        </p>
      )}
      {item.note !== "" && <p>{item.note}</p>}
      <SizeFlag
        floorId={floorId}
        agentId={item.agentId}
        issue={item.issue}
        size={size}
      />
    </div>
  );
}

/** A version of a Plan, to read. */
function PlanView({
  floor,
  floorId,
  plan,
  started,
  sizes,
}: {
  floor: Floor | undefined;
  floorId: string;
  plan: Plan;
  started: readonly number[];
  /** Each issue's Size, for the flag on one its coder does not take. */
  sizes: ReadonlyMap<number, IssueSize>;
}) {
  return (
    <div className="space-y-3">
      <p>{plan.summary}</p>
      <ol aria-label="The Plan's issues, in order" className="space-y-2">
        {plan.items.map((item, index) => (
          <li key={item.issue} className="item-row rounded-md border p-2">
            <p>
              {index + 1}. <IssueLink floor={floor} issue={item.issue} />{" "}
              {item.title}
              {started.includes(item.issue) && (
                <>
                  {" "}
                  <span className="text-xs text-muted-foreground">
                    (started)
                  </span>
                </>
              )}
            </p>
            <FiledFor plan={plan} issue={item.issue} />
            <ItemDetails
              floorId={floorId}
              item={item}
              size={sizes.get(item.issue)}
            />
            {item.annotation !== undefined && item.annotation !== "" && (
              <p className="text-xs">Your note: {item.annotation}</p>
            )}
          </li>
        ))}
      </ol>
      <PlanFooter plan={plan} />
    </div>
  );
}

/** Whether the Manager filed an issue for the changes you asked for, and in place of which. */
function FiledFor({ plan, issue }: { plan: Plan; issue: number }) {
  const filed = plan.filed.find((entry) => entry.issue === issue);
  if (filed === undefined) {
    return null;
  }
  return (
    <p className="text-xs text-muted-foreground">
      {filed.replaces === null
        ? "New: filed for the changes you asked for."
        : `New: filed for the changes you asked for, in place of #${String(filed.replaces)}.`}
    </p>
  );
}

/** A Plan's parallel groups, overlaps and what it leaves out. */
function PlanFooter({ plan }: { plan: Plan }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {plan.parallel.length > 0 && (
        <p>
          In parallel:{" "}
          {plan.parallel.map((group) => issueList(group)).join("; then ")}.
        </p>
      )}
      {plan.overlaps.map(({ issues: [earlier, later], files }) => (
        <p key={`${String(earlier)}-${String(later)}`}>
          #{later} runs after #{earlier}: both are likely to change{" "}
          <span className="font-mono break-all">{files.join(", ")}</span>.
        </p>
      ))}
      {plan.leftOut.length > 0 && (
        <ul aria-label="Left out">
          {plan.leftOut.map(({ issue, reason }) => (
            <li key={issue}>
              #{issue} is left out: {reason}.
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Kickoff's acknowledgements: each assigned Agent's "OK" or concern. */
function Kickoff({
  floorId,
  acknowledgements,
  Heading,
}: {
  floorId: string;
  acknowledgements: readonly Acknowledgement[];
  Heading: "h3" | "h4";
}) {
  const concerns = acknowledgements.filter(
    ({ response }) => response === "concern",
  ).length;
  return (
    <section aria-label="Kickoff" className="space-y-1">
      <Heading className="text-sm font-semibold">
        Kickoff:{" "}
        {concerns === 0
          ? "no concerns"
          : `${String(concerns)} concern${concerns === 1 ? "" : "s"}`}
      </Heading>
      <ul aria-label="Acknowledgements" className="space-y-1 text-sm">
        {acknowledgements.map((acknowledgement) => (
          <li
            key={acknowledgement.agentId}
            data-response={acknowledgement.response}
            className={cn(
              "item-row rounded-md border px-2 py-1",
              acknowledgement.response === "concern" &&
                "border-l-4 border-l-office-state-warning",
            )}
          >
            <AgentLink floorId={floorId} agentId={acknowledgement.agentId} />
            {acknowledgement.response === "ok" ? (
              <>
                : OK
                {acknowledgement.by === "rules" && (
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    (by AI Office&apos;s rules)
                  </span>
                )}
              </>
            ) : (
              <>: {acknowledgement.concern}</>
            )}
            {acknowledgement.planVersion > 1 && (
              <span className="text-xs text-muted-foreground">
                {" "}
                (on version {acknowledgement.planVersion})
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The Plan Check before the Kickoff (FR-168): each finding beside the Plan,
 * with its reviewer and kind, and whether the Manager accepted or
 * declined it, and why; or that no reviewer answered, so it is unchecked.
 */
function PlanCheckView({
  floorId,
  check,
  Heading,
}: {
  floorId: string;
  check: PlanCheck;
  Heading: "h3" | "h4";
}) {
  const accepted = check.findings.filter((finding) => finding.accepted).length;
  return (
    <section aria-label="Plan Check" className="space-y-1">
      <Heading className="text-sm font-semibold">
        Plan Check:{" "}
        {check.unchecked
          ? "unchecked"
          : check.findings.length === 0
            ? "no findings"
            : `${String(check.findings.length)} finding${check.findings.length === 1 ? "" : "s"}, ${String(accepted)} accepted`}
      </Heading>
      {check.unchecked ? (
        <p className="text-sm text-muted-foreground">
          No reviewer answered in time, so the Plan went ahead unchecked.
        </p>
      ) : (
        check.findings.length > 0 && (
          <ul aria-label="Plan Check findings" className="space-y-1 text-sm">
            {check.findings.map((finding, index) => (
              <li
                key={index}
                data-accepted={finding.accepted}
                className={cn(
                  "item-row space-y-0.5 rounded-md border px-2 py-1",
                  finding.accepted
                    ? "border-l-4 border-l-office-state-ok"
                    : "border-l-4 border-l-muted-foreground",
                )}
              >
                <p>
                  <AgentLink floorId={floorId} agentId={finding.agentId} /> (
                  {planFindingKindLabels[finding.kind]}): {finding.text}
                </p>
                <p className="text-xs text-muted-foreground">
                  {finding.accepted ? "Accepted" : "Declined"}: {finding.reason}
                </p>
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
}

const tokens = (count: number): string => count.toLocaleString("en-GB");

/** A finished Batch's Wrap-up: each issue's outcome, and the totals. */
function WrapUpView({
  floor,
  floorId,
  wrapUp,
  finishedAt,
  Heading,
}: {
  floor: Floor | undefined;
  floorId: string;
  wrapUp: WrapUp;
  finishedAt: string;
  Heading: "h3" | "h4";
}) {
  const { totals } = wrapUp;
  // An estimated cost, in the office's currency.
  const money = useMoney();
  const cost = (amount: number): string => formatMoney(amount, money);
  const blocked = wrapUp.issues.filter(
    ({ outcome }) => outcome === "blocked" || outcome === "not_started",
  );
  const { forecast } = wrapUp;
  return (
    <section aria-label="Wrap-up" className="space-y-2">
      <Heading className="text-sm font-semibold">
        Wrap-up: {totals.merged} of {wrapUp.issues.length} merged
      </Heading>
      <p className="text-xs text-muted-foreground">
        Finished {when(finishedAt)}, on version {wrapUp.planVersion} of the
        Plan. {tokens(totals.tokens)} tokens, about{" "}
        {cost(totals.estimatedCostUsd)} (estimated).
        {totals.closed > 0 && <> {totals.closed} closed without merging.</>}
      </p>
      {forecast !== undefined && <ForecastResultView result={forecast} />}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Each issue&apos;s results</caption>
          <thead>
            <tr className="border-b">
              <th scope="col" className="py-1 pr-2 font-medium">
                Issue
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                Outcome
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                Pull request
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                Rounds
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                Tokens
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Est. cost
              </th>
            </tr>
          </thead>
          <tbody>
            {wrapUp.issues.map((issue) => (
              <tr
                key={issue.issue}
                data-outcome={issue.outcome}
                className="item-row border-b last:border-0"
              >
                <th scope="row" className="py-1 pr-2 font-normal">
                  <IssueLink floor={floor} issue={issue.issue} /> {issue.title}
                  {issue.agentId !== null && (
                    <span className="block text-muted-foreground">
                      <AgentLink floorId={floorId} agentId={issue.agentId} />
                    </span>
                  )}
                </th>
                <td className="py-1 pr-2">
                  {wrapUpOutcomeLabels[issue.outcome]}
                  {issue.outcome === "merged" && (
                    <ReachedEnvironments
                      floorId={floorId}
                      issue={issue.issue}
                      className="ml-2"
                    />
                  )}
                </td>
                <td className="py-1 pr-2">
                  {issue.pullRequest === null ? (
                    "None"
                  ) : (
                    <a
                      href={issue.pullRequest.url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium hover:underline"
                    >
                      PR #{issue.pullRequest.number}
                    </a>
                  )}
                </td>
                <td className="py-1 pr-2">
                  {issue.rounds.review} review, {issue.rounds.qa} QA
                </td>
                <td className="py-1 pr-2 text-right tabular-nums">
                  {tokens(issue.tokens)}
                </td>
                <td className="py-1 text-right tabular-nums">
                  {cost(issue.estimatedCostUsd)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {blocked.length > 0 && (
        <ul aria-label="Blocked" className="space-y-0.5 text-xs">
          {blocked.map(({ issue, outcome }) => (
            <li key={issue}>
              #{issue}{" "}
              {outcome === "blocked"
                ? "is blocked: it waits for you at needs-human."
                : "did not start: an issue it depends on is blocked."}
            </li>
          ))}
        </ul>
      )}
      {wrapUp.designChecks?.map((check) => (
        <DesignCheckView key={check.sessionId} check={check} />
      ))}
    </section>
  );
}

/** The first Forecast beside the time and tokens the Batch took (FR-242). */
function ForecastResultView({ result }: { result: ForecastResult }) {
  const { first, timeMs, ownerMs } = result;
  return (
    <table className="w-full text-left text-xs">
      <caption className="pb-1 text-left text-muted-foreground">
        {first === null
          ? "There was too little history for a Forecast when it started."
          : "The first Forecast, beside what it took."}
        {ownerMs >= 60_000 &&
          ` Issues waited ${durationText(ownerMs)} for you, which is not counted.`}
      </caption>
      <thead>
        <tr className="border-b">
          <td className="py-1 pr-2" />
          <th scope="col" className="py-1 pr-2 font-medium">
            Forecast
          </th>
          <th scope="col" className="py-1 font-medium">
            Actual
          </th>
        </tr>
      </thead>
      <tbody>
        <tr className="border-b">
          <th scope="row" className="py-1 pr-2 font-medium">
            Time
          </th>
          <td className="py-1 pr-2">
            {first === null ? "None" : timeRangeText(first.time)}
          </td>
          <td className="py-1">{durationText(timeMs)}</td>
        </tr>
        <tr>
          <th scope="row" className="py-1 pr-2 font-medium">
            Tokens
          </th>
          <td className="py-1 pr-2">
            {first === null ? "None" : tokenRangeText(first.tokens)}
          </td>
          <td className="py-1">{tokensShort(result.tokens)} tokens</td>
        </tr>
      </tbody>
    </table>
  );
}

const delayText: Readonly<Record<ForecastDelay, string>> = {
  work_hours: "time outside Work Hours",
  token_cap: "waiting for a Token Cap to reset",
};

/**
 * What a Plan may take, or what is left of it as it runs (Capacity and
 * forecasts PRD, FR-240 to FR-243), and how long it has waited for the
 * Owner, which is never part of it.
 */
function ForecastView({
  batch,
  value,
  Heading,
}: {
  batch: Batch;
  value: BatchForecast;
  Heading: "h3" | "h4";
}) {
  const { forecast, owner } = value;
  const started = batch.status === "in_progress";
  return (
    <section aria-label="Forecast" className="space-y-1">
      <Heading className="text-sm font-semibold">Forecast</Heading>
      <p className="text-sm">{forecastText(forecast, started)}</p>
      <p className="text-xs text-muted-foreground">
        {forecast.known ? (
          <>
            {forecast.delays.length > 0 &&
              `It includes ${forecast.delays.map((delay) => delayText[delay]).join(" and ")}. `}
            {forecast.unsized.length > 0 &&
              `${issueList(forecast.unsized)} ${forecast.unsized.length === 1 ? "has" : "have"} no Size yet, and ${forecast.unsized.length === 1 ? "counts" : "count"} as medium. `}
            Time waiting for you is not included.
          </>
        ) : (
          forecast.why === "little_history" &&
          `It needs ${String(estimateIssues)} finished issues of each Size in the Plan, from the last ${String(estimateDays)} days: there are too few ${sizesInWords(forecast.sizes)} ones.`
        )}
      </p>
      {started && (owner.waitedMs >= 60_000 || owner.waiting.length > 0) && (
        <p className="text-xs">
          Waited for you:{" "}
          {owner.waitedMs === 0 ? "just now" : durationText(owner.waitedMs)}
          {owner.waiting.length > 0 &&
            ` (${issueList(owner.waiting)} ${owner.waiting.length === 1 ? "waits" : "wait"} for you now)`}
        </p>
      )}
    </section>
  );
}

/** While Work Hours hold a Batch, "Start anyway" lets all of it through. */
function BatchOffShift({ floorId, batch }: { floorId: string; batch: Batch }) {
  const { data: board } = useQuery(wallBoardQuery(floorId));
  const held = board?.issues.some(
    ({ issue, held: by }) =>
      batch.issues.includes(issue) && by?.by === "work_hours",
  );
  if (board?.opens === undefined || held !== true) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <OffShiftNote opens={board.opens} />
      <StartAnyway
        floorId={floorId}
        what={{ batchId: batch.id }}
        name={`Batch ${String(batch.id)}`}
      />
    </div>
  );
}

/** The slug of a Spec's folder: `checkout` of `.agents/specs/checkout`. */
const slugOfFolder = (folder: string): string =>
  folder.split("/").at(-1) ?? folder;

/**
 * The merged work compared with the design of the Spec its issues were
 * filed from (FR-117): where it departs, that it follows it, or why it
 * was not compared; and how to bring the Spec up to date.
 */
function DesignCheckView({ check }: { check: WrapUpDesignCheck }) {
  const pullRequests = check.pullRequests
    .map((number) => `#${String(number)}`)
    .join(", ");
  const merged = `The merged work (${check.pullRequests.length === 1 ? "pull request" : "pull requests"} ${pullRequests})`;
  const folder = <code>{check.folder}/design.md</code>;
  return (
    <div
      aria-label={`Against ${check.folder}/design.md`}
      role="group"
      data-design-check={
        check.problem !== null
          ? "not-compared"
          : check.departures.length === 0
            ? "follows"
            : "departs"
      }
      className="space-y-1 text-xs"
    >
      {check.problem !== null ? (
        <p>
          {merged} was not compared with {folder}: {check.problem}
        </p>
      ) : check.departures.length === 0 ? (
        <p>
          {merged} follows {folder}.
        </p>
      ) : (
        <>
          <p>
            {merged} departs from {folder} in {check.departures.length}{" "}
            {check.departures.length === 1 ? "place" : "places"}:
          </p>
          <ul
            aria-label="Departures from the design"
            className="list-disc pl-4"
          >
            {check.departures.map((departure, index) => (
              <li key={index}>{departure}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            To bring the Spec up to date, say{" "}
            <code>{amendSpecText(slugOfFolder(check.folder))}</code> in the
            Manager chat.
          </p>
        </>
      )}
    </div>
  );
}

interface Row {
  readonly item: PlanItem;
  readonly annotation: string;
  readonly dropped: boolean;
  /** Its work Roles, in their order now, each removed or not. */
  readonly roles: readonly { readonly id: string; readonly dropped: boolean }[];
}

const rowsOf = (plan: Plan): Row[] =>
  plan.items.map((item) => ({
    item,
    annotation: item.annotation ?? "",
    dropped: false,
    roles: (item.roles ?? []).map((id) => ({ id, dropped: false })),
  }));

/** The work Roles a row keeps, in their order. */
const keptRoles = (row: Row): string[] =>
  row.roles.filter(({ dropped }) => !dropped).map(({ id }) => id);

/** Whether a row's work Roles are as its Plan gave them. */
const rolesAsPlanned = (row: Row): boolean => {
  const kept = keptRoles(row);
  const planned = row.item.roles ?? [];
  return (
    kept.length === planned.length &&
    kept.every((role, at) => role === planned[at])
  );
};

/**
 * An issue's work Roles, in the order they take turns: each can be moved
 * up or down, or removed (all but the last kept).
 */
function RolesEditor({
  name,
  roles,
  disabled,
  onChange,
}: {
  /** The issue, as "#N". */
  name: string;
  roles: Row["roles"];
  disabled: boolean;
  onChange: (roles: Row["roles"]) => void;
}) {
  const roleName = useRoleName();
  const keptCount = roles.filter(({ dropped }) => !dropped).length;
  const move = (index: number, by: -1 | 1) => {
    const next = [...roles];
    const [role] = next.splice(index, 1);
    if (role !== undefined) {
      next.splice(index + by, 0, role);
      onChange(next);
    }
  };
  return (
    <div className="space-y-1">
      <p className="text-xs">
        Work Roles on {name}, in turn on its branch, then review
      </p>
      <ol
        aria-label={`Work Roles on ${name}, in turn`}
        className="space-y-1 text-xs"
      >
        {roles.map((role, index) => {
          const roleText = `the ${roleName(role.id)}`;
          return (
            <li
              key={role.id}
              data-dropped={role.dropped ? "" : undefined}
              className={cn(
                "flex items-center justify-between gap-2",
                role.dropped && "opacity-60",
              )}
            >
              <span className={cn(role.dropped && "line-through")}>
                {roleName(role.id)}
              </span>
              <span className="flex shrink-0 gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Move ${roleText} up on ${name}`}
                  disabled={disabled || index === 0}
                  onClick={() => {
                    move(index, -1);
                  }}
                >
                  <ArrowUp aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Move ${roleText} down on ${name}`}
                  disabled={disabled || index === roles.length - 1}
                  onClick={() => {
                    move(index, 1);
                  }}
                >
                  <ArrowDown aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`${role.dropped ? "Keep" : "Remove"} ${roleText} on ${name}`}
                  aria-pressed={role.dropped}
                  disabled={disabled || (!role.dropped && keptCount === 1)}
                  onClick={() => {
                    onChange(
                      roles.map((other, at) =>
                        at === index
                          ? { ...other, dropped: !other.dropped }
                          : other,
                      ),
                    );
                  }}
                >
                  {role.dropped ? (
                    <Undo2 aria-hidden />
                  ) : (
                    <Trash2 aria-hidden />
                  )}
                </Button>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The latest version of a Plan awaiting approval: its issues can be moved,
 * dropped and annotated, then saved for the Manager to replan; or the Plan
 * approved as it is.
 */
function PlanEditor({
  floor,
  floorId,
  detail,
  plan,
  onProblem,
}: {
  floor: Floor | undefined;
  floorId: string;
  detail: BatchDetail;
  plan: Plan;
  /** Says why an edit or approval was refused; null clears it. */
  onProblem: (problem: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [rows, setRows] = useState<Row[]>(() => rowsOf(plan));
  const [busy, setBusy] = useState<"replanning" | "approving" | null>(null);
  /** The note asking for changes; null while its box is closed. */
  const [request, setRequest] = useState<string | null>(null);
  const hintId = useId();
  const requestId = useId();
  const { batch } = detail;
  const archived = floor?.archivedAt != null;

  const kept = rows.filter(({ dropped }) => !dropped);
  const edited =
    kept.length !== plan.items.length ||
    kept.some((row, index) => {
      const before = plan.items[index];
      return (
        before?.issue !== row.item.issue ||
        (before.annotation ?? "") !== row.annotation.trim() ||
        !rolesAsPlanned(row)
      );
    });

  const update = (index: number, change: Partial<Row>) => {
    setRows(
      rows.map((row, at) => (at === index ? { ...row, ...change } : row)),
    );
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    if (row !== undefined) {
      next.splice(index + by, 0, row);
      setRows(next);
    }
  };

  const send = async (
    path: "plan" | "request-changes" | "approve",
    body: unknown,
  ) => {
    setBusy(path === "approve" ? "approving" : "replanning");
    onProblem(null);
    const response = await postJson(
      `${batchesUrl(floorId)}/${String(batch.id)}/${path}`,
      body,
      session?.csrfToken,
    );
    setBusy(null);
    if (response.ok) {
      queryClient.setQueryData(
        batchQuery(floorId, batch.id).queryKey,
        batchDetailSchema.parse(await response.json()),
      );
    } else {
      const refused = await readApiError(response);
      // Said by the Batch's view, so it outlasts a newer version read now.
      onProblem(
        refused.message ??
          refused.problems?.join(" ") ??
          (path === "plan"
            ? "Your edits were not saved."
            : path === "request-changes"
              ? "Your request for changes was not sent."
              : "The Plan was not approved."),
      );
      await queryClient.invalidateQueries(batchQuery(floorId, batch.id));
    }
    await queryClient.invalidateQueries(batchesQuery(floorId));
  };

  const disabled = busy !== null || session === undefined || archived;
  const note = request?.trim() ?? "";
  return (
    <div className="space-y-3">
      <p>{plan.summary}</p>
      <p className="text-xs text-muted-foreground">
        Move, drop or write a note on any issue, and reorder or remove the work
        Roles that take turns on one, then save your edits: the Manager replans
        them as the next version, for you to approve.
      </p>
      <ol aria-label="The Plan's issues, in order" className="space-y-2">
        {rows.map((row, index) => {
          const { item } = row;
          const name = `#${String(item.issue)}`;
          return (
            <li
              key={item.issue}
              data-dropped={row.dropped ? "" : undefined}
              className={cn(
                "item-row space-y-2 rounded-md border p-2",
                row.dropped && "opacity-60",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <p className={cn(row.dropped && "line-through")}>
                  <IssueLink floor={floor} issue={item.issue} /> {item.title}
                </p>
                <div className="flex shrink-0 gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`Move ${name} up`}
                    disabled={disabled || index === 0}
                    onClick={() => {
                      move(index, -1);
                    }}
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`Move ${name} down`}
                    disabled={disabled || index === rows.length - 1}
                    onClick={() => {
                      move(index, 1);
                    }}
                  >
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`${row.dropped ? "Keep" : "Drop"} ${name}`}
                    aria-pressed={row.dropped}
                    disabled={disabled}
                    onClick={() => {
                      update(index, { dropped: !row.dropped });
                    }}
                  >
                    {row.dropped ? (
                      <Undo2 aria-hidden />
                    ) : (
                      <Trash2 aria-hidden />
                    )}
                  </Button>
                </div>
              </div>
              {row.dropped ? (
                <p className="text-xs text-muted-foreground">
                  Dropped: it leaves the Batch when you save.
                </p>
              ) : (
                <>
                  <FiledFor plan={plan} issue={item.issue} />
                  <ItemDetails
                    floorId={floorId}
                    item={item}
                    size={sizesOf(detail).get(item.issue)}
                    showRoles={row.roles.length < 2}
                  />
                  {row.roles.length > 1 && (
                    <RolesEditor
                      name={name}
                      roles={row.roles}
                      disabled={disabled}
                      onChange={(roles) => {
                        update(index, { roles });
                      }}
                    />
                  )}
                  <div className="space-y-1">
                    <Label
                      htmlFor={`annotation-${String(batch.id)}-${String(item.issue)}`}
                      className="text-xs"
                    >
                      Your note on {name}
                    </Label>
                    <textarea
                      id={`annotation-${String(batch.id)}-${String(item.issue)}`}
                      value={row.annotation}
                      maxLength={maxPlanAnnotationLength}
                      rows={1}
                      disabled={disabled}
                      onChange={(event) => {
                        update(index, { annotation: event.target.value });
                      }}
                      className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs"
                    />
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ol>
      <PlanFooter plan={plan} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || !edited || kept.length === 0}
          onClick={() =>
            void send("plan", {
              version: plan.version,
              items: kept.map((row) => ({
                issue: row.item.issue,
                annotation: row.annotation.trim(),
                ...((row.item.roles ?? []).length === 0
                  ? {}
                  : { roles: keptRoles(row) }),
              })),
            })
          }
        >
          <RotateCcw aria-hidden />
          Save edits and replan
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !edited}
          onClick={() => {
            setRows(rowsOf(plan));
          }}
        >
          <Undo2 aria-hidden />
          Undo edits
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={request !== null}
          aria-controls={requestId}
          disabled={disabled || edited}
          onClick={() => {
            setRequest(request === null ? "" : null);
          }}
        >
          <MessageSquareReply aria-hidden />
          Request changes
        </Button>
        <Button
          type="button"
          size="sm"
          variant={edited ? "outline" : "default"}
          aria-describedby={hintId}
          disabled={disabled || edited}
          onClick={() => void send("approve", { version: plan.version })}
        >
          <Check aria-hidden />
          Approve Plan
        </Button>
      </div>
      {request !== null && !edited && (
        <form
          id={requestId}
          aria-label="Request changes"
          className="space-y-2 rounded-md border p-2"
          onSubmit={(event) => {
            event.preventDefault();
            void send("request-changes", { version: plan.version, note });
          }}
        >
          <Label htmlFor={`${requestId}-note`} className="text-xs">
            What should the Manager change?
          </Label>
          <textarea
            id={`${requestId}-note`}
            value={request}
            maxLength={maxPlanChangeRequestLength}
            rows={3}
            disabled={disabled}
            placeholder="Split #4, it's two changes."
            aria-describedby={`${requestId}-hint`}
            onChange={(event) => {
              setRequest(event.target.value);
            }}
            className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs"
          />
          <p id={`${requestId}-hint`} className="text-xs text-muted-foreground">
            The Manager replans against your note as the next version, for you
            to approve. {request.length} of{" "}
            {maxPlanChangeRequestLength.toLocaleString("en-GB")} characters.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={disabled || note === ""}>
              <RotateCcw aria-hidden />
              Ask the Manager to replan
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => {
                setRequest(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <p id={hintId} className="text-xs text-muted-foreground">
        {edited
          ? "Save or undo your edits before approving."
          : `Approving starts work on ${issueList(plan.parallel[0] ?? [])}${
              plan.parallel.length > 1
                ? "; the rest follow as the issues they depend on are done"
                : ""
            }.`}
      </p>
      <p
        role="status"
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        {busy !== null && <Spinner className="size-3" />}
        {busy === "replanning"
          ? "The Manager is replanning…"
          : busy === "approving"
            ? "Approving…"
            : ""}
      </p>
      {kept.length === 0 && (
        <p role="alert" className="text-sm text-destructive">
          Keep at least one issue: a Plan cannot drop every issue.
        </p>
      )}
    </div>
  );
}

/** One Batch on the whiteboard: its Plan, any version of it. */
function BatchPlans({
  floor,
  floorId,
  batchId,
  jointId,
  headingLevel,
}: {
  floor: Floor | undefined;
  floorId: string;
  batchId: number;
  /** The Joint Batch it works a part of, if any. */
  jointId: number | undefined;
  headingLevel: 2 | 3;
}) {
  const { data: detail, error } = useQuery(batchQuery(floorId, batchId));
  const [chosen, setChosen] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const versionId = useId();
  if (error !== null) {
    return (
      <p role="alert" className="text-destructive">
        {error.message}
      </p>
    );
  }
  if (detail === undefined) {
    return <LoadingMessage>Loading the Plan…</LoadingMessage>;
  }
  const { batch, plans } = detail;
  const latest = batch.plan;
  const plan = plans.find(({ version }) => version === chosen) ?? latest;
  const awaiting = batch.status === "awaiting_approval";
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const subheading = headingLevel === 2 ? "h3" : "h4";
  return (
    <section aria-labelledby={`${versionId}-heading`} className="space-y-3">
      <header className="space-y-1">
        <Heading id={`${versionId}-heading`} className="font-semibold">
          Batch {batch.id}: {batchStatusLabels[batch.status]}
        </Heading>
        <p className="text-xs text-muted-foreground">
          {issueList(batch.issues)}, handed to the Manager{" "}
          {when(batch.createdAt)}
          {batch.startedAt !== null && (
            <>
              ; approved {when(batch.startedAt)}
              {batch.chatMessageId !== null &&
                " by your request in Manager chat"}
            </>
          )}
          {batch.finishedAt !== null && (
            <>; finished {when(batch.finishedAt)}</>
          )}
          .
        </p>
        {jointId !== undefined && (
          <p className="text-xs">
            <Badge tone="indigo">Joint Batch {jointId}</Badge> This Floor&apos;s
            part of a Goal worked across several Floors.
          </p>
        )}
        {batch.onePullRequest && (
          <p className="text-xs">
            <Badge tone="info">One pull request</Badge> Its issues are worked
            one after another on one branch, ai-office/batch-{batch.id}, and
            merge together once every one is ready to merge.
          </p>
        )}
        {plans.length > 1 ? (
          <div className="flex items-center gap-2 text-xs">
            <Label htmlFor={versionId} className="text-xs">
              Version
            </Label>
            <Select
              id={versionId}
              value={plan.version}
              onChange={(event) => {
                setChosen(Number(event.target.value));
              }}
              className="w-auto min-w-0 flex-1"
            >
              {[...plans].reverse().map((version) => (
                <option key={version.version} value={version.version}>
                  {version.version}
                  {version.version === latest.version ? " (latest)" : ""}:{" "}
                  {versionText(version)}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Version {plan.version}, {versionText(plan)}, {when(plan.createdAt)}.
        </p>
        <ChangesRequested plan={plan} />
      </header>
      {detail.forecast !== null && (
        <ForecastView
          batch={batch}
          value={detail.forecast}
          Heading={subheading}
        />
      )}
      {batch.status === "in_progress" && (
        <BatchOffShift floorId={floorId} batch={batch} />
      )}
      {batch.wrapUp !== null && batch.finishedAt !== null && (
        <WrapUpView
          floor={floor}
          floorId={floorId}
          wrapUp={batch.wrapUp}
          finishedAt={batch.finishedAt}
          Heading={subheading}
        />
      )}
      {batch.planCheck !== null && (
        <PlanCheckView
          floorId={floorId}
          check={batch.planCheck}
          Heading={subheading}
        />
      )}
      {batch.acknowledgements.length > 0 && (
        <Kickoff
          floorId={floorId}
          acknowledgements={batch.acknowledgements}
          Heading={subheading}
        />
      )}
      {awaiting && plan.version === latest.version ? (
        <PlanEditor
          key={plan.version}
          floor={floor}
          floorId={floorId}
          detail={detail}
          plan={plan}
          onProblem={setProblem}
        />
      ) : (
        <>
          {awaiting && (
            <p role="note" className="text-xs">
              An earlier version: the latest, version {latest.version}, is the
              one to approve.
            </p>
          )}
          <PlanView
            floor={floor}
            floorId={floorId}
            plan={plan}
            started={plan.version === latest.version ? batch.started : []}
            sizes={sizesOf(detail)}
          />
        </>
      )}
      {problem !== null && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}

/**
 * A Floor's whiteboard: the running Grilling Session, if one runs, then
 * its Batches' Plans, opening on `batchId` (or the one awaiting approval).
 * `onBatchChange` follows the Batch picked, for the page's address.
 */
export function Whiteboard(props: {
  floorId: string;
  batchId?: number | undefined;
  /** A Joint Batch to show even once it is over, as a Notice links it. */
  jointId?: number | undefined;
  onBatchChange?: ((batchId: number) => void) | undefined;
  headingLevel?: 2 | 3;
}) {
  return (
    <div className="space-y-4">
      <GrillingWhiteboard
        floorId={props.floorId}
        headingLevel={props.headingLevel ?? 3}
      />
      <JointBatches
        floorId={props.floorId}
        jointId={props.jointId}
        headingLevel={props.headingLevel ?? 3}
      />
      <Plans {...props} />
    </div>
  );
}

/** The Batches' Plans on the whiteboard. */
function Plans({
  floorId,
  batchId,
  onBatchChange,
  headingLevel = 3,
}: {
  floorId: string;
  batchId?: number | undefined;
  onBatchChange?: ((batchId: number) => void) | undefined;
  /**
   * The Batch's heading: under the 3D panel's own heading (a level 2) by
   * default, or straight under the page's level 1 on its own page.
   */
  headingLevel?: 2 | 3;
}) {
  const queryClient = useQueryClient();
  useEventStream(
    { floorId, types: batchEventTypes },
    {
      onEvent: () => {
        void queryClient.invalidateQueries({
          queryKey: ["floors", floorId, "batches"],
        });
        void queryClient.invalidateQueries(wallBoardQuery(floorId));
        void queryClient.invalidateQueries(mergedIssuesQuery(floorId));
      },
    },
  );
  const { data: list, error } = useQuery(batchesQuery(floorId));
  const { data: floor } = useQuery(floorQuery(floorId));
  const jointOf = useJointOfBatches(floorId);
  const [picked, setPicked] = useState<number | undefined>(undefined);
  const batches = list?.batches ?? [];
  const shown =
    batches.find(({ id }) => id === (picked ?? batchId)) ??
    currentBatch(batches);

  if (error !== null) {
    return (
      <p role="alert" className="text-destructive">
        {error.message}
      </p>
    );
  }
  if (list === undefined) {
    return <LoadingMessage>Loading the Plans…</LoadingMessage>;
  }
  if (shown === undefined) {
    return (
      <p className="text-muted-foreground">
        No Plans yet. Tell the Manager <q>complete issues 1 to 5</q> in{" "}
        <Link
          to="/floors/$floorId/manager"
          params={{ floorId }}
          className="font-medium hover:underline"
        >
          the Manager chat
        </Link>{" "}
        and its Plan appears here.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {batches.length > 1 && (
        <nav aria-label="Batches on this whiteboard">
          <ul className="flex flex-wrap gap-1">
            {batches.map((batch) => (
              <li key={batch.id}>
                <Button
                  type="button"
                  size="sm"
                  variant={batch.id === shown.id ? "secondary" : "ghost"}
                  aria-current={batch.id === shown.id ? "true" : undefined}
                  onClick={() => {
                    setPicked(batch.id);
                    onBatchChange?.(batch.id);
                  }}
                >
                  Batch {batch.id}: {batchStatusLabels[batch.status]}
                </Button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <BatchPlans
        key={shown.id}
        floor={floor}
        floorId={floorId}
        batchId={shown.id}
        jointId={jointOf.get(shown.id)}
        headingLevel={headingLevel}
      />
    </div>
  );
}

/** The whiteboard's page: the Floor, then its whiteboard. */
export function WhiteboardPage({
  floorId,
  batchId,
  jointId,
  onBatchChange,
}: {
  floorId: string;
  batchId?: number | undefined;
  jointId?: number | undefined;
  onBatchChange?: ((batchId: number) => void) | undefined;
}) {
  const { data: floor } = useQuery(floorQuery(floorId));
  return (
    <section className="max-w-3xl space-y-4">
      <PageHeader
        title="Whiteboard"
        eyebrow={
          <Link to="/floor-settings/$floorId" params={{ floorId }}>
            {floor?.name ?? floorId}
          </Link>
        }
        description={
          <>
            The Plans of {floor?.name ?? floorId}&apos;s Batches, current and
            past. A Plan awaiting approval can be edited here before you approve
            it.
          </>
        }
      />
      <Whiteboard
        floorId={floorId}
        batchId={batchId}
        jointId={jointId}
        onBatchChange={onBatchChange}
        headingLevel={2}
      />
    </section>
  );
}
