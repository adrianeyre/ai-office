import type { EventType } from "@ai-office/events/schema";
import {
  deploymentStateNames,
  floorDeploymentsSchema,
  mergedIssuesSchema,
  type DeployedPullRequest,
  type Deployment,
  type EnvironmentStatus,
  type FloorDeployments,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import { getJson } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { useOwnerAction } from "./owner-action.ts";

// What a Floor has deployed (Deployments PRD, FR-439, FR-445 to FR-447):
// each Environment's commit, since when and how far behind it is; Deploy
// and Roll back, with every pull request each concerns; and which
// Environments a merged issue has reached. A Floor that deploys nothing
// shows nothing. Pull requests' titles are shown as the text they are.

/** The events that change it. */
export const deploymentEventTypes: readonly EventType[] = [
  "deployment.approved",
  "deployment.started",
  "deployment.ended",
];

const key = (floorId: string) => ["floors", floorId, "deployments"] as const;
const url = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/deployments`;

const isUnderWay = (data: FloorDeployments | undefined): boolean =>
  data?.environments.some(({ active }) => active !== null) === true;

export const deploymentsQuery = (floorId: string) =>
  queryOptions({
    queryKey: key(floorId),
    queryFn: () => getJson(url(floorId), floorDeploymentsSchema),
    // Where a run, or the checks on a commit, have got to is in no event.
    refetchInterval: ({ state }) =>
      isUnderWay(state.data)
        ? 15_000
        : state.data?.configured === true
          ? 60_000
          : false,
  });

export const mergedIssuesQuery = (floorId: string) =>
  queryOptions({
    queryKey: [...key(floorId), "merged"],
    queryFn: () => getJson(`${url(floorId)}/merged`, mergedIssuesSchema),
  });

/** Reads the Floor's Deployments again as each starts and ends (FR-447). */
export function useLiveDeployments(floorId: string): void {
  useEventStream(
    {
      floorId,
      types: [
        ...deploymentEventTypes,
        // A commit is ready for production.
        "notice.raised",
        "pull_request.merged",
        "merge_watch.green",
        "merge_watch.broken",
        "config.changed",
      ],
    },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries({ queryKey: key(floorId) });
      },
    },
  );
}

const plural = (count: number, word: string) =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

const tones: Readonly<Record<Deployment["state"], BadgeTone>> = {
  waiting: "neutral",
  starting: "info",
  running: "info",
  waiting_for_github: "warning",
  succeeded: "success",
  failed: "danger",
  cancelled: "warning",
  unknown: "warning",
};

function Commit({ sha }: { sha: string }) {
  return <code className="font-mono text-xs">{sha.slice(0, 7)}</code>;
}

function RunLink({ deployment }: { deployment: Deployment }) {
  return deployment.runUrl === null ? null : (
    <a
      href={deployment.runUrl}
      target="_blank"
      rel="noreferrer"
      className="underline"
    >
      Its run on GitHub
    </a>
  );
}

function PullRequests({
  label,
  pullRequests,
}: {
  label: string;
  pullRequests: readonly DeployedPullRequest[];
}) {
  return (
    <ul
      aria-label={label}
      // Focusable, so a long list scrolls with the keyboard too.
      tabIndex={0}
      className="max-h-60 list-disc space-y-0.5 overflow-y-auto pl-5"
    >
      {pullRequests.map(({ number, title, url: href, migration }) => (
        <li key={number} className="break-words">
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline"
          >
            #{number}
          </a>{" "}
          {title}
          {migration === true && (
            <>
              {" "}
              <Badge tone="warning">Changed a migration</Badge>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Environment({ environment }: { environment: EnvironmentStatus }) {
  const { name, kind, live, active, waiting, latest, notLive } = environment;
  return (
    <li className="item-row space-y-1 rounded-lg border p-3">
      <p className="font-medium">
        {name}
        {name.toLowerCase() !== kind && (
          <span className="font-normal text-muted-foreground"> ({kind})</span>
        )}
      </p>
      {live === null ? (
        <p className="text-muted-foreground">
          Nothing has been deployed here yet.
        </p>
      ) : (
        <p>
          <Commit sha={live.commitSha} /> is live
          {live.endedAt !== null && ` since ${when(live.endedAt)}`}
          {live.rollback && ", after a rollback"}.
          {notLive !== null &&
            (notLive === 0
              ? " Everything merged is live."
              : ` ${plural(notLive, "merged pull request")} ${notLive === 1 ? "is" : "are"} not live yet.`)}
        </p>
      )}
      {active !== null && (
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone={tones[active.state]}>
            {deploymentStateNames[active.state]}
          </Badge>
          <span>
            {active.rollback ? "Rolling back to" : "Deploying"}{" "}
            <Commit sha={active.commitSha} />
          </span>
          <RunLink deployment={active} />
        </p>
      )}
      {waiting !== null && (
        <p className="text-muted-foreground">
          <Commit sha={waiting.commitSha} /> is next.
        </p>
      )}
      {latest !== null && latest.state !== "succeeded" && active === null && (
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone={tones[latest.state]}>
            {deploymentStateNames[latest.state]}
          </Badge>
          <span>
            The {latest.rollback ? "rollback" : "Deployment"} of{" "}
            <Commit sha={latest.commitSha} />. {latest.reason}
          </span>
          <RunLink deployment={latest} />
        </p>
      )}
    </li>
  );
}

/** A Floor's Environments, and the Owner's choices for production. */
export function DeploymentsPanel({
  floorId,
  heading: Heading = "h3",
  className,
}: {
  floorId: string;
  heading?: "h3" | "h4";
  className?: string;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data, isError } = useQuery(deploymentsQuery(floorId));
  const { busy, problem, ready: signedIn, run, send } = useOwnerAction();
  if (data === undefined) {
    return isError ? (
      <p role="alert" className="text-sm text-destructive">
        This Floor&apos;s Deployments could not be loaded.
      </p>
    ) : null;
  }
  if (!data.configured) {
    return null;
  }
  const act = (name: string, path: string, body: unknown) =>
    void run(name, async () => {
      try {
        await send("POST", `${url(floorId)}${path}`, body);
      } finally {
        await queryClient.invalidateQueries({ queryKey: key(floorId) });
      }
    });
  const { ready, notReady, rollback, rolledBack } = data;
  const production =
    data.environments.find(({ kind }) => kind === "production")?.name ??
    "production";
  const migrated = rollback?.pullRequests.filter(({ migration }) => migration);
  const disabled = busy !== undefined || !signedIn;
  return (
    <section
      aria-labelledby={id}
      className={cn("space-y-3 text-sm", className)}
    >
      <Heading id={id} className="text-base font-medium">
        Deployments
      </Heading>
      {data.problem !== null && (
        <p role="alert" className="text-destructive">
          {data.problem}
        </p>
      )}
      <ul aria-label="Environments" className="space-y-2">
        {data.environments.map((environment) => (
          <Environment key={environment.kind} environment={environment} />
        ))}
      </ul>
      {rolledBack !== null && (
        <div className="space-y-2 rounded-lg border p-3">
          <p>
            Production was rolled back to <Commit sha={rolledBack.commitSha} />.{" "}
            {rolledBack.reason} It is not offered again until you say that you
            have seen this.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              act("seen", `/${encodeURIComponent(rolledBack.id)}/seen`, {});
            }}
          >
            I have seen it
          </Button>
        </div>
      )}
      {rollback !== null && (
        <div className="space-y-2 rounded-lg border p-3">
          <p>
            {rollback.pullRequests.length === 0 ? (
              <>
                Rolling back deploys <Commit sha={rollback.commitSha} /> again,
                the last that worked, and takes no pull request out.
              </>
            ) : (
              <>
                Rolling back to <Commit sha={rollback.commitSha} />, the last
                that worked, takes out{" "}
                {plural(rollback.pullRequests.length, "pull request")}:
              </>
            )}
          </p>
          <PullRequests
            label="Pull requests a rollback takes out"
            pullRequests={rollback.pullRequests}
          />
          <p className="font-medium">
            Database changes are not undone.
            {migrated !== undefined &&
              migrated.length > 0 &&
              ` ${migrated.map(({ number }) => `#${String(number)}`).join(", ")} changed a migration: check that the older code works with it.`}
          </p>
          <Button
            size="sm"
            variant="destructive"
            disabled={disabled}
            onClick={() => {
              act(
                "rollback",
                `/${encodeURIComponent(rollback.deploymentId)}/roll-back`,
                { commitSha: rollback.commitSha },
              );
            }}
          >
            {busy === "rollback"
              ? "Rolling back…"
              : `Roll back to ${rollback.commitSha.slice(0, 7)}`}
          </Button>
        </div>
      )}
      {ready !== null && (
        <div className="space-y-2 rounded-lg border p-3">
          <p>
            <Commit sha={ready.commitSha} /> is ready for {production}
            {ready.pullRequests.length === 0
              ? ". No pull request is new in it."
              : `, with ${plural(ready.pullRequests.length, "pull request")}:`}
          </p>
          <PullRequests
            label="Pull requests ready for production"
            pullRequests={ready.pullRequests}
          />
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => {
              act("deploy", "", { commitSha: ready.commitSha });
            }}
          >
            {busy === "deploy"
              ? "Deploying…"
              : `Deploy ${ready.commitSha.slice(0, 7)} to ${production}`}
          </Button>
        </div>
      )}
      {notReady !== null && notReady !== "" && rolledBack === null && (
        <p className="text-muted-foreground">{notReady}</p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      <MergedIssues floorId={floorId} />
    </section>
  );
}

/** Which Environments one merged issue, or pull request, has reached. */
export function ReachedEnvironments({
  floorId,
  issue,
  pullRequest,
  className,
}: {
  floorId: string;
  className?: string;
  issue?: number;
  pullRequest?: number;
}) {
  const { data } = useQuery(mergedIssuesQuery(floorId));
  const found = data?.issues.find(
    (each) =>
      each.issue === issue ||
      (pullRequest !== undefined && each.pullRequests.includes(pullRequest)),
  );
  if (found === undefined || found.environments.length === 0) {
    return null;
  }
  return (
    <span className={cn("inline-flex flex-wrap gap-1", className)}>
      {found.environments.map(({ kind, name, live }) => (
        <Badge key={kind} tone={live ? "success" : "neutral"}>
          {live ? `Live in ${name}` : `Not in ${name}`}
        </Badge>
      ))}
    </span>
  );
}

const shownIssues = 10;

function MergedIssues({ floorId }: { floorId: string }) {
  const { data } = useQuery(mergedIssuesQuery(floorId));
  if (data === undefined || data.issues.length === 0) {
    return null;
  }
  return (
    <details>
      <summary className="cursor-pointer font-medium">
        Issues merged lately
      </summary>
      <ul aria-label="Issues merged lately" className="mt-2 space-y-1">
        {data.issues.slice(0, shownIssues).map(({ issue }) => (
          <li key={issue} className="flex flex-wrap items-center gap-2">
            <span>#{issue}</span>
            <ReachedEnvironments floorId={floorId} issue={issue} />
          </li>
        ))}
      </ul>
    </details>
  );
}
