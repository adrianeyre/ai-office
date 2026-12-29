import {
  maxCommandIssues,
  managerScreenPath,
  type AgentChoice,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";

import { AvatarBadge } from "../avatar-badge.tsx";
import { agentChoicesQuery, issueErrorCodes, useIssueSender } from "./api.ts";

// The Agent picker (Issues page PRD, FR-803, FR-805, FR-808, FR-810): the
// Agents of the Stage an issue is at, who is free and how many issues wait
// for each. An issue not started opens the Manager Screen's summary with the
// Agent named; one under way is given at once, or, while somebody works on
// it, once the Owner has confirmed.

/** What the picker is open for: one issue, or several not started. */
export interface Picking {
  readonly floorId: string;
  readonly issues: readonly number[];
}

/** The address that starts `issues`, with `agent` when one is chosen. */
export const startPath = (
  { floorId, issues }: Picking,
  agent?: string,
): string =>
  managerScreenPath(floorId, {
    start: "existing",
    issues: issues.slice(0, maxCommandIssues).join(","),
    ...(agent === undefined ? {} : { agent }),
  });

const waitsText = ({ free, waiting }: AgentChoice): string =>
  free
    ? "Free now"
    : waiting === 0
      ? "Working"
      : waiting === 1
        ? "1 issue waits for them"
        : `${String(waiting)} issues wait for them`;

const nameOf = ({ issues }: Picking): string =>
  issues.length > 1
    ? `${String(issues.length)} issues`
    : `#${String(issues[0] ?? 0)}`;

interface PickerProps {
  /** Called once it is given, with what to say. */
  onDone: (said: string) => void;
  /** Opens a page of AI Office's. */
  open: (path: string) => void;
}

/** Always mounted, so that closing it gives the focus back. */
export function AgentPicker({
  picking,
  onClose,
  ...rest
}: PickerProps & {
  picking: Picking | undefined;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={picking !== undefined}
      onClose={onClose}
      title={
        picking === undefined ? "" : `Choose the Agent for ${nameOf(picking)}`
      }
      closeLabel="Close the Agents"
    >
      {picking !== undefined && <Choices picking={picking} {...rest} />}
    </Dialog>
  );
}

function Choices({
  picking,
  onDone,
  open,
}: PickerProps & { picking: Picking }) {
  const { floorId, issues } = picking;
  const [first = 0] = issues;
  const several = issues.length > 1;
  const name = nameOf(picking);
  const { data, error, isPending } = useQuery(
    agentChoicesQuery(floorId, first),
  );
  const sender = useIssueSender();
  // Who to hand it over to, waiting for the Owner to confirm.
  const [handing, setHanding] = useState<AgentChoice>();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const starts = several || data?.startsIt === true;

  const give = async (choice: AgentChoice, handOver: boolean) => {
    if (data === undefined) {
      return;
    }
    setBusy(choice.agent.id);
    setProblem(undefined);
    const answer = await sender.choose(floorId, first, {
      agentId: choice.agent.id,
      mark: data.mark,
      handOver,
    });
    setBusy(undefined);
    if (answer.ok) {
      onDone(`${name} is given to ${choice.agent.name}: your choice.`);
      return;
    }
    if (answer.code === issueErrorCodes.underWay) {
      setHanding(choice);
      return;
    }
    setHanding(undefined);
    setProblem(answer.message);
  };

  const pick = (choice: AgentChoice) => {
    if (starts) {
      open(startPath(picking, choice.agent.id));
    } else if (data?.working != null && data.working.id !== choice.agent.id) {
      setProblem(undefined);
      setHanding(choice);
    } else {
      void give(choice, false);
    }
  };

  const letManager = async () => {
    if (data === undefined) {
      return;
    }
    setBusy("manager");
    setProblem(undefined);
    const answer = await sender.letManagerChoose(floorId, first, data.mark);
    setBusy(undefined);
    if (answer.ok) {
      onDone(`The Manager chooses who works on ${name}.`);
    } else {
      setProblem(answer.message);
    }
  };

  const worker = data?.working?.name ?? "Its Agent";
  return (
    <div className="space-y-4">
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      {isPending && (
        <p role="status" className="text-muted-foreground">
          Reading the Agents…
        </p>
      )}
      {error !== null && data === undefined && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
      {handing !== undefined ? (
        <div
          role="group"
          aria-label="Confirm the hand-over"
          className="space-y-3"
        >
          <p role="status">
            {worker} is working on {name} now. What {worker} has done is saved
            to its branch, {worker} stops, and {handing.agent.name} goes on from
            there. {handing.agent.name} has to read itself in first, which uses
            tokens.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              pending={busy !== undefined}
              disabled={!sender.ready}
              ref={(button) => {
                button?.focus();
              }}
              onClick={() => void give(handing, true)}
            >
              {busy !== undefined
                ? "Saving the work…"
                : `Give it to ${handing.agent.name}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy !== undefined}
              onClick={() => {
                setHanding(undefined);
              }}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        data !== undefined && (
          <>
            <p>
              {several
                ? "Whoever you choose works them one at a time. You see what will happen before anything starts."
                : data.purpose}
              {!several &&
                data.startsIt &&
                " You see what will happen before anything starts."}
            </p>
            {data.agents.length === 0 && (
              <p>This Floor has no Agent for this.</p>
            )}
            <ul aria-label="Agents" className="divide-y rounded-lg border">
              {data.agents.map((choice) => {
                const { agent, roleName, cannot, chosen, warnings } = choice;
                return (
                  <li
                    key={agent.id}
                    className="item-row flex flex-wrap items-center gap-3 p-3"
                  >
                    {agent.avatar !== null && (
                      <AvatarBadge avatar={agent.avatar} />
                    )}
                    <div className="min-w-0 flex-1 basis-40 space-y-0.5">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-medium break-words">
                          {agent.name}
                        </span>
                        <span className="text-muted-foreground">
                          {roleName}
                        </span>
                        {chosen && !several && (
                          <Badge tone="info">Your choice</Badge>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {cannot ?? waitsText(choice)}
                      </p>
                      {/* What is said of one issue's Size is not of all. */}
                      {!several &&
                        cannot === null &&
                        warnings.map((warning) => (
                          <p
                            key={warning}
                            className="flex items-start gap-1.5 text-xs"
                          >
                            <TriangleAlert
                              aria-hidden
                              className="mt-0.5 size-3.5 shrink-0 text-tone-warning-foreground"
                            />
                            {warning}
                          </p>
                        ))}
                    </div>
                    {cannot === null && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        pending={busy === agent.id}
                        disabled={busy !== undefined || !sender.ready}
                        onClick={() => {
                          pick(choice);
                        }}
                      >
                        Choose {agent.name}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {!several && data.agents.some(({ chosen }) => chosen) && (
              <Button
                type="button"
                variant="outline"
                pending={busy === "manager"}
                disabled={busy !== undefined || !sender.ready}
                onClick={() => void letManager()}
              >
                Let the Manager choose
              </Button>
            )}
          </>
        )
      )}
    </div>
  );
}
