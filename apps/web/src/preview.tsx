import type { EventType } from "@ai-office/events/schema";
import {
  previewApprovalWarning,
  previewIdleMinutes,
  previewIsLive,
  previewPagePath,
  previewStatusSchema,
  shortSha,
  type Preview,
  type PreviewStatus,
  type PreviewUnavailableReason,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, MonitorPlay, RotateCcw, Square } from "lucide-react";
import { useId, useState } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";

import { postJson, getJson, readApiError } from "./api.ts";
import { AppLink } from "./app-link.tsx";
import { useEventStream } from "./event-stream.ts";
import { sessionQuery } from "./session.ts";
import { pullRequestKey } from "./visual-evidence.tsx";

// Open preview (Seeing the change PRD, FR-258, FR-261, FR-264 to FR-266;
// scenarios 3 to 5): wherever AI Office shows an open pull request, the
// button that runs its branch for the Owner to use, with the Preview's
// state, the commit it runs and how many it is behind, Restart and Stop.
// Where Previews are not set up, the button says what to set. The button
// opens AI Office's own page in a new tab (preview-page.tsx), which starts
// the Preview and goes on to it once it runs.

const previewUrl = (floorId: string, pullRequest: number): string =>
  `/api/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}/preview`;

/** How often a live Preview is read again while no event says it changed. */
const livePollMs = 20_000;
/** The same while it starts, for its output. */
const startingPollMs = 3_000;

/** A pull request's Preview (`GET …/pull-requests/:n/preview`). */
export const previewQuery = (floorId: string, pullRequest: number) =>
  queryOptions({
    queryKey: [...pullRequestKey(floorId, pullRequest), "preview"],
    queryFn: () =>
      getJson(previewUrl(floorId, pullRequest), previewStatusSchema),
    // The pull request may move on, or the Preview go idle, with no event
    // that reaches here.
    refetchInterval: ({ state: { data } }) =>
      data?.preview?.state === "starting"
        ? startingPollMs
        : data?.preview?.state === "running"
          ? livePollMs
          : false,
  });

/** The events that change a Preview, or the head it is held against. */
const previewEventTypes: readonly EventType[] = [
  "preview.starting",
  "preview.running",
  "preview.stopped",
  "preview.failed",
  "branch.pushed",
  "repository.changed",
  "pull_request.merged",
  "config.changed",
];

/** A pull request's Preview, kept current, and what the Owner can do to it. */
export function usePreview(floorId: string, pullRequest: number) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const query = previewQuery(floorId, pullRequest);
  const { data: status, isError } = useQuery(query);
  const [busy, setBusy] = useState<"start" | "stop" | "restart">();
  const [problem, setProblem] = useState<string>();
  useEventStream(
    { floorId, types: [...previewEventTypes] },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries(query);
      },
    },
  );

  const send = async (action: "start" | "stop" | "restart"): Promise<void> => {
    setBusy(action);
    setProblem(undefined);
    try {
      const response = await postJson(
        `${previewUrl(floorId, pullRequest)}/${action}`,
        {},
        session?.csrfToken,
      );
      if (response.ok) {
        await queryClient.cancelQueries(query);
        queryClient.setQueryData(
          query.queryKey,
          previewStatusSchema.parse(await response.json()),
        );
      } else {
        setProblem(
          (await readApiError(response)).message ?? "That did not work.",
        );
      }
    } catch {
      setProblem("AI Office could not be reached.");
    } finally {
      setBusy(undefined);
    }
  };
  return {
    status,
    isError,
    busy,
    problem,
    send,
    csrfToken: session?.csrfToken,
  };
}

// The Owner's click, for the tab it opens. Without it the page asks first:
// a link from elsewhere, or a tab restored days later, starts nothing.

const intentKey = (floorId: string, pullRequest: number): string =>
  `ai-office:open-preview:${floorId}#${String(pullRequest)}`;
/** How long the new tab has to load. */
const intentMs = 60_000;

/** Notes that the Owner pressed Open preview. */
export function askForPreview(floorId: string, pullRequest: number): void {
  try {
    localStorage.setItem(intentKey(floorId, pullRequest), String(Date.now()));
  } catch {
    // Storage is blocked: the tab asks instead.
  }
}

/** Whether they just did, once. */
export function takePreviewIntent(
  floorId: string,
  pullRequest: number,
): boolean {
  try {
    const key = intentKey(floorId, pullRequest);
    const at = Number(localStorage.getItem(key) ?? Number.NaN);
    localStorage.removeItem(key);
    return Math.abs(Date.now() - at) < intentMs;
  } catch {
    return false;
  }
}

/** What to set up before a Preview can run (scenario 5). */
export function PreviewUnavailable({
  reason,
  floorId,
}: {
  reason: PreviewUnavailableReason;
  floorId: string;
}) {
  const settings = `/floor-settings/${encodeURIComponent(floorId)}`;
  return {
    no_domain: (
      <p>
        Previews are off: they need a preview domain, a different site from AI
        Office&apos;s own. Set one under{" "}
        <AppLink href="/general-settings#previews">
          Previews in General Settings
        </AppLink>
        ; its DNS and certificates are in the guide to deploying.
      </p>
    ),
    no_start_command: (
      <p>
        This Floor has no Start command and Port, which say how to run its app.
        Set them in{" "}
        <AppLink href={settings}>this Floor&apos;s settings</AppLink>.
      </p>
    ),
    no_sandboxes: (
      <p>
        Previews run in containers, which this AI Office is not set up for: set
        SANDBOX_GATEWAY_URL where it runs.
      </p>
    ),
  }[reason];
}

