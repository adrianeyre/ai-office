import {
  putBackBlock,
  putBackBlockText,
  type ConfigChange,
  type EventOfType,
} from "@ai-office/events/schema";
import {
  putBackConflictSchema,
  putBackErrorCodes,
  putBackPath,
  type ChangedSince,
  type Floor,
  type PutBackRequest,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";

import { postJson, readApiError } from "./api.ts";
import { settingName, settingValue } from "./event-text.ts";
import { agentsQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

// Put back (Undo a settings change PRD, FR-215 to FR-218): beside each
// setting of a change in the Activity Feed, a button that returns it to
// its earlier value, or why it cannot be. A change to several settings has
// one for all of them too. A setting that has changed since asks first.

/** What is being put back: one setting, or all that can be. */
interface Asked {
  /** Undefined for all of them. */
  readonly key: string | undefined;
}

/** Whether the Floor or Agent a change was to has gone since. */
function useGone(
  event: EventOfType<"config.changed">,
  floors: readonly Floor[] | undefined,
): boolean {
  const { floorId, agentId } = event;
  const floorGone =
    floorId !== undefined &&
    floors !== undefined &&
    !floors.some(({ id }) => id === floorId);
  const { data: agents } = useQuery({
    ...agentsQuery(floorId ?? ""),
    enabled:
      agentId !== undefined &&
      floorId !== undefined &&
      floors !== undefined &&
      !floorGone,
  });
  return (
    floorGone ||
    (agentId !== undefined &&
      agents !== undefined &&
      !agents.some(({ id }) => id === agentId))
  );
}

export function PutBack({
  eventId,
  event,
  floors,
}: {
  eventId: number;
  event: EventOfType<"config.changed">;
  floors: readonly Floor[] | undefined;
}) {
  const { data: session } = useQuery(sessionQuery);
  const queryClient = useQueryClient();
  const gone = useGone(event, floors);
  const [pending, setPending] = useState<Asked>();
  const [asking, setAsking] = useState<{
    readonly what: Asked;
    readonly settings: readonly ChangedSince[];
  }>();
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState<string>();
  /** Whether the server said what it was of has gone. */
  const [foundGone, setFoundGone] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  const changes = event.changes ?? [];
  if (changes.length === 0) {
    return null;
  }

  const blockOf = (change: ConfigChange) => {
    const block = putBackBlock(event, change);
    return block === undefined && (gone || foundGone) ? "gone" : block;
  };
  const possible = changes.filter((change) => blockOf(change) === undefined);

  const send = async (
    what: Asked,
    confirmed?: PutBackRequest["confirmed"],
  ): Promise<void> => {
    setPending(what);
    setProblem(undefined);
    setDone(undefined);
    const body: PutBackRequest = {
      ...(what.key === undefined ? {} : { keys: [what.key] }),
      ...(confirmed === undefined ? {} : { confirmed }),
    };
    try {
      const response = await postJson(
        putBackPath(eventId),
        body,
        session?.csrfToken,
      );
      if (response.ok) {
        setAsking(undefined);
        setDone(
          what.key === undefined
            ? "All put back."
            : `${settingName(what.key)} put back.`,
        );
        // Every page's settings may have changed; the feed streams.
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) => queryKey[0] !== "activity",
        });
        return;
      }
      const conflict =
        response.status === 409
          ? putBackConflictSchema.safeParse(
              await response
                .clone()
                .json()
                .catch(() => undefined),
            )
          : undefined;
      if (conflict?.success === true) {
        setAsking({ what, settings: conflict.data.settings });
        return;
      }
      const error = await readApiError(response);
      setAsking(undefined);
      if (error.error === putBackErrorCodes.gone) {
        setFoundGone(true);
      }
      setProblem(
        error.message ??
          error.problems?.join(" ") ??
          "The change could not be put back.",
      );
    } catch {
      setAsking(undefined);
      setProblem("AI Office could not be reached. Try again.");
    } finally {
      setPending(undefined);
    }
  };

  const button = (what: Asked, words: string, label: string) => (
    <Button
      variant="outline"
      size="sm"
      aria-label={label}
      pending={pending !== undefined && pending.key === what.key}
      disabled={pending !== undefined}
      onClick={({ currentTarget }) => {
        opener.current = currentTarget;
        void send(what);
      }}
    >
      <Undo2 aria-hidden />
      {words}
    </Button>
  );

  return (
    <div className="space-y-1 text-xs">
      <ul
        aria-label="Settings in this change"
        className="flex flex-wrap items-center gap-x-4 gap-y-2"
      >
        {changes.map((change) => {
          const name = settingName(change.key);
          const block = blockOf(change);
          return (
            <li
              key={change.key}
              className="flex max-w-full items-center gap-2 break-words"
            >
              {(changes.length > 1 || block !== undefined) && (
                <span className="min-w-0 break-words">{name}</span>
              )}
              {block === undefined && "before" in change ? (
                button(
                  { key: change.key },
                  "Put back",
                  `Put back ${name} to ${settingValue(change.before)}`,
                )
              ) : (
                <span className="text-muted-foreground">
                  {putBackBlockText[block ?? "unsupported"]}
                </span>
              )}
            </li>
          );
        })}
        {possible.length > 1 && (
          <li>
            {button(
              { key: undefined },
              "Put back all",
              `Put back all: ${possible.map(({ key }) => settingName(key)).join(", ")}`,
            )}
          </li>
        )}
      </ul>
      <p role="status" className="text-muted-foreground empty:hidden">
        {done}
      </p>
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      <Dialog
        open={asking !== undefined}
        onClose={() => {
          setAsking(undefined);
          opener.current?.focus();
        }}
        title="Changed since"
        closeLabel="Close, and put nothing back"
        footer={
          <>
            <Button
              pending={pending !== undefined}
              disabled={pending !== undefined}
              onClick={() => {
                if (asking !== undefined) {
                  void send(
                    asking.what,
                    asking.settings.map(({ key, current }) => ({
                      key,
                      current,
                    })),
                  );
                }
              }}
            >
              Put back
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setAsking(undefined);
                opener.current?.focus();
              }}
            >
              Cancel
            </Button>
          </>
        }
      >
        <ul className="space-y-2">
          {asking?.settings.map(({ key, current, earlier }) => (
            <li key={key} className="break-words">
              <strong>{settingName(key)}</strong> is {settingValue(current)}{" "}
              now. Put back to {settingValue(earlier)}?
            </li>
          ))}
        </ul>
        {asking?.what.key === undefined &&
          possible.length > (asking?.settings.length ?? 0) && (
            <p className="mt-3 text-muted-foreground">
              The other settings in this change go back too.
            </p>
          )}
      </Dialog>
    </div>
  );
}
