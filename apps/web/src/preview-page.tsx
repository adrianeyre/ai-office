import {
  previewIsLive,
  previewLinkSchema,
  pullRequestPath,
} from "@ai-office/shared";
import { MonitorPlay } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { browser, postJson, readApiError } from "./api.ts";
import { AppLink } from "./app-link.tsx";
import {
  PreviewControls,
  PreviewOutput,
  PreviewState,
  PreviewUnavailable,
  takePreviewIntent,
  usePreview,
} from "./preview.tsx";

// The tab Open preview opens (Seeing the change PRD, FR-258, FR-262,
// FR-266): it starts the pull request's Preview, shows how the start goes,
// and once the app answers asks for a one-time link and goes on to it. A
// start that fails stays here, with its output.

export function PreviewPage({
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
  /** Whether the Owner asked for it to be opened, here or from the button. */
  const [wanted, setWanted] = useState(false);
  const [linkProblem, setLinkProblem] = useState<string>();
  const asked = useRef(false);
  const going = useRef(false);
  const preview = status?.preview ?? null;
  const ready = csrfToken !== undefined && status !== undefined;

  const open = useCallback(async () => {
    going.current = false;
    setLinkProblem(undefined);
    await send("start");
    setWanted(true);
  }, [send]);

  useEffect(() => {
    if (!ready || asked.current) {
      return;
    }
    asked.current = true;
    if (
      takePreviewIntent(floorId, pullRequest) &&
      status.unavailable === null
    ) {
      // After this render, as if the Owner had pressed it here.
      void Promise.resolve().then(open);
    }
  }, [ready, status, floorId, pullRequest, open]);

  const running = preview?.state === "running";
  useEffect(() => {
    if (!wanted || !running || going.current || csrfToken === undefined) {
      return;
    }
    // Once: a link is spent by the tab that opens it.
    going.current = true;
    void (async () => {
      const response = await postJson(
        `/api/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}/preview/link`,
        {},
        csrfToken,
      );
      if (response.ok) {
        browser.replace(previewLinkSchema.parse(await response.json()).url);
      } else {
        setWanted(false);
        setLinkProblem(
          (await readApiError(response)).message ??
            "The Preview could not be opened.",
        );
      }
    })().catch(() => {
      setWanted(false);
      setLinkProblem("AI Office could not be reached.");
    });
  }, [wanted, running, csrfToken, floorId, pullRequest]);

  const shown = problem ?? linkProblem;
  const live = preview !== null && previewIsLive(preview.state);
  return (
    <section className="space-y-6">
      <PageHeader
        title={`Preview of pull request #${String(pullRequest)}`}
        description={
          <AppLink href={pullRequestPath(floorId, pullRequest)}>
            Its screenshots
          </AppLink>
        }
      />
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The Preview&apos;s state could not be loaded.
        </p>
      )}
      {status?.unavailable != null && (
        <PreviewUnavailable reason={status.unavailable} floorId={floorId} />
      )}
      {preview !== null && <PreviewState preview={preview} />}
      {preview?.state === "starting" && (
        <p className="text-sm text-muted-foreground">
          It is copying the branch, setting it up and starting the app. It opens
          in this tab once the app answers, often after a minute or more.
        </p>
      )}
      {wanted && running && shown === undefined && (
        <LoadingMessage>Opening it…</LoadingMessage>
      )}
      {shown !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {shown}
        </p>
      )}
      {status?.unavailable === null && (
        <div className="flex flex-wrap items-center gap-2">
          {preview?.state !== "starting" && (
            <Button
              type="button"
              size="sm"
              pending={busy === "start"}
              disabled={!ready || busy !== undefined}
              onClick={() => void open()}
            >
              <MonitorPlay aria-hidden />
              {preview?.state === "failed" ? "Try again" : "Open preview"}
            </Button>
          )}
          {live && (
            <PreviewControls
              status={status}
              busy={busy}
              disabled={csrfToken === undefined}
              send={async (action) => {
                going.current = false;
                await send(action);
              }}
            />
          )}
        </div>
      )}
      {preview !== null && preview.state !== "running" && (
        <PreviewOutput preview={preview} open />
      )}
    </section>
  );
}
