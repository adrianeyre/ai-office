import {
  heldText,
  issueMarkHeader,
  openingText,
  type FloorWallBoard,
  type HeldWork,
} from "@ai-office/shared";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";

import { useNow } from "./ai-accounts-card.tsx";
import { postJson, readApiError } from "./api.ts";
import { sessionQuery } from "./session.ts";

// Work that waits for its Floor's Work Hours, or for headroom (Capacity and
// forecasts PRD, FR-234, FR-238, FR-239): what it waits for, on the wall
// board and the Overview, and "Start anyway", which lets that one issue, or
// Batch, through and changes no setting.

/** "Start anyway", for an issue or a Batch. */
export function StartAnyway({
  floorId,
  what,
  name,
  mark,
  onAnswered,
}: {
  floorId: string;
  what: { readonly issue: number } | { readonly batchId: number };
  /** What it starts, for its accessible name: "#7", "Batch 3". */
  name: string;
  /** What the page read of the issue: refused once it no longer holds. */
  mark?: string | undefined;
  /** Called once it is started, or with why it was refused, to say it there. */
  onAnswered?: ((problem?: string) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <span role="status" className="text-xs text-muted-foreground">
        Starting {name}.
      </span>
    );
  }
  const start = async () => {
    setPending(true);
    setProblem(undefined);
    const response = await postJson(
      `/api/floors/${encodeURIComponent(floorId)}/${
        "issue" in what
          ? `issues/${String(what.issue)}`
          : `batches/${String(what.batchId)}`
      }/start-anyway`,
      {},
      session?.csrfToken,
      mark === undefined ? {} : { [issueMarkHeader]: mark },
    );
    setPending(false);
    if (!response.ok) {
      const refused =
        (await readApiError(response)).message ?? "That did not work.";
      if (onAnswered === undefined) {
        setProblem(refused);
      } else {
        onAnswered(refused);
      }
      return;
    }
    setDone(true);
    onAnswered?.();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["floors", floorId] }),
      queryClient.invalidateQueries({ queryKey: ["working-now"] }),
    ]);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        pending={pending}
        disabled={pending || session === undefined}
        aria-label={`Start ${name} anyway`}
        onClick={() => void start()}
      >
        Start anyway
      </Button>
      {problem !== undefined && (
        <span role="alert" className="text-xs text-destructive">
          {problem}
        </span>
      )}
    </>
  );
}

/** What holds an issue's work, with "Start anyway". */
export function HeldNote({
  floorId,
  issue,
  held,
}: {
  floorId: string;
  issue: number;
  held: HeldWork;
}) {
  const now = useNow();
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span>{heldText(held, now)}</span>
      <StartAnyway
        floorId={floorId}
        what={{ issue }}
        name={`#${String(issue)}`}
      />
    </span>
  );
}

/** "Off shift until 19:00", while a Floor's Work Hours are closed. */
export function OffShiftNote({
  opens,
}: {
  opens: NonNullable<FloorWallBoard["opens"]>;
}) {
  const now = useNow();
  return (
    <p role="note" className="rounded-md border bg-muted/50 p-2 text-xs">
      Off shift until {openingText(new Date(opens.at), now, opens.timeZone)}:
      this Floor&apos;s Work Hours are closed. What is running finishes, and
      nothing else starts until then.
    </p>
  );
}
