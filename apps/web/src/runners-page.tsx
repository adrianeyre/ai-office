import {
  changeRunnerSchema,
  defaultRunnerCapacity,
  maxRunnerCapacity,
  newRunnerSchema,
  runnerCodeSchema,
  runnersSchema,
  type Runner,
  type RunnerCode,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
import { PageHeader } from "@/components/ui/page-header.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { getJson, readApiError, sendDelete, sendJson } from "./api.ts";
import { AppLink } from "./app-link.tsx";
import { CopyText } from "./mcp-servers/copy-text.tsx";
import { OwnerProofFields, useOwnerProof } from "./owner-proof.tsx";
import { sessionQuery } from "./session.ts";

// The Owner's Runners (Remote sandbox runners PRD, FR-685): each of the
// other machines that run sandboxes, whether it is connected, what it runs
// and when it was last seen; a code to add one; and how many sandboxes each
// runs at once.

/** Every Runner, oldest first (`GET /api/runners`). */
export const runnersQuery = queryOptions({
  queryKey: ["runners"],
  queryFn: async () => (await getJson("/api/runners", runnersSchema)).runners,
  // What each runs, and that it is alive, as it changes.
  refetchInterval: 5_000,
});

const when = (iso: string): string => new Date(iso).toLocaleString();

/** How a machine is, in a few words. */
export function runnerState(runner: Runner): string {
  if (!runner.connected) {
    return "Not connected";
  }
  return runner.problem === null ? "Ready" : `Given no work: ${runner.problem}`;
}

const Problems = ({ problems }: { problems: readonly string[] }) =>
  problems.length === 0 ? null : (
    <div role="alert">
      <ul className="space-y-1 text-sm text-destructive">
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
    </div>
  );

const capacityOf = (value: string): number | undefined =>
  value.trim() === "" ? undefined : Number(value);

function AddRunner() {
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState(String(defaultRunnerCapacity));
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<RunnerCode>();

  const make = async () => {
    const parsed = newRunnerSchema.safeParse({
      name,
      capacity: capacityOf(capacity),
    });
    const ready = proof.ready();
    setProblems(
      parsed.success ? [] : parsed.error.issues.map(({ message }) => message),
    );
    if (!parsed.success || !ready) {
      return;
    }
    setBusy(true);
    try {
      const response = await sendJson(
        "POST",
        "/api/runners/codes",
        { ...parsed.data, ...proof.proof },
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        if (!proof.refused(error)) {
          setProblems(error.problems ?? [error.message ?? "No code was made."]);
        }
        return;
      }
      setMade(runnerCodeSchema.parse(await response.json()));
      setName("");
      proof.reset();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Add a machine</h2>
        </CardTitle>
        <CardDescription>
          A Linux machine of your own, with Docker. It is sent the repositories
          its Agents work on, so add only machines you trust as you trust this
          one. Macs cannot be added yet.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <form
          noValidate
          aria-label="Add a machine"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void make();
          }}
        >
          <div className="flex flex-wrap gap-4">
            <div className="min-w-48 flex-1 space-y-2">
              <Label htmlFor="runner-name">Its name</Label>
              <Input
                id="runner-name"
                autoComplete="off"
                placeholder="loft"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="runner-capacity">Sandboxes at once</Label>
              <Input
                id="runner-capacity"
                type="number"
                inputMode="numeric"
                min={1}
                max={maxRunnerCapacity}
                value={capacity}
                onChange={(event) => {
                  setCapacity(event.target.value);
                }}
              />
            </div>
          </div>
          <OwnerProofFields
            id="runner"
            reason="Adding a machine lets it have your repositories."
            state={proof}
          />
          <Problems problems={problems} />
          <Button
            type="submit"
            pending={busy}
            disabled={busy || session === undefined || !proof.canProve}
          >
            {busy ? "Making…" : "Make a code"}
          </Button>
        </form>
        {made !== undefined && (
          <section
            role="status"
            aria-label={`The code for ${made.name}`}
            className="space-y-2 rounded-md border p-3 text-sm"
          >
            <p>
              On <strong>{made.name}</strong>, in a copy of AI Office&apos;s
              repository at this version, run this. The code works once, until{" "}
              {when(made.expiresAt)}, and is not shown again.
            </p>
            <CopyText
              what="the command"
              text={`docker/runner/start.sh ${window.location.origin} ${made.code}`}
            />
            <p className="text-muted-foreground">
              The machine then appears above. The first time takes some minutes,
              as it builds the sandbox images.
            </p>
          </section>
        )}
      </CardContent>
    </Card>
  );
}

