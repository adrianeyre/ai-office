import {
  flakyTestsSchema,
  quarantineDays,
  quarantineEndTexts,
  type FlakyReadStatus,
  type FlakyTest,
  type FlakyTestState,
  type Floor,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { useSaveFloor } from "./quality-settings.tsx";
import { sessionQuery } from "./session.ts";

// A Floor's flaky tests (Flaky Test Quarantine PRD, FR-558 to FR-568): the
// CI checks that run its tests, whether their reports can be read, the
// tests waiting for the Owner, those in Quarantine and those that were.

const flakyTestsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "flaky-tests"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/flaky-tests`,
        flakyTestsSchema,
      ),
  });

const readTexts: Record<FlakyReadStatus, string> = {
  not_read: "Not read yet. AI Office reads them as each run finishes.",
  working: "The test reports are being read.",
  no_reports:
    "No run of these checks has uploaded a report. Have the workflow upload one as an artifact: JUnit XML, or the JSON of Vitest, Jest or Playwright.",
  not_permitted:
    "Not read: the GitHub App lacks the “Actions” permission. Give it that, to read, on GitHub and accept the change. Everything else works without it.",
  failed: "The reports could not be read. AI Office tries again shortly.",
};

const stateLabels: Record<FlakyTestState, string> = {
  suspected: "Seen once",
  proposed: "Waiting for you",
  quarantined: "In Quarantine",
  ended: "Quarantine ended",
  declined: "Kept blocking",
};

const stateTones: Record<FlakyTestState, BadgeTone> = {
  suspected: "neutral",
  proposed: "warning",
  quarantined: "info",
  ended: "neutral",
  declined: "neutral",
};

const day = (at: string): string =>
  new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

type FlakyAction = "quarantine" | "keep-blocking" | "end";

function Test({
  test,
  busy,
  onAct,
}: {
  test: FlakyTest;
  busy: boolean;
  onAct: (action: FlakyAction) => void;
}) {
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={stateTones[test.state]}>{stateLabels[test.state]}</Badge>
        <span className="min-w-0 font-mono break-words">{test.name}</span>
      </div>
      <p className="text-muted-foreground">
        {test.state === "quarantined" && test.endsAt !== null && (
          <>Its failure alone blocks no merge until {day(test.endsAt)}. </>
        )}
        {test.state === "ended" && test.endReason !== null && (
          <>It blocks again, as {quarantineEndTexts[test.endReason]}. </>
        )}
        {test.issue !== null && (
          <>
            To be fixed in{" "}
            <a
              href={test.issue.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground hover:underline"
            >
              #{test.issue.number}
            </a>
            .
          </>
        )}
      </p>
      <ul aria-label={`Evidence for ${test.name}`} className="space-y-1">
        {test.evidence.map(({ sha, failedUrl, passedUrl, seenAt }) => (
          <li key={sha} className="text-muted-foreground">
            {day(seenAt)}, commit{" "}
            <span className="font-mono">{sha.slice(0, 7)}</span>:{" "}
            <a
              href={failedUrl}
              target="_blank"
              rel="noreferrer"
              className="text-foreground hover:underline"
            >
              failed
            </a>{" "}
            and{" "}
            <a
              href={passedUrl}
              target="_blank"
              rel="noreferrer"
              className="text-foreground hover:underline"
            >
              passed
            </a>
          </li>
        ))}
      </ul>
      {test.state === "proposed" && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              onAct("quarantine");
            }}
          >
            Quarantine it
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              onAct("keep-blocking");
            }}
          >
            Keep it blocking
          </Button>
        </div>
      )}
      {(test.state === "declined" || test.state === "ended") && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            onAct("quarantine");
          }}
        >
          Quarantine it{test.state === "ended" && " again"}
        </Button>
      )}
      {test.state === "quarantined" && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            onAct("end");
          }}
        >
          End the Quarantine
        </Button>
      )}
    </li>
  );
}

export function FlakyTestsCard({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, error } = useQuery(flakyTestsQuery(floor.id));
  const { ready, save } = useSaveFloor(floor);
  const kept = floor.flakyChecks.join("\n");
  const [typed, setTyped] = useState(kept);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEventStream(
    {
      floorId: floor.id,
      types: [
        "flaky_test.proposed",
        "flaky_test.quarantined",
        "flaky_test.declined",
        "flaky_test.quarantine_ended",
      ],
    },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries(flakyTestsQuery(floor.id));
      },
    },
  );

  const saveChecks = async () => {
    setBusy(true);
    setProblem(
      await save({
        flakyChecks: typed
          .split("\n")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      }),
    );
    await queryClient.invalidateQueries(flakyTestsQuery(floor.id));
    setBusy(false);
  };

  const act = async (test: FlakyTest, action: FlakyAction) => {
    setBusy(true);
    setProblem(undefined);
    const response = await postJson(
      `/api/floors/${encodeURIComponent(floor.id)}/flaky-tests/${encodeURIComponent(test.id)}/${action}`,
      {},
      session?.csrfToken,
    );
    if (!response.ok) {
      setProblem(
        (await readApiError(response)).message ?? "That did not work.",
      );
    }
    await queryClient.invalidateQueries(flakyTestsQuery(floor.id));
    setBusy(false);
  };

  // Those that want the Owner first, then those in force, then the rest.
  const order: FlakyTestState[] = [
    "proposed",
    "quarantined",
    "suspected",
    "declined",
    "ended",
  ];
  const tests = (data?.tests ?? []).toSorted(
    (a, b) => order.indexOf(a.state) - order.indexOf(b.state),
  );
  return (
    <Card id="floor-flaky-tests">
      <CardHeader>
        <CardTitle>
          <h2>Flaky tests</h2>
        </CardTitle>
        <CardDescription>
          A test that both fails and passes on the same commit is flaky. Once
          that is seen on 2 commits in 14 days, you are asked whether to
          quarantine it: for {quarantineDays} days, or until its fix is merged,
          its failure alone no longer blocks a merge. Only you can do that.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void saveChecks();
          }}
        >
          <Label htmlFor="floor-flaky-checks">Test checks</Label>
          <textarea
            id="floor-flaky-checks"
            rows={2}
            spellCheck={false}
            disabled={!ready}
            className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm"
            aria-describedby="floor-flaky-checks-hint"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
          <p
            id="floor-flaky-checks-hint"
            className="text-xs text-muted-foreground"
          >
            The GitHub Actions jobs that run the tests, as GitHub names their
            checks, one a line. Empty reads nothing and ignores nothing.
          </p>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !ready || typed === kept}
          >
            Save test checks
          </Button>
        </form>
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s flaky tests could not be loaded.
          </p>
        )}
        {floor.flakyChecks.length > 0 && data !== undefined && (
          <p className="text-sm text-muted-foreground">
            {readTexts[data.read]}
          </p>
        )}
        {tests.length > 0 && (
          <ul aria-label="Flaky tests" className="divide-y">
            {tests.map((test) => (
              <Test
                key={test.id}
                test={test}
                busy={busy || session === undefined}
                onAct={(action) => void act(test, action)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
