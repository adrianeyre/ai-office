import {
  maxReleaseNotesLength,
  parseReleaseVersion,
  releaseResponseSchema,
  releaseTag,
  type ReleaseChecks,
  type ReleaseProposal,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { sessionQuery } from "./session.ts";

// A Floor's release proposal in its Manager chat (Releases PRD, FR-314 to
// FR-322): the version and notes for the Owner to edit, the commit its tag
// goes on, that commit's checks, and Approve and Discard. Nothing is tagged
// or published before Approve. The notes are shown as the text they are:
// they hold other people's pull request titles.

/** How often checks still running are read again. */
const runningChecksMs = 30_000;

const releaseUrl = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/release`;

/** The Floor's open proposal (`GET /api/floors/:floorId/release`). */
export const releaseQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "release"],
    queryFn: () => getJson(releaseUrl(floorId), releaseResponseSchema),
    refetchInterval: ({ state }) =>
      state.data?.proposal?.checks.state === "pending"
        ? runningChecksMs
        : false,
  });

const checksText: Record<ReleaseChecks["state"], string> = {
  passed: "Every check on it has passed.",
  failed: "A check on it failed:",
  pending: "Checks on it are still running:",
  none: "No check ran on it.",
  unknown: "Its checks could not be read just now. Approving reads them again.",
};

function Checks({ checks }: { checks: ReleaseChecks }) {
  return (
    <div className="space-y-1 text-sm">
      <p>{checksText[checks.state]}</p>
      {checks.problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5">
          {checks.problems.map(({ name, outcome, url }) => (
            <li key={`${name} ${outcome}`}>
              {url === null ? (
                name
              ) : (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  {name}
                </a>
              )}{" "}
              {outcome}
            </li>
          ))}
        </ul>
      )}
      {!checks.statusesRead && (
        <p className="text-xs text-muted-foreground">
          Only GitHub&apos;s check runs are read: a CI tool that reports a
          commit status alone is not seen.
        </p>
      )}
    </div>
  );
}

function ProposalForm({
  proposal,
  busy,
  ready,
  onApprove,
  onDiscard,
}: {
  proposal: ReleaseProposal;
  /** Whether the Owner's session is known, so it can be acted on. */
  ready: boolean;
  busy: "approve" | "discard" | undefined;
  onApprove: (approval: {
    version: string;
    notes: string;
    releaseAnyway: boolean;
  }) => void;
  onDiscard: () => void;
}) {
  const id = useId();
  const [version, setVersion] = useState(proposal.version);
  const [notes, setNotes] = useState(proposal.notes);
  const [anyway, setAnyway] = useState(false);
  // Approved before, and not finished: it goes on as it was approved.
  const finishing = proposal.state === "publishing";
  const valid = parseReleaseVersion(version.trim()) !== undefined;
  const tag = releaseTag(version, proposal.lastVersion);
  const held = proposal.checks.problems.length > 0;
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="space-y-3 rounded-lg border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onApprove({
          version: version.trim(),
          notes,
          releaseAnyway: held && anyway,
        });
      }}
    >
      <div className="space-y-1">
        <h3
          id={`${id}-title`}
          className="flex flex-wrap items-center gap-2 font-semibold"
        >
          Release {proposal.repository}
          <Badge tone={finishing ? "warning" : "info"}>
            {finishing ? "Not finished" : "Proposed"}
          </Badge>
        </h3>
        <p className="text-sm text-muted-foreground">
          {proposal.lastVersion === null
            ? "The first release"
            : `After ${proposal.lastVersion}`}
          , with {proposal.pullRequests} pull request
          {proposal.pullRequests === 1 ? "" : "s"}, on commit{" "}
          <code title={proposal.commitSha}>
            {proposal.commitSha.slice(0, 7)}
          </code>{" "}
          of {proposal.branch}. What has merged since waits for the next
          release.
        </p>
      </div>
      {finishing && (
        <p role="note" className="text-sm">
          {proposal.version} was approved, but GitHub does not have its release
          yet. Approve it again to finish it.
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor={`${id}-version`}>Version</Label>
        <Input
          id={`${id}-version`}
          value={version}
          readOnly={finishing}
          maxLength={50}
          aria-invalid={!valid}
          aria-describedby={`${id}-tag`}
          className="max-w-48 font-mono"
          onChange={(event) => {
            setVersion(event.target.value);
          }}
        />
        <p id={`${id}-tag`} className="text-xs text-muted-foreground">
          {valid
            ? `Its tag will be ${tag}.`
            : "Give three numbers, such as v1.5.0."}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-notes`}>Notes, in Markdown</Label>
        <textarea
          id={`${id}-notes`}
          rows={10}
          value={notes}
          readOnly={finishing}
          maxLength={maxReleaseNotesLength}
          className="block w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onChange={(event) => {
            setNotes(event.target.value);
          }}
        />
      </div>
      {proposal.workflows.length > 0 && (
        <p className="text-sm">
          Its tag will start {proposal.workflows.join(", ")}.
        </p>
      )}
      <Checks checks={proposal.checks} />
      {held && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={anyway}
            onChange={(event) => {
              setAnyway(event.target.checked);
            }}
          />
          Release anyway
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={!valid || !ready || busy !== undefined}
          pending={busy === "approve"}
        >
          {busy === "approve"
            ? "Releasing…"
            : finishing
              ? "Approve again"
              : "Approve"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!ready || busy !== undefined}
          pending={busy === "discard"}
          onClick={onDiscard}
        >
          Discard
        </Button>
      </div>
      {finishing && (
        <p className="text-xs text-muted-foreground">
          Discarding it leaves the tag {proposal.version}, if it was made, on
          GitHub.
        </p>
      )}
    </form>
  );
}