function RunnerRow({ runner }: { runner: Runner }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [capacity, setCapacity] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const url = `/api/runners/${encodeURIComponent(runner.id)}`;

  const run = async (send: () => Promise<Response>, failed: string) => {
    setBusy(true);
    try {
      const response = await send();
      if (!response.ok) {
        const error = await readApiError(response);
        setProblems(error.problems ?? [error.message ?? failed]);
        return;
      }
      setProblems([]);
      setCapacity(undefined);
      setConfirming(false);
      await queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey });
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const parsed = changeRunnerSchema.safeParse({
      capacity: capacityOf(capacity ?? ""),
    });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    void run(
      () => sendJson("PATCH", url, parsed.data, session?.csrfToken),
      "It was not saved.",
    );
  };

  return (
    <li
      aria-label={runner.name}
      className="item-row-flush space-y-3 py-4 first:pt-0 last:pb-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium">{runner.name}</h3>
          <p className="text-sm">{runnerState(runner)}</p>
          <p className="text-xs text-muted-foreground">
            {runner.lastSeenAt === null
              ? "Never seen."
              : `Last seen ${when(runner.lastSeenAt)}.`}{" "}
            Added {when(runner.enrolledAt)}.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={confirming}
          aria-label={`Remove ${runner.name}`}
          onClick={() => {
            setConfirming(true);
          }}
        >
          Remove
        </Button>
      </div>
      <form
        noValidate
        aria-label={`Sandboxes on ${runner.name}`}
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={`runner-${runner.id}`}>Sandboxes at once</Label>
          <Input
            id={`runner-${runner.id}`}
            type="number"
            inputMode="numeric"
            min={1}
            max={maxRunnerCapacity}
            value={capacity ?? String(runner.capacity)}
            onChange={(event) => {
              setCapacity(event.target.value);
            }}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          aria-label={`Save sandboxes on ${runner.name}`}
          disabled={
            busy ||
            session === undefined ||
            capacity === undefined ||
            capacity === String(runner.capacity)
          }
        >
          Save
        </Button>
      </form>
      {runner.running.length === 0 ? (
        <p className="text-sm text-muted-foreground">It is running nothing.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {runner.running.map((lease) => (
            <li key={lease.lease}>
              Issue #{lease.issue} on {lease.floorId} ({lease.stage}), since{" "}
              {when(lease.startedAt)}
            </li>
          ))}
        </ul>
      )}
      <Problems problems={problems} />
      {confirming && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm font-medium">
            Remove {runner.name}? Its key stops working and its connection
            closes at once. What it is running starts again elsewhere.
          </p>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || session === undefined}
            onClick={() =>
              void run(
                () => sendDelete(url, session?.csrfToken),
                "It was not removed.",
              )
            }
          >
            Yes, remove {runner.name}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}

export function RunnersPage() {
  const { data: runners, isError } = useQuery(runnersQuery);
  return (
    <section className="space-y-6">
      <PageHeader
        title="Runners"
        description={
          <>
            Your other machines, which run Agents&apos; sandboxes too. AI Office
            fills its own machine first, up to its{" "}
            <AppLink href="/general-settings#sandboxes">sandbox limit</AppLink>,
            then the Runner with the most room.
          </>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Machines</h2>
          </CardTitle>
          <CardDescription>
            One that is silent for 2 minutes is lost: its work goes back in the
            queue and starts again elsewhere.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isError && (
            <p role="alert" className="text-sm text-destructive">
              The Runners could not be loaded.
            </p>
          )}
          {runners === undefined && !isError && (
            <LoadingMessage>Loading the Runners…</LoadingMessage>
          )}
          {runners?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              None yet: every sandbox runs on AI Office&apos;s own machine.
            </p>
          )}
          {runners !== undefined && runners.length > 0 && (
            <ul aria-label="Machines" className="divide-y">
              {runners.map((runner) => (
                <RunnerRow key={runner.id} runner={runner} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <AddRunner />
    </section>
  );
}
