import { issueMarkHeader, maxOwnerNote } from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";

import { postJson, readApiError } from "./api.ts";
import { noticesKey } from "./notices.ts";
import { sessionQuery } from "./session.ts";
import { wallBoardQuery } from "./wall-board.ts";

// "Send back to the coder" (Steering work in flight PRD, FR-189): on the
// action Notice for a `needs-human` pull request, and on its issue's card
// on the wall board, the Owner sends the issue back to its coder with a
// note of up to 2,000 characters. It does what an Owner Comment does at
// `needs-human`: the coder's next round takes the note first, and counts
// toward no Round Cap. The App posts the note on the pull request, and the
// issue's Notices leave the board.

/** Whether the Floor's wall board has the issue at `needs-human`. */
export function useAtNeedsHuman(
  floorId: string | null,
  issue: number | undefined,
): boolean {
  const { data: board } = useQuery({
    ...wallBoardQuery(floorId ?? ""),
    enabled: floorId !== null && issue !== undefined,
  });
  return (
    board?.issues.some(
      (entry) => entry.issue === issue && entry.stage === "needs-human",
    ) === true
  );
}

/** The button, then the note box it opens, for one issue at `needs-human`. */
export function SendBackToCoder({
  floorId,
  issue,
  mark,
  onAnswered,
}: {
  floorId: string;
  issue: number;
  /** What the page read of the issue: refused once it no longer holds. */
  mark?: string | undefined;
  /** Called once it is sent, or with why it was refused, to say it there. */
  onAnswered?: ((problem?: string) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const id = useId();
  // The note while the box is open; null while it is closed.
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Sent back to the coder.
      </p>
    );
  }

  if (note === null) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={session === undefined}
        onClick={() => {
          setNote("");
          setProblem(undefined);
        }}
      >
        <Undo2 aria-hidden />
        Send back to the coder
      </Button>
    );
  }

  const send = async () => {
    setSending(true);
    setProblem(undefined);
    const response = await postJson(
      `/api/floors/${encodeURIComponent(floorId)}/issues/${String(issue)}/send-back`,
      { note: note.trim() },
      session?.csrfToken,
      mark === undefined ? {} : { [issueMarkHeader]: mark },
    );
    setSending(false);
    if (!response.ok) {
      const error = await readApiError(response);
      const refused = error.message ?? "That did not work.";
      if (onAnswered === undefined) {
        setProblem(refused);
      } else {
        onAnswered(refused);
      }
      return;
    }
    setSent(true);
    onAnswered?.();
    // The issue's Notices leave the board, and its card moves on.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: noticesKey }),
      queryClient.invalidateQueries(wallBoardQuery(floorId)),
    ]);
  };

  return (
    <form
      aria-label={`Send #${String(issue)} back to the coder`}
      className="w-full space-y-2 rounded-md border p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Label htmlFor={`${id}-note`} className="text-xs">
        What should the coder do?
      </Label>
      <textarea
        id={`${id}-note`}
        value={note}
        maxLength={maxOwnerNote}
        rows={3}
        disabled={sending}
        placeholder="QA is right, the empty-basket case must show the message."
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          setNote(event.target.value);
        }}
        className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs"
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        The coder takes your note first, in a round that counts toward no Round
        Cap. It is posted on the pull request too. {note.length} of{" "}
        {maxOwnerNote.toLocaleString("en-GB")} characters.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={sending || note.trim() === "" || session === undefined}
          pending={sending}
        >
          Send back
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={sending}
          onClick={() => {
            setNote(null);
            setProblem(undefined);
          }}
        >
          Cancel
        </Button>
      </div>
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}
