import type { EventType } from "@ai-office/events/schema";
import {
  jointBatchListSchema,
  jointBatchStatusLabels,
  jointIssueStateLabels,
  maxJointNoteLength,
  type JointBatch,
  type JointBatchStatus,
  type JointIssue,
  type JointIssueState,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, MessageSquareReply, OctagonX, RotateCcw } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";
import { LoadingMessage, Spinner } from "@/components/ui/spinner.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { floorQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

// The Joint Batches on a Floor's whiteboard (their PRD, FR-335): one Goal
// worked across several Floors. The leading Floor's whiteboard shows the
// whole Plan, with each issue's Floor and where it is, what each other
// Floor's Manager said of its part, and the Owner's choices: approve it,
// send it back with a note or discard it, and once it is under way, replan
// the rest or stop it. Another Floor's shows its own part, with links to
// the issues it waits for and to the leading Floor. They change live.

const jointBatchesUrl = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/joint-batches`;

/** The Joint Batches a Floor leads or is part of, newest first. */
export const jointBatchesQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "joint-batches"],
    queryFn: () => getJson(jointBatchesUrl(floorId), jointBatchListSchema),
  });

const jointEventTypes: readonly EventType[] = [
  "joint_batch.changed",
  // An issue's state moves on with its Batch and its pull request.
  "batch.started",
  "batch.finished",
];

const underWay: readonly JointBatchStatus[] = [
  "planning",
  "awaiting_approval",
  "in_progress",
];

const issueTones: Record<
  JointIssueState,
  "neutral" | "info" | "success" | "warning"
> = {
  planned: "neutral",
  waiting: "neutral",
  working: "info",
  merged: "success",
  failed: "warning",
  dropped: "neutral",
};

/** The Joint Batch each of the Floor's Batches is a part of, by Batch. */
export function useJointOfBatches(floorId: string): Map<number, number> {
  const { data } = useQuery(jointBatchesQuery(floorId));
  return new Map(
    (data?.jointBatches ?? []).flatMap((joint) =>
      joint.issues.flatMap((issue) =>
        issue.floorId === floorId && issue.batchId !== null
          ? [[issue.batchId, joint.id] as const]
          : [],
      ),
    ),
  );
}

function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium hover:underline"
    >
      {children}
    </a>
  );
}

/** An issue's name: its link on GitHub once filed, or its title alone. */
function IssueName({ issue }: { issue: JointIssue }) {
  return issue.issue === null ? (
    <>{issue.title}</>
  ) : (
    <>
      <ExternalLink href={issue.issue.url}>#{issue.issue.number}</ExternalLink>{" "}
      {issue.title}
    </>
  );
}

function IssueRow({
  joint,
  issue,
  showFloor,
}: {
  joint: JointBatch;
  issue: JointIssue;
  showFloor: boolean;
}) {
  const nameOf = (floorId: string) =>
    joint.floors.find(({ id }) => id === floorId)?.name ?? floorId;
  const waitsFor = joint.issues.filter(({ key }) =>
    issue.dependsOn.includes(key),
  );
  return (
    <li className="item-row space-y-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {showFloor && <Badge tone="indigo">{nameOf(issue.floorId)}</Badge>}
        <span className="min-w-0 break-words font-medium">
          <IssueName issue={issue} />
        </span>
        <Badge tone={issueTones[issue.state]}>
          {jointIssueStateLabels[issue.state]}
        </Badge>
        {issue.pullRequest !== null && (
          <ExternalLink href={issue.pullRequest.url}>
            PR #{issue.pullRequest.number}
          </ExternalLink>
        )}
      </div>
      {waitsFor.length > 0 && (
        <div className="text-xs text-muted-foreground">
          Waits for:
          <ul
            aria-label={`What “${issue.title}” waits for`}
            className="ml-4 list-disc"
          >
            {waitsFor.map((other) => (
              <li key={other.key}>
                {nameOf(other.floorId)}: <IssueName issue={other} /> (
                {jointIssueStateLabels[other.state].toLowerCase()})
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer">What it asks for</summary>
        <p className="mt-1 whitespace-pre-wrap break-words">{issue.body}</p>
        <ul
          aria-label={`Acceptance criteria of “${issue.title}”`}
          className="ml-4 list-disc"
        >
          {issue.acceptanceCriteria.map((criterion) => (
            <li key={criterion} className="break-words">
              {criterion}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/** What the Owner can do with a Joint Batch, on its leading Floor. */
function Choices({ floorId, joint }: { floorId: string; joint: JointBatch }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data: floor } = useQuery(floorQuery(floorId));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Discarding and stopping cannot be taken back, so each is asked twice.
  const [confirming, setConfirming] = useState<"discard" | "stop" | null>(null);
  const noteId = useId();
  const awaiting = joint.status === "awaiting_approval";
  const started = joint.approvedVersion !== null;
  const failed = joint.issues.some(({ state }) => state === "failed");
  if (!underWay.includes(joint.status) || (!awaiting && !started)) {
    return null;
  }

  const send = async (
    choice: "approve" | "request-changes" | "discard" | "replan" | "stop",
    body: object = {},
  ) => {
    setBusy(true);
    setProblem(null);
    const response = await postJson(
      `${jointBatchesUrl(floorId)}/${String(joint.id)}/${choice}`,
      body,
      session?.csrfToken,
    );
    setBusy(false);
    setConfirming(null);
    if (response.ok) {
      setNote(null);
    } else {
      setProblem(
        (await readApiError(response)).message ?? "That did not work.",
      );
    }
    await queryClient.invalidateQueries(jointBatchesQuery(floorId));
  };

  const disabled = busy || session === undefined || floor?.archivedAt !== null;
  const version = { version: joint.version };
  if (confirming !== null) {
    const stopping = confirming === "stop";
    return (
      <div
        role="group"
        aria-label="Are you sure?"
        className="space-y-2 text-sm"
      >
        <p>
          {stopping
            ? "Stop it all? What has not started never will, the work under way is handed to you, and what merged stays merged."
            : started
              ? "Discard this version? The Joint Batch goes on with the version you approved before."
              : "Discard the Plan? Nothing is filed, and nothing starts."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={disabled}
            onClick={() => void send(confirming, stopping ? {} : version)}
          >
            {stopping ? "Yes, stop it" : "Yes, discard it"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setConfirming(null);
            }}
          >
            Keep it
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {awaiting && (
          <>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => void send("approve", version)}
            >
              <Check aria-hidden />
              Approve the Plan
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-expanded={note !== null}
              onClick={() => {
                setNote(note === null ? "" : null);
              }}
            >
              <MessageSquareReply aria-hidden />
              Ask for changes
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setConfirming("discard");
              }}
            >
              Discard
            </Button>
          </>
        )}
        {joint.status === "in_progress" && failed && (
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={() => void send("replan")}
          >
            <RotateCcw aria-hidden />
            Replan the rest
          </Button>
        )}
        {started && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setConfirming("stop");
            }}
          >
            <OctagonX aria-hidden />
            Stop the Joint Batch
          </Button>
        )}
      </div>
      {awaiting && note !== null && (
        <form
          aria-label="Ask for changes"
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void send("request-changes", { ...version, note: note.trim() });
          }}
        >
          <Label htmlFor={noteId} className="text-xs">
            What should the Manager change?
          </Label>
          <textarea
            id={noteId}
            value={note}
            maxLength={maxJointNoteLength}
            rows={3}
            disabled={disabled}
            onChange={(event) => {
              setNote(event.target.value);
            }}
            className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={disabled || note.trim() === ""}
          >
            Ask the Manager to replan
          </Button>
        </form>
      )}
      {problem !== null && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/** One Joint Batch: the whole of it on its leading Floor, or this Floor's part. */
function JointBatchView({
  floorId,
  joint,
  headingLevel,
}: {
  floorId: string;
  joint: JointBatch;
  headingLevel: 2 | 3;
}) {
  const headingId = useId();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const Subheading = headingLevel === 2 ? "h3" : "h4";
  const leads = joint.leadFloorId === floorId;
  const lead = joint.floors.find(({ id }) => id === joint.leadFloorId);
  const issues = leads
    ? joint.issues
    : joint.issues.filter((issue) => issue.floorId === floorId);
  const checks = leads
    ? joint.checks
    : joint.checks.filter((check) => check.floorId === floorId);
  const nameOf = (id: string) =>
    joint.floors.find((floor) => floor.id === id)?.name ?? id;
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-xl border bg-card p-4"
    >
      <header className="space-y-1">
        <Heading id={headingId} className="font-semibold">
          Joint Batch {joint.id}: {jointBatchStatusLabels[joint.status]}
        </Heading>
        <p className="whitespace-pre-wrap break-words text-sm">{joint.goal}</p>
        <p className="text-xs text-muted-foreground">
          {leads ? (
            <>
              This Floor leads it, across{" "}
              {joint.floors.map(({ name }) => name).join(", ")}.
            </>
          ) : (
            <>
              This Floor&apos;s part. {lead?.name ?? joint.leadFloorId} leads
              it:{" "}
              <Link
                to="/floors/$floorId/whiteboard"
                params={{ floorId: joint.leadFloorId }}
                search={{ joint: joint.id }}
                className="font-medium hover:underline"
              >
                see the whole Plan
              </Link>
              .
            </>
          )}
        </p>
      </header>
      {joint.status === "planning" && (
        <p
          role="status"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Spinner className="size-3" />
          The Managers are planning. Nothing new starts until you approve the
          Plan.
        </p>
      )}
      {joint.problem !== null && (
        <p role="alert" className="break-words text-sm text-destructive">
          {joint.problem}
        </p>
      )}
      {leads && joint.note !== null && (
        <figure
          aria-label="The changes you asked for"
          className="space-y-1 rounded-md border-l-2 border-primary bg-muted/50 p-2 text-sm"
        >
          <figcaption className="text-xs text-muted-foreground">
            You asked for changes:
          </figcaption>
          <blockquote className="whitespace-pre-wrap break-words">
            {joint.note}
          </blockquote>
        </figure>
      )}
      {leads && joint.summary !== "" && (
        <p className="whitespace-pre-wrap break-words text-sm">
          {joint.version !== null && <>Version {joint.version}. </>}
          {joint.summary}
        </p>
      )}
      {leads && joint.suggestion !== "" && (
        <p role="note" className="break-words text-sm">
          The Manager suggests: {joint.suggestion} It cannot add a Floor itself:
          name it in a new Goal.
        </p>
      )}
      {issues.length > 0 && (
        <ol
          aria-label={
            leads
              ? "Every issue of the Joint Batch"
              : "This Floor's issues in the Joint Batch"
          }
          className="space-y-2"
        >
          {issues.map((issue) => (
            <IssueRow
              key={issue.key}
              joint={joint}
              issue={issue}
              showFloor={leads}
            />
          ))}
        </ol>
      )}
      {checks.length > 0 && (
        <div className="space-y-1 text-sm">
          <Subheading className="font-medium">
            {leads
              ? "The other Managers’ checks"
              : "This Floor’s Manager’s check"}
          </Subheading>
          <ul className="space-y-1">
            {checks.map((check) => (
              <li key={check.floorId} className="break-words">
                {nameOf(check.floorId)}, {check.manager}:{" "}
                {check.concerns.length === 0 ? (
                  "no concerns"
                ) : (
                  <ul className="ml-4 list-disc">
                    {check.concerns.map((concern) => (
                      <li key={concern}>{concern}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {leads && <Choices key={joint.version} floorId={floorId} joint={joint} />}
    </section>
  );
}

/**
 * The Floor's Joint Batches: those under way and the one `jointId` names, as
 * a Notice links it, then the rest folded away. Nothing where it has none.
 */
export function JointBatches({
  floorId,
  jointId,
  headingLevel,
}: {
  floorId: string;
  jointId?: number | undefined;
  headingLevel: 2 | 3;
}) {
  const queryClient = useQueryClient();
  useEventStream(
    { floorId, types: jointEventTypes },
    {
      onEvent: () => {
        void queryClient.invalidateQueries(jointBatchesQuery(floorId));
      },
    },
  );
  const { data, error } = useQuery(jointBatchesQuery(floorId));
  if (error !== null) {
    return (
      <p role="alert" className="text-destructive">
        {error.message}
      </p>
    );
  }
  if (data === undefined) {
    return <LoadingMessage>Loading the Joint Batches…</LoadingMessage>;
  }
  const isShown = (joint: JointBatch) =>
    joint.id === jointId || underWay.includes(joint.status);
  const shown = data.jointBatches.filter(isShown);
  const past = data.jointBatches.filter((joint) => !isShown(joint));
  const view = (joint: JointBatch) => (
    <JointBatchView
      key={joint.id}
      floorId={floorId}
      joint={joint}
      headingLevel={headingLevel}
    />
  );
  return (
    <>
      {shown.map(view)}
      {past.length > 0 && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-sm">
            Earlier Joint Batches ({past.length})
          </summary>
          {past.map(view)}
        </details>
      )}
    </>
  );
}
