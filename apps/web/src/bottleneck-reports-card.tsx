import {
  bottleneckReportsSchema,
  putBackPath,
  reportStages,
  suggestionText,
  verdictText,
  waitText,
  type BottleneckReport,
  type Floor,
  type ReportStage,
  type ReportTime,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { TableFrame } from "@/components/ui/table-frame.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { formatTotal, useMoney } from "./money.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Bottleneck Reports in its settings (Bottleneck Report PRD,
// FR-617 to FR-624): where last week's issues waited, what rework cost, the
// one change suggested, which the Owner applies and can put back, and
// whether an earlier one helped.

const reportsPath = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/bottleneck-reports`;

const bottleneckReportsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "bottleneck-reports"],
    queryFn: () => getJson(reportsPath(floorId), bottleneckReportsSchema),
  });

const stageNames: Readonly<Record<ReportStage, string>> = {
  work: "Work",
  review: "Review",
  qa: "QA",
  docs: "Docs",
};

/** "21 December 2026": the Monday a week began on. */
const weekText = (week: string): string =>
  new Date(`${week}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-GB")} ${one}${count === 1 ? "" : "s"}`;

function TimeTable({ report }: { readonly report: BottleneckReport }) {
  const { working, waiting } = report.figures;
  const rows: {
    readonly name: string;
    readonly waited: ReportTime;
    readonly worked?: ReportTime;
  }[] = [
    ...reportStages.map((stage) => ({
      name: stageNames[stage],
      waited: waiting[stage],
      worked: working[stage],
    })),
    { name: "To be merged", waited: waiting.merge },
    { name: "For the Owner", waited: waiting.owner },
  ];
  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <TableFrame label="Time in each Stage, scrollable">
      <table className="w-full text-sm">
        <caption className="sr-only">
          Time spent waiting and working in each Stage
        </caption>
        <thead>
          <tr className="border-b text-muted-foreground">
            <th scope="col" className="px-3 py-2 text-left font-medium">
              Where
            </th>
            {[
              "Waited, middle issue",
              "Waited, in all",
              "Worked, middle issue",
              "Worked, in all",
            ].map((name) => (
              <th
                key={name}
                scope="col"
                className="px-3 py-2 text-right font-medium"
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, waited, worked }) => (
            <tr key={name} className="border-b last:border-0">
              <th scope="row" className="px-3 py-2 text-left font-normal">
                {name}
              </th>
              <td className={cell}>{waitText(waited.medianMs)}</td>
              <td className={cell}>{waitText(waited.totalMs)}</td>
              <td className={cell}>
                {worked === undefined ? "–" : waitText(worked.medianMs)}
              </td>
              <td className={cell}>
                {worked === undefined ? "–" : waitText(worked.totalMs)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

function Figures({ report }: { readonly report: BottleneckReport }) {
  const money = useMoney();
  const { rework, unknownMs, issues } = report.figures;
  const rounds = [
    rework.reviewRounds > 0 && counted(rework.reviewRounds, "review round"),
    rework.qaRounds > 0 && counted(rework.qaRounds, "QA round"),
    rework.designRounds > 0 && counted(rework.designRounds, "design round"),
  ].filter((text) => text !== false);
  return (
    <div className="space-y-3">
      {report.tooFew && (
        <p className="text-sm">
          There was too little work to compare: {counted(issues, "issue")}{" "}
          finished.
        </p>
      )}
      {issues > 0 && <TimeTable report={report} />}
      {rework.issues > 0 ? (
        <p className="text-sm">
          Rework: {counted(rework.issues, "issue")} sent back, for{" "}
          {waitText(rework.ms)}
          {rounds.length > 0 && ` over ${rounds.join(", ")} after the first`}.
          It used {counted(rework.tokens, "token")}, an estimated{" "}
          {formatTotal(rework.costUsd, money)}.
        </p>
      ) : (
        issues > 0 && <p className="text-sm">No issue was sent back.</p>
      )}
      {unknownMs > 0 && (
        <p className="text-sm text-muted-foreground">
          {waitText(unknownMs)} is unknown: no event says where the issue was.
        </p>
      )}
    </div>
  );
}

function Suggestion({
  report,
  floorId,
  archived,
}: {
  readonly report: BottleneckReport;
  readonly floorId: string;
  readonly archived: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { suggestion, applied } = report;
  if (suggestion === null) {
    return (
      <p className="text-sm">
        <span className="font-medium">No change suggested.</span>{" "}
        {report.noSuggestion}
      </p>
    );
  }

  const send = async (url: string, body: object): Promise<void> => {
    setPending(true);
    setProblem(undefined);
    try {
      const response = await postJson(url, body, session?.csrfToken);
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
      // The Floor's settings or its Agents may have changed too.
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] !== "activity",
      });
    }
  };

  const url = `${reportsPath(floorId)}/${String(report.id)}`;
  // A setting is put back through its event, an added Agent by the report.
  const putBack = (): Promise<void> =>
    applied?.eventId == null
      ? send(`${url}/put-back`, {})
      : send(putBackPath(applied.eventId), {});
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        <span className="font-medium">Suggested:</span>{" "}
        {suggestionText(suggestion)}
      </p>
      <p className="text-muted-foreground">{suggestion.why}</p>
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      {applied !== null && (
        <div className="flex flex-wrap items-center gap-3">
          <Badge>{applied.standing ? "Applied" : "Put back or changed"}</Badge>
          {applied.standing && !applied.judged && (
            <span className="text-muted-foreground">
              A later report says whether it helped.
            </span>
          )}
          {applied.standing && !archived && (
            <Button
              size="sm"
              variant="outline"
              pending={pending}
              onClick={() => void putBack()}
            >
              Put back
            </Button>
          )}
        </div>
      )}
      {report.canApply && !archived && (
        <Button
          size="sm"
          onClick={() => {
            setConfirming(true);
          }}
        >
          Apply
        </Button>
      )}
      <Dialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
        }}
        title="Apply this change?"
        closeLabel="Close, and change nothing"
        footer={
          <>
            <Button
              pending={pending}
              onClick={() => void send(`${url}/apply`, {})}
            >
              Apply the change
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
          {suggestionText(suggestion)} You can put it back afterwards.
        </p>
      </Dialog>
    </div>
  );
}

export function BottleneckReportsCard({ floor }: { readonly floor: Floor }) {
  const { data, error } = useQuery(bottleneckReportsQuery(floor.id));
  const [chosen, setChosen] = useState<number>();
  const reports = data?.reports ?? [];
  const report = reports.find(({ id }) => id === chosen) ?? reports[0];
  return (
    <Card id="bottleneck-reports">
      <CardHeader>
        <CardTitle>
          <h2>Bottleneck Reports</h2>
        </CardTitle>
        <CardDescription>
          Every Monday, where the week&apos;s finished issues waited and what
          rework cost, from recorded events. Nothing changes unless you apply
          it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s Bottleneck Reports could not be loaded.
          </p>
        )}
        {data !== undefined && report === undefined && (
          <p className="text-sm text-muted-foreground">
            None yet. The first is written on Monday.
          </p>
        )}
        {report !== undefined && (
          <article
            aria-label={`Week of ${weekText(report.week)}`}
            className="space-y-4"
          >
            <h3 className="font-medium">
              Week of {weekText(report.week)}:{" "}
              {counted(report.figures.issues, "issue")} finished
            </h3>
            {report.verdict !== null && (
              <p className="text-sm">{verdictText(report.verdict)}</p>
            )}
            <Figures report={report} />
            <Suggestion
              key={report.id}
              report={report}
              floorId={floor.id}
              archived={floor.archivedAt !== null}
            />
          </article>
        )}
        {reports.length > 1 && (
          <nav aria-label="Earlier reports">
            <ul className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
              {reports.map(({ id, week }) => (
                <li key={id}>
                  <Button
                    size="sm"
                    variant={id === report?.id ? "secondary" : "outline"}
                    aria-current={id === report?.id}
                    onClick={() => {
                      setChosen(id);
                    }}
                  >
                    {weekText(week)}
                  </Button>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </CardContent>
    </Card>
  );
}
