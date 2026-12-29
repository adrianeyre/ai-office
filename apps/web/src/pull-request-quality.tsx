import type { EventType } from "@ai-office/events/schema";
import {
  budgetKindNames,
  explorationOutcomeTexts,
  pullRequestQualitySchema,
  riskScoreLabels,
  shortSha,
  testStrengthNotes,
  testStrengthText,
  type BudgetFinding,
  type BudgetRecord,
  type Exploration,
  type ExploratoryFinding,
  type RiskAssessment,
  type RiskScore,
  type TestStrengthGap,
  type TestStrengthRecord,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { sessionQuery } from "./session.ts";
import { evidenceQuery, pullRequestKey } from "./visual-evidence.tsx";

// What AI Office measured of a pull request: its Risk Score with its
// reasons (its PRD, FR-434), its Test Strength (FR-424), its Regression
// Budgets (FR-557), and what Exploratory QA found (FR-578), which the Owner
// files as issues or dismisses here.

const qualityQuery = (floorId: string, pullRequest: number) =>
  queryOptions({
    queryKey: [...pullRequestKey(floorId, pullRequest), "quality"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}/quality`,
        pullRequestQualitySchema,
      ),
  });

const qualityEventTypes: readonly EventType[] = [
  "pull_request.risk_scored",
  "test_strength.measured",
  "regression_budgets.measured",
  "exploration.started",
  "exploration.ended",
  "exploration.finding_decided",
];

const useQuality = (floorId: string, pullRequest: number) => {
  useEventStream(
    { floorId, types: [...qualityEventTypes] },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries(qualityQuery(floorId, pullRequest));
      },
    },
  );
  return useQuery(qualityQuery(floorId, pullRequest));
};

export const riskTones: Record<RiskScore, BadgeTone> = {
  low: "success",
  medium: "warning",
  high: "danger",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-medium">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Risk({
  risk,
  latest,
}: {
  risk: RiskAssessment;
  /** The pull request's head now; undefined when it is not known. */
  latest: string | undefined;
}) {
  return (
    <Section title="Risk Score">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={riskTones[risk.score]}>
          {riskScoreLabels[risk.score]}
        </Badge>
        {latest !== undefined && latest !== risk.headSha && (
          <Badge tone="warning">
            Not the latest: scored at {shortSha(risk.headSha)}
          </Badge>
        )}
      </p>
      <ul
        aria-label="Why"
        className="list-disc space-y-1 pl-5 text-sm text-muted-foreground"
      >
        {risk.reasons.map(({ text }) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </Section>
  );
}

/** A pull request's Risk Score, for its approval Notice (FR-434). */
export function RiskScoreView({
  floorId,
  pullRequest,
}: {
  floorId: string;
  pullRequest: number;
}) {
  const { data } = useQuality(floorId, pullRequest);
  const { data: evidence } = useQuery(evidenceQuery(floorId, pullRequest));
  return data?.risk == null ? null : (
    <Risk risk={data.risk} latest={evidence?.pullRequest?.headSha} />
  );
}

const gapTexts: Record<TestStrengthGap["state"], string> = {
  unnoticed: "No test notices it.",
  filled: "QA added a test that notices it.",
  excused: "QA says no test could see it:",
};

function Strength({
  record,
  naming,
}: {
  record: TestStrengthRecord;
  naming: boolean;
}) {
  const { result } = record;
  return (
    <div className="space-y-2 text-sm">
      <p>
        {naming && <>Issue #{record.issue}: </>}
        <span className="font-medium">{testStrengthText(result)}</span>
        {result.outcome === "measured" && " Planted Breaks noticed"}, at{" "}
        <span className="font-mono">{shortSha(record.headSha)}</span>.
      </p>
      {testStrengthNotes(result).map((note) => (
        <p key={note} className="text-muted-foreground">
          {note}
        </p>
      ))}
      {result.gaps.length > 0 && (
        <ul aria-label="Breaks not noticed at first" className="space-y-2">
          {result.gaps.map((gap) => (
            <li
              key={gap.id}
              className="item-row-flush space-y-1 [--item-bottom:0.25rem] [--item-top:0.25rem]"
            >
              <p className="font-mono text-xs break-words">
                {gap.path}:{gap.line}
              </p>
              <p className="font-mono text-xs break-words text-muted-foreground">
                {gap.before.trim()} → {gap.after.trim()}
              </p>
              <p className="text-muted-foreground">
                {gapTexts[gap.state]}
                {gap.state === "excused" && ` ${gap.reason}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const verdicts: Record<
  BudgetFinding["verdict"],
  { readonly label: string; readonly tone: BadgeTone }
> = {
  within: { label: "Within", tone: "success" },
  warning: { label: "Warning", tone: "warning" },
  blocked: { label: "Over", tone: "danger" },
  not_measured: { label: "Not measured", tone: "neutral" },
};

function Budgets({
  record,
  naming,
}: {
  record: BudgetRecord;
  naming: boolean;
}) {
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        {naming && <>Issue #{record.issue}: </>}
        <span className="font-mono">
          {shortSha(record.headSha)}
        </span> against{" "}
        <span className="font-mono">{shortSha(record.baseSha)}</span> of the
        default branch.
      </p>
      <ul className="space-y-2">
        {record.findings.map((finding) => (
          <li
            key={finding.kind}
            className="item-row-flush space-y-1 [--item-bottom:0.25rem] [--item-top:0.25rem]"
          >
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">
                {budgetKindNames[finding.kind]}
              </span>
              <Badge tone={verdicts[finding.verdict].tone}>
                {verdicts[finding.verdict].label}
              </Badge>
            </p>
            <p className="text-muted-foreground">{finding.text}</p>
            {finding.causes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 break-words text-muted-foreground">
                {finding.causes.map((cause) => (
                  <li key={cause}>{cause}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Finding({
  floorId,
  pullRequest,
  finding,
}: {
  floorId: string;
  pullRequest: number;
  finding: ExploratoryFinding;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [busy, setBusy] = useState<"accept" | "dismiss">();
  const [problem, setProblem] = useState<string>();
  const decide = async (decision: "accept" | "dismiss") => {
    setBusy(decision);
    setProblem(undefined);
    const response = await postJson(
      `/api/floors/${encodeURIComponent(floorId)}/exploratory-findings/${encodeURIComponent(finding.id)}/${decision}`,
      {},
      session?.csrfToken,
    );
    if (!response.ok) {
      setProblem(
        (await readApiError(response)).message ?? "That did not work.",
      );
    }
    await queryClient.invalidateQueries(qualityQuery(floorId, pullRequest));
    setBusy(undefined);
  };
  return (
    <li className="item-row space-y-3 rounded-lg border p-3 text-sm">
      <div className="space-y-1">
        <h4 className="font-medium">{finding.title}</h4>
        <p className="break-words text-muted-foreground">{finding.observed}</p>
      </div>
      <ol
        aria-label={`Steps for ${finding.title}`}
        className="grid gap-3 sm:grid-cols-2"
      >
        {finding.steps.map((step, at) => {
          const shot = finding.recording[at];
          const url = `/api/floors/${encodeURIComponent(floorId)}/exploratory-recordings/${encodeURIComponent(shot ?? "")}`;
          return (
            // Steps may repeat: each is told apart by its place.
            <li key={at} className="min-w-0 space-y-1">
              <p className="break-words">
                {at + 1}. {step}
              </p>
              {shot !== undefined && (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="block overflow-hidden rounded-md border bg-muted/40"
                >
                  <img
                    src={url}
                    alt={`After step ${String(at + 1)}: ${step}`}
                    loading="lazy"
                    className="mx-auto max-h-64 w-auto max-w-full object-contain object-top"
                  />
                  <span className="sr-only">
                    {" "}
                    (opens full size in a new tab)
                  </span>
                </a>
              )}
            </li>
          );
        })}
      </ol>
      {finding.state === "waiting" ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            pending={busy === "accept"}
            disabled={busy !== undefined || session === undefined}
            onClick={() => void decide("accept")}
          >
            File an issue
          </Button>
          <Button
            size="sm"
            variant="outline"
            pending={busy === "dismiss"}
            disabled={busy !== undefined || session === undefined}
            onClick={() => void decide("dismiss")}
          >
            Dismiss
          </Button>
        </div>
      ) : finding.issue === null ? (
        <p className="text-muted-foreground">
          {finding.state === "dismissed"
            ? "You dismissed it."
            : "Its issue is being filed."}
        </p>
      ) : (
        <p className="text-muted-foreground">
          Filed as{" "}
          <a
            href={finding.issue.url}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-foreground hover:underline"
          >
            #{finding.issue.number}
          </a>
          .
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </li>
  );
}

function Explored({
  floorId,
  exploration,
}: {
  floorId: string;
  exploration: Exploration;
}) {
  const { findings, outcome, reason, tokens } = exploration;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {explorationOutcomeTexts[outcome]}
        {reason !== "" && ` ${reason}`}
        {outcome !== "running" &&
          ` It used ${tokens.toLocaleString("en-GB")} tokens at ${shortSha(exploration.headSha)}, and ${findings.length === 0 ? "found nothing that broke twice" : `found ${String(findings.length)} ${findings.length === 1 ? "thing that breaks" : "things that break"}`}.`}
      </p>
      {findings.length > 0 && (
        <ul aria-label="What broke" className="space-y-3">
          {findings.map((finding) => (
            <Finding
              key={finding.id}
              floorId={floorId}
              pullRequest={exploration.pullRequest}
              finding={finding}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Everything measured of a pull request, for its own page. */
export function PullRequestQualityView({
  floorId,
  pullRequest,
}: {
  floorId: string;
  pullRequest: number;
}) {
  const { data, isError } = useQuality(floorId, pullRequest);
  const { data: evidence } = useQuery(evidenceQuery(floorId, pullRequest));
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        What was measured of it could not be loaded.
      </p>
    );
  }
  if (data === undefined) {
    return null;
  }
  const { risk, testStrength, budgets, exploration } = data;
  return (
    <>
      {risk !== null && (
        <Risk risk={risk} latest={evidence?.pullRequest?.headSha} />
      )}
      {testStrength.length > 0 && (
        <Section title="Test Strength">
          {testStrength.map((record) => (
            <Strength
              key={record.issue}
              record={record}
              naming={testStrength.length > 1}
            />
          ))}
        </Section>
      )}
      {budgets.length > 0 && (
        <Section title="Regression Budgets">
          {budgets.map((record) => (
            <Budgets
              key={record.issue}
              record={record}
              naming={budgets.length > 1}
            />
          ))}
        </Section>
      )}
      {exploration !== null && (
        <Section title="Exploratory QA">
          <Explored floorId={floorId} exploration={exploration} />
        </Section>
      )}
    </>
  );
}
