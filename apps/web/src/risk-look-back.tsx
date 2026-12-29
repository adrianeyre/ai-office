import {
  maxPastRisks,
  mergeUpToScores,
  pastRisksSchema,
  riskScoreLabels,
  riskScores,
  type PastRisk,
  type PastRisks,
} from "@ai-office/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";

import { getJson } from "./api.ts";
import { riskTones } from "./pull-request-quality.tsx";

// The look back beside the Merge Policy (Risk Score PRD, FR-434): how the
// Floor's last 30 merged pull requests would have scored, and how many
// would have merged automatically at each choice. Read when it is asked
// for; it changes nothing.

const pastRisksQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "past-risk-scores"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/past-risk-scores`,
        pastRisksSchema,
      ),
    staleTime: 5 * 60_000,
  });

const pullRequests = (count: number): string =>
  `${String(count)} pull ${count === 1 ? "request" : "requests"}`;

function Past({ past }: { past: PastRisk }) {
  const { assessment, holds } = past;
  return (
    <li className="item-row-flush space-y-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={riskTones[assessment.score]}>
          {riskScoreLabels[assessment.score]}
        </Badge>
        <a
          href={past.url}
          target="_blank"
          rel="noreferrer"
          className="font-medium hover:underline"
        >
          #{past.pullRequest}
        </a>
        <span className="min-w-0 break-words">{past.title}</span>
        {past.brokeDefaultBranch && (
          <Badge tone="danger">Broke the default branch</Badge>
        )}
      </div>
      <ul
        aria-label={`Why #${String(past.pullRequest)} scores ${riskScoreLabels[assessment.score]}`}
        className="list-disc pl-5 text-muted-foreground"
      >
        {assessment.reasons.map(({ text }) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {holds.length > 0 && (
        <p className="text-muted-foreground">
          It would go to you whatever its score, as {holds.join("; ")}.
        </p>
      )}
      {past.waived && holds.length === 0 && (
        <p className="text-muted-foreground">
          Your ai-office:auto-merge label waived its score.
        </p>
      )}
    </li>
  );
}

function Results({ past }: { past: PastRisks }) {
  const many = past.pullRequests.length;
  if (many === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No pull request has been merged on this Floor yet.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {many < maxPastRisks
          ? `Only ${pullRequests(many)} ${many === 1 ? "has" : "have"} been merged on this Floor so far: `
          : `Of the last ${pullRequests(many)}: `}
        {riskScores
          .map(
            (score) =>
              `${String(past.counts[score])} ${riskScoreLabels[score]}`,
          )
          .join(", ")}
        .
      </p>
      <ul className="space-y-1 text-sm">
        {mergeUpToScores.map((score) => (
          <li key={score}>
            Up to {riskScoreLabels[score]}: {past.merged[score]} would have
            merged automatically.
          </li>
        ))}
      </ul>
      <ul
        aria-label="Merged pull requests"
        tabIndex={0}
        className="max-h-96 divide-y overflow-auto rounded-md border px-3"
      >
        {past.pullRequests.map((each) => (
          <Past key={each.pullRequest} past={each} />
        ))}
      </ul>
    </div>
  );
}

export function RiskLookBack({ floorId }: { floorId: string }) {
  const [shown, setShown] = useState(false);
  const { data, error, isFetching } = useQuery({
    ...pastRisksQuery(floorId),
    enabled: shown,
    retry: false,
  });
  return (
    <section
      aria-label="How merged pull requests would have scored"
      className="space-y-3 sm:col-span-2"
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        pending={shown && isFetching}
        className="h-auto min-h-9 max-w-full whitespace-normal"
        aria-expanded={shown}
        onClick={() => {
          setShown(!shown);
        }}
      >
        {shown
          ? "Hide the last merged pull requests"
          : `See how the last ${String(maxPastRisks)} merged would have scored`}
      </Button>
      {shown && isFetching && data === undefined && (
        <p role="status" className="text-sm text-muted-foreground">
          Reading them from GitHub…
        </p>
      )}
      {shown && error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      {shown && data !== undefined && <Results past={data} />}
    </section>
  );
}