/** The Floor's open release proposal; nothing when it has none. */
export function ReleaseCard({ floorId }: { floorId: string }) {
  const queryClient = useQueryClient();
  const { data } = useQuery(releaseQuery(floorId));
  const { data: session } = useQuery(sessionQuery);
  const [busy, setBusy] = useState<"approve" | "discard" | undefined>();
  const [problem, setProblem] = useState<
    { readonly id: number; readonly text: string } | undefined
  >();
  const proposal = data?.proposal ?? null;
  const alert =
    problem !== undefined &&
    (proposal === null || problem.id === proposal.id) ? (
      <p role="alert" className="text-sm text-destructive">
        {problem.text}
      </p>
    ) : null;
  // One replaced or discarded meanwhile leaves why it was not approved.
  if (proposal === null) {
    return alert;
  }

  const post = async (
    action: "approve" | "discard",
    body: unknown,
  ): Promise<void> => {
    setBusy(action);
    setProblem(undefined);
    const say = (text: string) => {
      setProblem({ id: proposal.id, text });
    };
    try {
      const response = await postJson(
        `${releaseUrl(floorId)}/${String(proposal.id)}/${action}`,
        body,
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        say(
          error.message ?? error.problems?.join(" ") ?? "It could not be done.",
        );
      }
    } catch {
      say("AI Office could not be reached. Try again.");
    } finally {
      // Gone once released or discarded; otherwise as it is now, with its
      // checks as approving read them.
      await queryClient.invalidateQueries({
        queryKey: releaseQuery(floorId).queryKey,
      });
      setBusy(undefined);
    }
  };

  return (
    <div className="space-y-2">
      <ProposalForm
        // Another proposal, or this one approved, starts from its own text.
        key={`${String(proposal.id)} ${proposal.state}`}
        proposal={proposal}
        busy={busy}
        ready={session !== undefined}
        onApprove={(approval) => {
          void post("approve", approval);
        }}
        onDiscard={() => {
          void post("discard", {});
        }}
      />
      {alert}
    </div>
  );
}
