import {
  alertKindNames,
  alertSeverities,
  floorSchema,
  securityAlertOverviewSchema,
  type AlertSeverity,
  type Floor,
  type SecurityAlertOverview,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";

import { getJson, readApiError, sendJson } from "./api.ts";
import { floorQuery, floorsQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Security Alerts in its settings (Security alerts PRD, FR-343,
// FR-344, FR-347): the severities issues are filed for, saved as each is
// ticked; whether each kind of alert can be read, and what is missing when
// it cannot; and the issues with alerts still open, most severe first.

const securityAlertsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "security-alerts"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/security-alerts`,
        securityAlertOverviewSchema,
      ),
  });

const severityTones = {
  critical: "danger",
  high: "warning",
  medium: "info",
  low: "neutral",
} as const;

type Read = SecurityAlertOverview["reads"][number];

/** How reading a kind of alert last went, and what to do about it. */
const readText = ({ kind, status, reason }: Read): string => {
  switch (status) {
    case "working":
      return "Being read every hour.";
    case "not_permitted":
      return `Not read: the GitHub App lacks a permission. To have issues filed for them, give it “${alertKindNames[kind].permission}” on GitHub and accept the change. Everything else works without it.`;
    case "turned_off":
      return "Not read: GitHub has them turned off for this repository, or has never run them.";
    case "failed":
      return `Could not be read: ${reason}. AI Office tries again every hour.`;
  }
};

export function SecurityAlertsCard({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, error } = useQuery(securityAlertsQuery(floor.id));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const archived = floor.archivedAt !== null;

  const save = async (chosen: readonly AlertSeverity[]) => {
    setSaving(true);
    setProblem(undefined);
    try {
      const response = await sendJson(
        "PATCH",
        `/api/floors/${encodeURIComponent(floor.id)}`,
        { alertSeverities: chosen },
        session?.csrfToken,
      );
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(
          problems?.join(" ") ?? message ?? "The severities were not saved.",
        );
        return;
      }
      queryClient.setQueryData(
        floorQuery(floor.id).queryKey,
        floorSchema.parse(await response.json()),
      );
      await queryClient.invalidateQueries(floorsQuery);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card id="security-alerts">
      <CardHeader>
        <CardTitle>
          <h2>Security alerts</h2>
        </CardTitle>
        <CardDescription>
          AI Office files an issue for GitHub&apos;s security alerts on this
          repository, most severe first. Each waits until you label it
          ai-office.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <fieldset className="space-y-2" disabled={saving || archived}>
          <legend className="text-sm font-medium">File issues for</legend>
          <div className="flex flex-wrap gap-4">
            {alertSeverities.map((severity) => (
              <label key={severity} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={floor.alertSeverities.includes(severity)}
                  onChange={(event) =>
                    void save(
                      alertSeverities.filter((each) =>
                        each === severity
                          ? event.target.checked
                          : floor.alertSeverities.includes(each),
                      ),
                    )
                  }
                />
                <span className="capitalize">{severity}</span>
              </label>
            ))}
          </div>
          {floor.alertSeverities.length === 0 && (
            <p className="text-xs text-muted-foreground">
              None is ticked, so no issue is filed.
            </p>
          )}
          {problem !== undefined && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
        </fieldset>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s security alerts could not be loaded.
          </p>
        )}
        {data !== undefined && (
          <>
            {data.reads.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Not read yet. AI Office reads them every hour.
              </p>
            ) : (
              <dl className="space-y-2 text-sm">
                {data.reads.map((read) => (
                  <div key={read.kind}>
                    <dt className="font-medium">
                      {alertKindNames[read.kind].name}
                    </dt>
                    <dd className="text-muted-foreground">{readText(read)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {data.issues.length > 0 && (
              <ol aria-label="Issues with open alerts" className="divide-y">
                {data.issues.map((issue) => (
                  <li
                    key={issue.issue}
                    className="item-row-flush flex flex-wrap items-center gap-2 py-2 text-sm"
                  >
                    <Badge tone={severityTones[issue.severity]}>
                      {issue.severity}
                    </Badge>
                    <a
                      href={issue.url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium hover:underline"
                    >
                      #{issue.issue}
                    </a>
                    <span className="min-w-0 break-words">{issue.subject}</span>
                    <span className="text-muted-foreground">
                      {issue.alerts === 1
                        ? "1 open alert"
                        : `${String(issue.alerts)} open alerts`}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
