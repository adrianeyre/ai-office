import {
  issueSizeLabels,
  minRecommendationIssues,
  modelRecommendationsSchema,
  type Floor,
  type ModelRecommendation,
  type ModelRecord,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { formatTotal, useMoney } from "./money.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Model Recommendations in its settings (their own PRD, FR-606 to
// FR-613): for each Agent and Size, today's Model with its record, and a
// cheaper one that does the work well enough, a Coder Trial to run first, or
// that there is too little evidence. The Owner approves each change.

const path = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/model-recommendations`;

const recommendationsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "model-recommendations"],
    queryFn: () => getJson(path(floorId), modelRecommendationsSchema),
  });

const noneText: Readonly<
  Record<
    Extract<ModelRecommendation["advice"], { kind: "none" }>["why"],
    string
  >
> = {
  no_better: "No other Model is both good enough and at least 30% cheaper.",
  no_other: "No other Model has done this work here.",
  no_price: "Today's Model has no price, so nothing can be compared with it.",
  none_merged: "None of these issues were merged, so there is no cost to beat.",
};

const issuesText = (count: number): string =>
  `${count.toLocaleString("en-GB")} more finished ${count === 1 ? "issue" : "issues"}`;

/** "3 points lower": a merged rate beside today's. */
const pointsText = (points: number): string =>
  points === 0
    ? "the same merged rate"
    : `a merged rate ${String(Math.abs(points))} ${Math.abs(points) === 1 ? "point" : "points"} ${points < 0 ? "lower" : "higher"}`;

function Advice({
  floorId,
  recommendation: { agentId, agentName, stage, size, today, advice },
  archived,
}: {
  readonly floorId: string;
  readonly recommendation: ModelRecommendation;
  readonly archived: boolean;
}) {
  const queryClient = useQueryClient();
  const money = useMoney();
  const { data: session } = useQuery(sessionQuery);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const issues = `${issueSizeLabels[size].toLowerCase()} issues`;

  if (advice.kind === "none") {
    return <p>No change recommended. {noneText[advice.why]}</p>;
  }
  if (advice.kind === "too_few") {
    return (
      <p>
        Too little evidence to recommend anything: {advice.model} needs{" "}
        {issuesText(advice.needed)} of this Size.
      </p>
    );
  }
  if (advice.kind === "trial") {
    return (
      <p>
        {advice.record.model} costs less, but has finished only{" "}
        {advice.record.finished} of the {minRecommendationIssues} needed here.
        Try it first in a{" "}
        <a className="underline underline-offset-4" href="#coder-trials">
          Coder Trial
        </a>
        .
      </p>
    );
  }

  const approve = async (): Promise<void> => {
    setPending(true);
    setProblem(undefined);
    try {
      const response = await postJson(
        `${path(floorId)}/approve`,
        { agentId, size, model: advice.record.model },
        session?.csrfToken,
      );
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(
          problems?.join(" ") ?? message ?? "AI Office could not do that.",
        );
      }
    } catch {
      setProblem("AI Office could not be reached. Try again.");
    } finally {
      setPending(false);
      setConfirming(false);
      // The Agent's settings changed too.
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] !== "activity",
      });
    }
  };

  return (
    <div className="space-y-2">
      <p>
        <span className="font-medium">Recommended: {advice.record.model}.</span>{" "}
        Expect {pointsText(advice.points)}, and each merged issue to cost{" "}
        {String(advice.percentCheaper)}% less: about{" "}
        {formatTotal(advice.saving, money)} saved on each.
      </p>
      {stage === "review" && (
        <p className="text-muted-foreground">
          A merged rate does not show what a reviewer missed. Compare the two in
          a{" "}
          <a className="underline underline-offset-4" href="#reviewer-trials">
            Reviewer Trial
          </a>{" "}
          first.
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      {!archived && (
        <Button
          size="sm"
          aria-label={`Use ${advice.record.model} for ${agentName}'s ${issues}`}
          onClick={() => {
            setConfirming(true);
          }}
        >
          Use this Model
        </Button>
      )}
      <Dialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
        }}
        title="Change this Model?"
        closeLabel="Close, and change nothing"
        footer={
          <>
            <Button pending={pending} onClick={() => void approve()}>
              Change the Model
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {agentName} will use {advice.record.model} in place of {today.model}{" "}
          for {issues} only. You can put it back from the Activity Feed.
        </p>
      </Dialog>
    </div>
  );
}

export function ModelRecommendationsCard({ floor }: { readonly floor: Floor }) {
  const { data, error } = useQuery(recommendationsQuery(floor.id));
  const money = useMoney();
  const cost = ({ costPerMerged }: ModelRecord): string =>
    costPerMerged === null
      ? "no cost known"
      : formatTotal(costPerMerged, money);
  const recordText = (record: ModelRecord): string =>
    `${record.model}: ${String(record.merged)} of ${String(record.finished)} merged, ${cost(record)} each`;
  // Work never done here says nothing one by one: counted in one line.
  const all = data?.recommendations ?? [];
  const known = all.filter(
    ({ today, others }) => today.finished > 0 || others.length > 0,
  );
  const unknown = all.length - known.length;
  return (
    <Card id="model-recommendations">
      <CardHeader>
        <CardTitle>
          <h2>Model Recommendations</h2>
        </CardTitle>
        <CardDescription>
          The cheapest Model that does an Agent&apos;s work well enough, from
          this Floor&apos;s Scorecard. Nothing changes unless you approve it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s Model Recommendations could not be loaded.
          </p>
        )}
        {data?.recommendations.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No Agent here has a Model and works a Stage.
          </p>
        )}
        {known.length > 0 && (
          <ul className="space-y-3">
            {known.map((recommendation) => {
              const { agentId, agentName, size, today, others } =
                recommendation;
              return (
                <li
                  key={`${agentId} ${size}`}
                  className="item-row space-y-2 rounded-lg border p-3 text-sm"
                >
                  <h3 className="font-medium">
                    {agentName}, {issueSizeLabels[size].toLowerCase()} issues
                  </h3>
                  <p className="text-muted-foreground">
                    Today: {recordText(today)}.
                  </p>
                  {others.length > 0 && (
                    <ul className="list-disc pl-5 text-muted-foreground">
                      {others.map((other) => (
                        <li key={other.model}>{recordText(other)}</li>
                      ))}
                    </ul>
                  )}
                  <Advice
                    floorId={floor.id}
                    recommendation={recommendation}
                    archived={floor.archivedAt !== null}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {unknown > 0 && (
          <p className="text-sm text-muted-foreground">
            Too little evidence to recommend anything for{" "}
            {known.length === 0 ? "any Agent" : "the rest"}: a Model needs{" "}
            {minRecommendationIssues} finished issues of a Size, and there are
            none yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