const stateBadges: Readonly<
  Record<Preview["state"], { label: string; tone: BadgeTone }>
> = {
  starting: { label: "Preview starting", tone: "info" },
  running: { label: "Preview running", tone: "success" },
  failed: { label: "Preview failed", tone: "danger" },
  stopped: { label: "Preview stopped", tone: "neutral" },
};

/** Its state, its commit, and how far the pull request has moved on. */
export function PreviewState({ preview }: { preview: Preview }) {
  const { label, tone } = stateBadges[preview.state];
  const movedOn = preview.headSha !== preview.latestSha;
  return (
    <div role="status" className="space-y-1 text-sm">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone={tone}>
          {preview.state === "starting" && <Spinner className="size-3" />}
          {label}
        </Badge>
        <span>
          at <span className="font-mono">{shortSha(preview.headSha)}</span>
        </span>
        {movedOn && (
          <Badge tone="warning">
            {preview.behind === null || preview.behind === 0
              ? `Not the latest, ${shortSha(preview.latestSha)}`
              : `${String(preview.behind)} commit${preview.behind === 1 ? "" : "s"} behind`}
          </Badge>
        )}
      </p>
      {preview.reason !== "" && (
        <p className="text-muted-foreground">
          {preview.state === "stopped"
            ? `It stopped because ${preview.reason}.`
            : preview.reason}
        </p>
      )}
    </div>
  );
}

/** What it printed, redacted, while it starts and once it failed (FR-266). */
export function PreviewOutput({
  preview,
  open,
}: {
  preview: Preview;
  open: boolean;
}) {
  if (preview.output === "") {
    return null;
  }
  return (
    <details open={open} className="text-sm">
      <summary className="cursor-pointer">Recent output</summary>
      <pre
        tabIndex={0}
        aria-label="The Preview's recent output"
        className="mt-1 max-h-80 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words"
      >
        {preview.output}
      </pre>
    </details>
  );
}

/** Restart and Stop. */
export function PreviewControls({
  status,
  busy,
  disabled,
  send,
}: {
  status: PreviewStatus;
  busy: string | undefined;
  disabled: boolean;
  send: (action: "stop" | "restart") => Promise<void>;
}) {
  const { preview } = status;
  if (preview === null) {
    return null;
  }
  return (
    <>
      {status.unavailable === null && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || busy !== undefined}
          pending={busy === "restart"}
          onClick={() => void send("restart")}
        >
          <RotateCcw aria-hidden />
          Restart
        </Button>
      )}
      {previewIsLive(preview.state) && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || busy !== undefined}
          pending={busy === "stop"}
          onClick={() => void send("stop")}
        >
          <Square aria-hidden />
          Stop
        </Button>
      )}
    </>
  );
}

/** Open preview, for one open pull request. */
export function OpenPreview({
  floorId,
  pullRequest,
}: {
  floorId: string;
  pullRequest: number;
}) {
  const { status, isError, busy, problem, send, csrfToken } = usePreview(
    floorId,
    pullRequest,
  );
  const [explained, setExplained] = useState(false);
  const id = useId();
  if (status === undefined) {
    return isError ? (
      <p className="text-sm text-muted-foreground">
        The Preview&apos;s state could not be loaded.
      </p>
    ) : null;
  }
  const { preview, unavailable } = status;
  const name = `Open preview of pull request #${String(pullRequest)}`;
  return (
    <div
      role="group"
      aria-label={`Preview of pull request #${String(pullRequest)}`}
      className="space-y-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        {unavailable === null ? (
          <Button size="sm" variant="outline" asChild>
            <a
              href={previewPagePath(floorId, pullRequest)}
              target="_blank"
              rel="noopener"
              aria-label={`${name} (opens in a new tab)`}
              onClick={() => {
                askForPreview(floorId, pullRequest);
              }}
            >
              <MonitorPlay aria-hidden />
              Open preview
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={name}
            aria-expanded={explained}
            aria-controls={id}
            onClick={() => {
              setExplained(!explained);
            }}
          >
            <MonitorPlay aria-hidden />
            Open preview
          </Button>
        )}
        <PreviewControls
          status={status}
          busy={busy}
          disabled={csrfToken === undefined}
          send={send}
        />
      </div>
      {unavailable !== null && (
        <div id={id} hidden={!explained} className="text-sm">
          <PreviewUnavailable reason={unavailable} floorId={floorId} />
        </div>
      )}
      {preview !== null && <PreviewState preview={preview} />}
      {(preview?.state === "failed" || preview?.state === "starting") && (
        <PreviewOutput preview={preview} open={preview.state === "failed"} />
      )}
      {preview?.state === "running" && (
        <p className="text-xs text-muted-foreground">
          It stops after {previewIdleMinutes} minutes without a request.
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Beside **Approve and merge** (FR-265): the Owner opened a Preview of this
 * pull request, but not of the commit about to merge.
 */
export function PreviewApprovalWarning({
  floorId,
  pullRequest,
  sha,
}: {
  floorId: string;
  pullRequest: number;
  /** The commit about to merge, where the action names it. */
  sha: string | undefined;
}) {
  const { data } = useQuery(previewQuery(floorId, pullRequest));
  const warning = previewApprovalWarning(
    data?.openedSha ?? null,
    sha ?? data?.preview?.latestSha ?? null,
  );
  return warning === null ? null : (
    <p
      role="note"
      className="flex items-start gap-2 rounded-md border border-tone-warning-foreground/40 bg-tone-warning p-2 text-sm text-tone-warning-foreground"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      {warning}
    </p>
  );
}
