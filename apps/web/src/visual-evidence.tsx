import type { EventType } from "@ai-office/events/schema";
import {
  evidencePairs,
  evidenceSummary,
  pullRequestEvidenceSchema,
  shortSha,
  type EvidenceImage,
  type EvidencePair,
  type VisualEvidence,
} from "@ai-office/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Images } from "lucide-react";
import { useId } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { cn } from "@/lib/utils.ts";

import { getJson } from "./api.ts";
import { useEventStream } from "./event-stream.ts";

// Visual Evidence (Seeing the change PRD, FR-255; scenario 1): the screens
// a pull request changes, before and after, at both widths, as QA captured
// them. It is in the approval Notice, beside Approve and merge, and on the
// pull request's own page. Each screenshot says its screen, width and
// commit, opens full size in a new tab, and is marked once the pull request
// has moved on from it (FR-253).

/** Everything asked about a pull request is under this key. */
export const pullRequestKey = (floorId: string, pullRequest: number) =>
  ["floors", floorId, "pull-requests", pullRequest] as const;

/** A pull request and its evidence (`GET …/pull-requests/:n/evidence`). */
export const evidenceQuery = (floorId: string, pullRequest: number) =>
  queryOptions({
    queryKey: [...pullRequestKey(floorId, pullRequest), "evidence"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}/evidence`,
        pullRequestEvidenceSchema,
      ),
  });

/** The events that change the evidence, or the head it is held against. */
const evidenceEventTypes: readonly EventType[] = [
  "visual_evidence.captured",
  "branch.pushed",
  "repository.changed",
  "pull_request.merged",
];

/** Keeps the pull request's evidence current while mounted. */
export function useLiveEvidence(floorId: string, pullRequest: number): void {
  useEventStream(
    { floorId, types: [...evidenceEventTypes] },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries(evidenceQuery(floorId, pullRequest));
      },
    },
  );
}

const sideNames = { before: "Before", after: "After" } as const;

/** One screenshot, with what it shows. */
function Shot({
  floorId,
  image,
  latest,
}: {
  floorId: string;
  image: EvidenceImage;
  /** The pull request's head now; undefined when it is not known. */
  latest: string | undefined;
}) {
  const url = `/api/floors/${encodeURIComponent(floorId)}/evidence-images/${encodeURIComponent(image.id)}`;
  const what = `${image.screen}, ${image.side} the change, ${String(image.width)} px wide, at commit ${shortSha(image.sha)}`;
  const outOfDate = latest !== undefined && latest !== image.headSha;
  return (
    <figure className="min-w-0 space-y-1.5">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="block overflow-hidden rounded-lg border bg-muted/40 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <img
          src={url}
          alt={what}
          loading="lazy"
          className="mx-auto max-h-96 w-auto max-w-full object-contain object-top"
        />
        <span className="sr-only"> (opens full size in a new tab)</span>
      </a>
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {sideNames[image.side]}
        </span>
        <span>{image.width} px</span>
        <span className="font-mono">{shortSha(image.sha)}</span>
        {image.takenBy === "designer" && <span>by the designer</span>}
        {outOfDate && (
          <Badge tone="warning">
            Not the latest: taken at {shortSha(image.headSha)}
          </Badge>
        )}
      </figcaption>
    </figure>
  );
}

function Pair({
  floorId,
  pair,
  latest,
}: {
  floorId: string;
  pair: EvidencePair;
  latest: string | undefined;
}) {
  return (
    <li
      aria-label={`${pair.screen}, ${String(pair.width)} px`}
      className="grid gap-3 @md:grid-cols-2"
    >
      {pair.before === null ? (
        <p className="self-center text-sm text-muted-foreground">
          No “before” at {pair.width} px.
        </p>
      ) : (
        <Shot floorId={floorId} image={pair.before} latest={latest} />
      )}
      {pair.after === null ? (
        <p className="self-center text-sm text-muted-foreground">
          No “after” at {pair.width} px.
        </p>
      ) : (
        <Shot floorId={floorId} image={pair.after} latest={latest} />
      )}
    </li>
  );
}

function IssueEvidence({
  floorId,
  evidence,
  latest,
  most,
  naming,
}: {
  floorId: string;
  evidence: VisualEvidence;
  latest: string | undefined;
  /** The most screens to show; the rest are on the pull request's page. */
  most: number;
  /** Whether to say which issue it is, when there are several. */
  naming: boolean;
}) {
  const pairs = evidencePairs(evidence.images);
  const screens = [...new Set(pairs.map(({ screen }) => screen))];
  const summary = evidenceSummary(evidence);
  return (
    <div className="space-y-3">
      {naming && <p className="text-sm font-medium">Issue #{evidence.issue}</p>}
      {summary !== "" && (
        <p className="text-sm text-muted-foreground">{summary}</p>
      )}
      {screens.slice(0, most).map((screen) => (
        <section key={screen} aria-label={screen} className="space-y-2">
          <p className="text-sm font-medium">
            {screen}
            {pairs.every(
              (pair) => pair.screen !== screen || pair.before === null,
            ) && (
              <span className="ml-2 font-normal text-muted-foreground">
                New screen
              </span>
            )}
          </p>
          <ul className="space-y-3">
            {pairs
              .filter((pair) => pair.screen === screen)
              .map((pair) => (
                <Pair
                  key={pair.width}
                  floorId={floorId}
                  pair={pair}
                  latest={latest}
                />
              ))}
          </ul>
        </section>
      ))}
      {screens.length > most && (
        <PullRequestPageLink
          floorId={floorId}
          pullRequest={evidence.pullRequest}
        >
          See all {screens.length} screens
        </PullRequestPageLink>
      )}
      {evidence.problems.length > 0 && (
        <ul
          aria-label="Not captured"
          className="space-y-1 text-sm text-muted-foreground"
        >
          {evidence.problems.map(({ screen, reason }) => (
            <li key={`${screen}: ${reason}`}>
              <span className="font-medium">{screen}</span>: {reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A link to AI Office's own page about a pull request. */
export function PullRequestPageLink({
  floorId,
  pullRequest,
  className,
  children,
}: {
  floorId: string;
  pullRequest: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      to="/floors/$floorId/pull-requests/$pullRequest"
      params={{ floorId, pullRequest: String(pullRequest) }}
      className={cn(
        "inline-flex items-center gap-1 text-sm underline-offset-4 hover:underline",
        className,
      )}
    >
      <Images aria-hidden className="size-3.5" />
      {children}
    </Link>
  );
}

/**
 * A pull request's Visual Evidence, before and after; nothing while QA has
 * not checked it.
 */
export function VisualEvidenceView({
  floorId,
  pullRequest,
  most = Infinity,
  whenNone,
}: {
  floorId: string;
  pullRequest: number;
  most?: number;
  /** What to say when there is none. */
  whenNone?: string;
}) {
  const id = useId();
  useLiveEvidence(floorId, pullRequest);
  const { data, isError } = useQuery(evidenceQuery(floorId, pullRequest));
  if (isError) {
    return (
      <p className="text-sm text-muted-foreground">
        The screenshots could not be loaded.
      </p>
    );
  }
  if (data === undefined || data.evidence.length === 0) {
    return data === undefined || whenNone === undefined ? null : (
      <p className="text-sm text-muted-foreground">{whenNone}</p>
    );
  }
  return (
    <section aria-labelledby={id} className="@container space-y-3">
      <h3 id={id} className="text-sm font-medium">
        Before and after
      </h3>
      {data.evidence.map((evidence) => (
        <IssueEvidence
          key={evidence.issue}
          floorId={floorId}
          evidence={evidence}
          latest={data.pullRequest?.headSha}
          most={most}
          naming={data.evidence.length > 1}
        />
      ))}
    </section>
  );
}
