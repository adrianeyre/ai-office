import {
  clearCommand,
  compactCommand,
  goalCommand,
  goalDescription,
  managerCommandExamples,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";

import { floorSkillsQuery } from "../floor-skills-card.tsx";
import { Muted, Problem } from "./parts.tsx";

// **More**, beside the box (Manager Screen PRD, FR-496): every command and
// each of the Floor's Skills, with a line on what it does. Choosing one
// puts it in the box to finish and send; nothing is sent by choosing.

interface Command {
  /** What it puts in the box. */
  readonly text: string;
  readonly line: string;
}

/** Every command AI Office reads itself, as the box is given it. */
export const commands: readonly Command[] = [
  { text: `${goalCommand} `, line: goalDescription },
  {
    text: "complete issues ",
    line: "Has the Agents work on the issues you name: 1 to 5, or 3, 5 and 8.",
  },
  {
    text: "complete issues 1 to 5 in one PR",
    line: "The same, with all of them in one pull request.",
  },
  { text: "skip ", line: "Leaves an issue out of the work under way." },
  {
    text: "move 5 up",
    line: "Has an issue taken sooner (up) or later (down).",
  },
  {
    text: "stop",
    line: "Calls off the newest work you asked for in the chat.",
  },
  {
    text: "pause",
    line: "Starts no more of the work of this Floor until you resume.",
  },
  { text: "resume", line: "Starts the work of this Floor again." },
  { text: "status", line: "Reports what is running, blocked and finished." },
  { text: "release", line: "Proposes a version number and notes to publish." },
  {
    text: clearCommand,
    line: "Clears what the Manager remembers of this conversation. Decisions, Plans and Batches are kept.",
  },
  {
    text: `${compactCommand} `,
    line: "Replaces the conversation with a summary for the Manager to go on from.",
  },
];

/** The first word of each command there is, for its test. */
export const commandWords: readonly string[] = [
  ...new Set(managerCommandExamples.map((each) => each.split(" ")[0] ?? "")),
];

export function MoreMenu({
  floorId,
  onCommand,
  onSkill,
}: {
  floorId: string;
  onCommand: (text: string) => void;
  onSkill: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { data, error } = useQuery({
    ...floorSkillsQuery(floorId),
    enabled: open,
  });
  const row = (key: string, name: string, line: string, choose: () => void) => (
    <li key={key}>
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          choose();
        }}
        className="block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className="block font-mono font-medium break-words">{name}</span>
        <span className="block break-words opacity-80">{line}</span>
      </button>
    </li>
  );
  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Plus aria-hidden />
        More
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Commands and Skills"
        closeLabel="Close the commands and Skills"
      >
        <Muted>
          Choosing one puts it in the box, to finish and send yourself.
        </Muted>
        <h3 id={`${id}-commands`} className="mt-4 font-semibold">
          Commands
        </h3>
        <ul aria-labelledby={`${id}-commands`}>
          {commands.map(({ text, line }) =>
            row(text, text.trim(), line, () => {
              onCommand(text);
            }),
          )}
        </ul>
        <h3 id={`${id}-skills`} className="mt-4 font-semibold">
          Skills of this Floor
        </h3>
        {error !== null && (
          <Problem>The Skills could not be loaded: {error.message}</Problem>
        )}
        {data?.skills.length === 0 && <Muted>It has none.</Muted>}
        <ul aria-labelledby={`${id}-skills`}>
          {data?.skills.map(({ name, description }) =>
            row(`/${name}`, `/${name}`, description, () => {
              onSkill(name);
            }),
          )}
        </ul>
      </Dialog>
    </>
  );
}
