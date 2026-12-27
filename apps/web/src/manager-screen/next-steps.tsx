import {
  nextStepResponseSchema,
  type ManagerScreenState,
  type NextStep,
} from "@ai-office/shared";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Badge } from "@/components/ui/badge.tsx";

import { floorUrl, useScreenSender } from "./api.ts";
import { LinkButton, Problem, useScreenContext } from "./parts.tsx";
import { changeScreen } from "./store.ts";

// The Next Steps on the Manager's messages (Manager Screen PRD, FR-492 to
// FR-497): AI Office's plain code chooses them, so nothing a Model writes
// becomes a button here. The recommended one is first and marked. One that
// cannot be undone asks first, and one that no longer applies does nothing
// and says what is true now.

const SameAs = ({ command }: { command: string }) => (
  <p className="text-xs break-words text-muted-foreground">
    The same as typing <code>{command}</code>
  </p>
);

/** The Next Steps under one message, or what was chosen there. */
export function MessageSteps({
  messageId,
  state,
}: {
  messageId: number;
  state: ManagerScreenState | undefined;
}) {
  const { floorId, phone } = useScreenContext();
  const sender = useScreenSender(floorId);
  const [busy, setBusy] = useState<string>();
  const [asking, setAsking] = useState<NextStep>();
  const [problem, setProblem] = useState<string>();
  const about = state?.nextSteps.find((each) => each.messageId === messageId);
  const start = state?.starts.find((each) => each.messageId === messageId);

  const choose = async (step: NextStep, confirmed: boolean) => {
    setBusy(step.id);
    setProblem(undefined);
    const sent = await sender.post(
      `${floorUrl(floorId)}/manager-screen/messages/${String(messageId)}/next-step`,
      { step: step.id, confirmed },
      nextStepResponseSchema,
    );
    setBusy(undefined);
    setAsking(undefined);
    if (sent.ok) {
      changeScreen(floorId, { said: sent.body.done });
    } else {
      setProblem(sent.message);
    }
  };

  if (about === undefined) {
    return (
      <div className="mt-2 space-y-1 empty:hidden">
        {problem !== undefined && <Problem>{problem}</Problem>}
        {start?.command != null && <SameAs command={start.command} />}
      </div>
    );
  }
  if (about.chosen !== null) {
    return (
      <div className="mt-2 space-y-1">
        <p className="text-sm text-muted-foreground">
          You chose “{about.chosen.label}”.
        </p>
        {about.chosen.command !== null && (
          <SameAs command={about.chosen.command} />
        )}
      </div>
    );
  }
  if (asking !== undefined) {
    return (
      <div
        role="group"
        aria-label={asking.label}
        className="mt-2 space-y-2 rounded-lg border border-l-4 border-l-tone-warning-foreground p-3 text-sm"
      >
        <p className="font-medium">{asking.confirm}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            autoFocus
            pending={busy !== undefined}
            onClick={() => void choose(asking, true)}
          >
            Yes, {asking.label.charAt(0).toLowerCase() + asking.label.slice(1)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy !== undefined}
            onClick={() => {
              setAsking(undefined);
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  // A phone decides a merge on its own page, which says what it changes
  // and when a larger screen is needed (Phone PRD, FR-511).
  const sendBack = about.steps.find(({ id }) => id === "send_back")?.href;
  const hrefOf = (step: NextStep): string | null =>
    phone && step.id === "merge" && sendBack != null ? sendBack : step.href;
  return (
    <div className="mt-2 space-y-2">
      <ul aria-label="Next Steps" className="flex flex-wrap items-center gap-2">
        {about.steps.map((step) => {
          const variant = step.recommended ? "default" : "outline";
          const href = hrefOf(step);
          return (
            <li key={step.id} className="flex items-center gap-1.5">
              {href !== null ? (
                <LinkButton
                  link={{ label: step.label, href }}
                  variant={variant}
                  again={step.id === "try_again"}
                />
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant={variant}
                  pending={busy === step.id}
                  disabled={!sender.ready || busy !== undefined}
                  onClick={() => {
                    if (step.confirm === null) {
                      void choose(step, false);
                    } else {
                      setAsking(step);
                    }
                  }}
                >
                  {step.label}
                </Button>
              )}
              {step.recommended && about.steps.length > 1 && (
                <Badge tone="neutral">Recommended</Badge>
              )}
            </li>
          );
        })}
      </ul>
      {problem !== undefined && <Problem>{problem}</Problem>}
    </div>
  );
}
