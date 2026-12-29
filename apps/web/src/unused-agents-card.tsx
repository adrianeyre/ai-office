import { deletedAgentsSchema, type UnusedAgent } from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";

import { roleLabel } from "./agents-card.tsx";
import { readApiError, sendDelete } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { unusedAgentsQuery } from "./floors.ts";
import { rolesQuery } from "./role-library.tsx";
import { sessionQuery } from "./session.ts";

// Agents nothing uses any more: those left by a Floor that was removed, and
// those removed from a Floor in use. The Owner deletes one, or all of them,
// for good. No API key is deleted: an Agent's own is revoked, and kept.

const counted = (count: number): string =>
  `${String(count)} unused ${count === 1 ? "Agent" : "Agents"}`;

const whyUnused = ({ reason, floorName }: UnusedAgent): string =>
  reason === "floor_removed"
    ? `Its Floor, ${floorName}, was removed`
    : `Removed from ${floorName}`;

/** Lists the unused Agents to delete; nothing while there are none. */
export function UnusedAgentsCard() {
  const queryClient = useQueryClient();
  const { data: agents, isError } = useQuery(unusedAgentsQuery);
  const { data: library } = useQuery(rolesQuery);
  const { data: session } = useQuery(sessionQuery);
  // What the Owner is asked to confirm: one Agent's id, or all of them.
  const [confirming, setConfirming] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [problem, setProblem] = useState<string>();
  // A Floor's Agents are deleted just after it is removed.
  useEventStream(
    { types: ["floor.archived", "agent.removed"] },
    {
      onEvent: (_event, client) => {
        void client.invalidateQueries(unusedAgentsQuery);
      },
    },
  );

  const all = "all";
  const ask = (what: string | undefined) => {
    setConfirming(what);
    setSaid(undefined);
    setProblem(undefined);
  };
  const remove = async (agent?: UnusedAgent) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const response = await sendDelete(
        agent === undefined
          ? "/api/unused-agents"
          : `/api/unused-agents/${encodeURIComponent(agent.id)}`,
        session?.csrfToken,
      );
      if (!response.ok) {
        setProblem(
          (await readApiError(response)).message ??
            "The unused Agents were not deleted.",
        );
        return;
      }
      const { deleted } = deletedAgentsSchema.parse(await response.json());
      setConfirming(undefined);
      setSaid(
        agent === undefined
          ? `${counted(deleted.length)} deleted.`
          : `${agent.name} was deleted.`,
      );
    } catch {
      setProblem("AI Office could not be reached. Try again.");
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries(unusedAgentsQuery);
    }
  };

  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The unused Agents could not be loaded.
      </p>
    );
  }
  const status = said !== undefined && (
    <p role="status" className="text-sm">
      {said}
    </p>
  );
  if (agents === undefined || agents.length === 0) {
    return status;
  }
  const cancel = (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => {
        ask(undefined);
      }}
    >
      Cancel
    </Button>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Unused Agents</h2>
        </CardTitle>
        <CardDescription>
          Agents whose Floor was removed, or that were removed from their Floor.
          Deleting them is for good. Their past work is kept, and no API key is
          deleted: an Agent&apos;s own key only stops working.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {confirming === all ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || session === undefined}
              onClick={() => void remove()}
            >
              Yes, delete {counted(agents.length)}
            </Button>
            {cancel}
          </div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              ask(all);
            }}
          >
            <Trash2 aria-hidden />
            Delete all unused Agents
          </Button>
        )}
        {status}
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <ul
          aria-label="Unused Agents"
          tabIndex={0}
          className="-mx-3 max-h-80 divide-y overflow-y-auto px-3 text-sm"
        >
          {agents.map((agent) => (
            <li
              key={agent.id}
              className="item-row-flush flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <div>
                <p className="font-medium">
                  {agent.name} · {roleLabel(agent.role, library)}
                </p>
                <p className="text-muted-foreground">{whyUnused(agent)}</p>
              </div>
              {confirming === agent.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy || session === undefined}
                    onClick={() => void remove(agent)}
                  >
                    Yes, delete {agent.name}
                  </Button>
                  {cancel}
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`Delete ${agent.name}, ${roleLabel(agent.role, library)} on ${agent.floorName}`}
                  onClick={() => {
                    ask(agent.id);
                  }}
                >
                  <Trash2 aria-hidden />
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
