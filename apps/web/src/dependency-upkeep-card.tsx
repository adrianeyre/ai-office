import {
  dependencyUpkeepSchema,
  weekdayNames,
  type DependencyUpkeepOverview,
  type DependencyUpkeepSettings,
  type Floor,
  type UpkeepRun,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { selectClass } from "@/lib/utils.ts";

import { getJson, readApiError, sendJson } from "./api.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Dependency Upkeep in its settings (its PRD, FR-649, FR-652,
// FR-657, FR-659): when it runs, running it now, and what each week came
// to: the upgrades made, those left out with why, and the major versions,
// each with a button that files an issue for it.

const pathOf = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/dependency-upkeep`;

const upkeepQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "dependency-upkeep"],
    queryFn: () => getJson(pathOf(floorId), dependencyUpkeepSchema),
    // While it chooses a week's upgrades, what it chose.
    refetchInterval: ({ state }) =>
      state.data?.runs.some(({ status }) => status === "choosing") === true
        ? 5000
        : false,
  });

const statuses = {
  choosing: ["Choosing upgrades", "info"],
  working: ["Waiting for its merge", "info"],
  merged: ["Merged", "success"],
  closed: ["Closed", "neutral"],
  nothing: ["Nothing to upgrade", "neutral"],
  failed: ["Failed", "danger"],
} as const satisfies Record<UpkeepRun["status"], readonly [string, string]>;

function Upgrades({ run }: { readonly run: UpkeepRun }) {
  const made = run.upgrades.filter((upgrade) => upgrade.made !== false);
  const left = [
    ...run.upgrades.filter((upgrade) => upgrade.made === false),
    ...run.leftOut,
  ];
  return (
    <>
      {made.length > 0 && (
        <ul aria-label="Upgrades" className="space-y-1">
          {made.map((upgrade) => (
            <li key={upgrade.name} className="break-words">
              <code>{upgrade.name}</code> {upgrade.from} → {upgrade.to}
              {upgrade.alert !== null && (
                <>
                  {" "}
                  <Badge tone="warning">
                    Security Alert
                    {upgrade.alert.issue === null
                      ? ""
                      : ` #${String(upgrade.alert.issue)}`}
                  </Badge>
                </>
              )}
              {upgrade.made === null && (
                <span className="text-muted-foreground"> (being made)</span>
              )}
              {upgrade.changed !== "" && (
                <span className="block text-muted-foreground">
                  Changed: <bdi>{upgrade.changed}</bdi>
                </span>
              )}
              {upgrade.fixed !== "" && (
                <span className="block text-muted-foreground">
                  Fixed: <bdi>{upgrade.fixed}</bdi>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {left.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            {String(left.length)} left out
          </summary>
          <ul aria-label="Left out" className="mt-1 space-y-1">
            {left.map(({ name, reason }) => (
              <li key={name} className="break-words text-muted-foreground">
                <code>{name}</code>: <bdi>{reason}</bdi>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Schedule({
  overview: { settings, nextRunAt, timeZone },
  disabled,
  onSave,
}: {
  readonly overview: DependencyUpkeepOverview;
  readonly disabled: boolean;
  readonly onSave: (settings: DependencyUpkeepSettings) => Promise<void>;
}) {
  const id = useId();
  const [draft, setDraft] = useState(settings);
  const changed =
    draft.enabled !== settings.enabled ||
    draft.day !== settings.day ||
    draft.time !== settings.time;
  return (
    <form
      aria-label="Dependency Upkeep"
      className="space-y-3"
      onSubmit={(event: SyntheticEvent) => {
        event.preventDefault();
        void onSave(draft);
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={draft.enabled}
          disabled={disabled}
          onChange={(event) => {
            setDraft({ ...draft, enabled: event.target.checked });
          }}
        />
        Upgrade this repository&apos;s npm packages once a week
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-day`}>Day</Label>
          <select
            id={`${id}-day`}
            className={selectClass}
            value={draft.day}
            disabled={disabled}
            onChange={(event) => {
              setDraft({ ...draft, day: Number(event.target.value) });
            }}
          >
            {weekdayNames.map((name, day) => (
              <option key={name} value={day}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-time`}>Time</Label>
          <Input
            id={`${id}-time`}
            type="time"
            required
            value={draft.time}
            disabled={disabled}
            onChange={(event) => {
              setDraft({ ...draft, time: event.target.value });
            }}
          />
        </div>
        <Button type="submit" variant="outline" disabled={disabled || !changed}>
          Save
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {nextRunAt === null
          ? "It is off."
          : `Next: ${new Date(nextRunAt).toLocaleString("en-GB", {
              timeZone,
              dateStyle: "full",
              timeStyle: "short",
            })} (${timeZone}).`}
      </p>
    </form>
  );
}

export function DependencyUpkeepCard({ floor }: { readonly floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const query = upkeepQuery(floor.id);
  const { data: overview, error } = useQuery(query);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const archived = floor.archivedAt !== null;

  const send = async (
    method: "PUT" | "POST",
    path: string,
    body: unknown,
  ): Promise<void> => {
    setPending(true);
    setProblem(undefined);
    try {
      const response = await sendJson(
        method,
        `${pathOf(floor.id)}${path}`,
        body,
        session?.csrfToken,
      );
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(
          problems?.join(" ") ?? message ?? "AI Office could not do that.",
        );
        return;
      }
      queryClient.setQueryData(
        query.queryKey,
        dependencyUpkeepSchema.parse(await response.json()),
      );
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card id="dependency-upkeep">
      <CardHeader>
        <CardTitle>
          <h2>Dependency Upkeep</h2>
        </CardTitle>
        <CardDescription>
          One pull request of minor and patch upgrades a week, each at least 7
          days old and tested by the coder. AI Office never merges it: you do,
          whatever this Floor&apos;s Merge Policy says.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        {overview !== undefined && (
          <>
            <Schedule
              key={JSON.stringify(overview.settings)}
              overview={overview}
              disabled={pending || archived}
              onSave={(settings) => send("PUT", "/settings", settings)}
            />
            {problem !== undefined && (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            )}
            {overview.settings.enabled && !archived && (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void send("POST", "/runs", {})}
              >
                Run it now
              </Button>
            )}
            {overview.runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                It has not run yet.
              </p>
            ) : (
              <ul aria-label="Weeks" className="divide-y rounded-lg border">
                {overview.runs.map((run) => {
                  const [name, tone] = statuses[run.status];
                  return (
                    <li key={run.id} className="space-y-2 p-3 text-sm">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">Week of {run.week}</span>
                        <Badge tone={tone}>{name}</Badge>
                        {run.issue !== null && run.url !== null && (
                          <a
                            href={run.url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            Issue #{run.issue}
                          </a>
                        )}
                        {run.pullRequest !== null && (
                          <a
                            href={`https://github.com/${floor.repository}/pull/${String(run.pullRequest)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            PR #{run.pullRequest}
                          </a>
                        )}
                      </p>
                      {run.reason !== "" && (
                        <p className="break-words text-destructive">
                          {run.reason}
                        </p>
                      )}
                      <Upgrades run={run} />
                      {run.majors.length > 0 && (
                        <details>
                          <summary className="cursor-pointer">
                            {String(run.majors.length)} major{" "}
                            {run.majors.length === 1 ? "version" : "versions"},
                            not made
                          </summary>
                          <ul aria-label="Major versions" className="mt-1">
                            {run.majors.map((major) => (
                              <li
                                key={major.name}
                                className="flex flex-wrap items-center gap-2 py-1"
                              >
                                <span className="min-w-0 flex-1 break-words">
                                  <code>{major.name}</code> {major.from} →{" "}
                                  {major.to}
                                </span>
                                {major.issue !== null && major.url !== null ? (
                                  <a
                                    href={major.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="underline"
                                  >
                                    Issue #{major.issue}
                                  </a>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={pending || archived}
                                    aria-label={`File an issue for ${major.name} ${major.to}`}
                                    onClick={() =>
                                      void send(
                                        "POST",
                                        `/runs/${encodeURIComponent(run.id)}/majors`,
                                        { name: major.name },
                                      )
                                    }
                                  >
                                    File an issue
                                  </Button>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
