import {
  answerIssueRequestSchema,
  issueMarkHeader,
  type IssueDetail,
  type IssueMoment,
  type IssueRow,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";

import { AppLink } from "../app-link.tsx";
import { timeAgo } from "../branches.ts";
import { useDictation } from "../dictation/dictation.tsx";
import { StartAnyway } from "../held-work.tsx";
import { StageBadge } from "../scene/wall-board-panel.tsx";
import { SendBackToCoder } from "../send-back-to-coder.tsx";
import { startPath } from "./agent-picker.tsx";
import { issueDetailQuery, issueUrl, useIssueSender } from "./api.ts";
import {
  ChooseButtons,
  External,
  IssueAgents,
  IssueLinks,
  requestInboxPath,
  sizeNames,
  touchLink,
  WorkStateBadge,
} from "./issue-parts.tsx";

// One issue's panel, beside the list (Issues page PRD, FR-799, FR-800): its
// description, its links, what the Owner can do about it, and all that
// happened to it. The description is whoever wrote the issue's own: it is
// shown as the text it is, so no HTML of it runs and no image is fetched
// (FR-798).

/** Answers triage's questions, as an Open Decision does (FR-802). */
function Answer({
  row,
  questions,
  onSent,
  onRefused,
}: {
  row: IssueRow;
  questions: readonly string[];
  onSent: (said: string) => void;
  /** The form may be gone by then, so the panel says why. */
  onRefused: (problem: string) => void;
}) {
  const id = useId();
  const sender = useIssueSender();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({
    floorId: row.floorId,
    box,
    what: "your answer",
    onText: setText,
  });
  const send = async () => {
    const body = answerIssueRequestSchema.safeParse({ text });
    if (!body.success) {
      setProblem(body.error.issues[0]?.message ?? "Write an answer.");
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const sent = await sender.send(
      "POST",
      `${issueUrl(row.floorId, row.issue)}/answer`,
      body.data,
      { [issueMarkHeader]: row.mark },
    );
    setBusy(false);
    if (sent.ok) {
      setText("");
      onSent(`Your answer to #${String(row.issue)} is sent.`);
    } else {
      onRefused(sent.message);
    }
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <ol
        aria-label="Its questions"
        className="list-decimal space-y-1 pl-5 text-sm"
      >
        {questions.map((question) => (
          <li key={question} className="break-words">
            {question}
          </li>
        ))}
      </ol>
      <Label htmlFor={id}>Your answer</Label>
      <textarea
        ref={box}
        id={id}
        rows={3}
        maxLength={2000}
        value={text}
        aria-describedby={`${id}-help`}
        onChange={(event) => {
          setText(event.target.value);
        }}
        className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        It is posted on GitHub, and work on the issue goes on.
      </p>
      {dictation.button}
      {dictation.status}
      <Button
        type="submit"
        size="sm"
        pending={busy}
        disabled={!sender.ready || busy || text.trim() === ""}
      >
        Send
      </Button>
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

function Moment({ moment }: { moment: IssueMoment }) {
  const { at, who, text, href } = moment;
  return (
    <li className="space-y-0.5 border-l-2 pb-3 pl-3 last:pb-0">
      <p className="text-xs text-muted-foreground">
        <time dateTime={at}>{new Date(at).toLocaleString()}</time> ·{" "}
        <span className="font-medium text-foreground">{who}</span>
      </p>
      <p className="break-words">
        {href === null ? (
          text
        ) : href.startsWith("/") ? (
          <AppLink href={href} className={touchLink}>
            {text}
          </AppLink>
        ) : (
          <External href={href}>{text}</External>
        )}
      </p>
    </li>
  );
}

const heading = "text-sm font-semibold";

function Detail({
  detail,
  busy,
  now,
  onPick,
  onLetManager,
  onSaid,
  onRefused,
  again,
  open,
}: {
  detail: IssueDetail;
  busy: boolean;
  now: number;
  onPick: () => void;
  onLetManager: () => void;
  onSaid: (said: string) => void;
  onRefused: (problem: string | undefined) => void;
  again: () => void;
  open: (path: string) => void;
}) {
  const { issue: row, body, bodyCut, can, timeline, olderDeleted } = detail;
  const { floorId, issue, mark } = row;
  const answered = (problem?: string) => {
    onRefused(problem);
    again();
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <WorkStateBadge state={row.state} />
        {row.stage !== null && <StageBadge stage={row.stage} />}
        {row.needsYou && row.state !== "needs_you" && (
          <Badge tone="warning">Needs you</Badge>
        )}
        {row.fromSomeoneElse && <Badge tone="violet">From someone else</Badge>}
        {row.size !== null && <Badge>{sizeNames[row.size]}</Badge>}
        {row.labels.map((label) => (
          <Badge
            key={label}
            tone="outline"
            className="max-w-full truncate whitespace-normal break-all"
          >
            {label}
          </Badge>
        ))}
      </div>
      {row.reason !== null && <p>{row.reason}</p>}
      <p className="text-xs text-muted-foreground">
        On {detail.floor.name}, opened by {row.openedBy}, last changed{" "}
        <time dateTime={row.changedAt}>
          {timeAgo(row.changedAt, new Date(now))}
        </time>
        .
      </p>
      <IssueAgents row={row} now={now} />
      <section aria-label="What you can do" className="space-y-3">
        {row.fromSomeoneElse ? (
          <p>
            Someone else opened it, so no Agent is given it.{" "}
            <AppLink href={requestInboxPath(floorId)} className={touchLink}>
              Open the Request Inbox
            </AppLink>
          </p>
        ) : (
          row.cannotStart !== null &&
          row.state !== "closed" && (
            <p className="text-xs text-muted-foreground">
              It cannot be started from here: {row.cannotStart}
            </p>
          )
        )}
        {can.answer.length > 0 && (
          <Answer
            // Other questions are another form.
            key={can.answer.join("\n")}
            row={row}
            questions={can.answer}
            onSent={onSaid}
            onRefused={onRefused}
          />
        )}
        <div className="flex flex-wrap items-start gap-1.5">
          {row.cannotStart === null && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                open(startPath({ floorId, issues: [issue] }));
              }}
            >
              Start
            </Button>
          )}
          {can.sendBack && (
            <SendBackToCoder
              floorId={floorId}
              issue={issue}
              mark={mark}
              onAnswered={answered}
            />
          )}
          {can.startAnyway && (
            <StartAnyway
              floorId={floorId}
              what={{ issue }}
              name={`#${String(issue)}`}
              mark={mark}
              onAnswered={answered}
            />
          )}
          <ChooseButtons
            row={row}
            busy={busy}
            onPick={onPick}
            onLetManager={onLetManager}
          />
        </div>
      </section>
      <IssueLinks row={row} />
      <section className="space-y-2" aria-label="Description">
        <h3 className={heading}>Description</h3>
        {body.trim() === "" ? (
          <p className="text-muted-foreground">It has no description.</p>
        ) : (
          <p
            className="max-h-96 overflow-y-auto break-words whitespace-pre-wrap"
            tabIndex={0}
          >
            {body}
          </p>
        )}
        {bodyCut && (
          <p className="text-xs text-muted-foreground">
            This is the first part of it.{" "}
            <External href={row.url}>Read the rest on GitHub</External>
          </p>
        )}
      </section>
      <section className="space-y-2" aria-label="What happened">
        <h3 className={heading}>What happened</h3>
        {timeline.length === 0 && (
          <p className="text-muted-foreground">
            {olderDeleted
              ? "Nothing is kept of it."
              : "Nothing yet: no Agent has worked on it."}
          </p>
        )}
        {olderDeleted && (
          <p className="text-xs text-muted-foreground">
            Older events have been deleted by Retention.
          </p>
        )}
        {timeline.length > 0 && (
          <ol aria-label={`What happened to #${String(issue)}`}>
            {timeline.map((moment) => (
              <Moment key={moment.key} moment={moment} />
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

export function IssuePanel({
  floorId,
  issue,
  now,
  busy,
  onClose,
  onPick,
  onLetManager,
  again,
  open,
}: {
  floorId: string;
  issue: number;
  now: number;
  /** A choice of it is being undone. */
  busy: boolean;
  onClose: () => void;
  onPick: (row: IssueRow) => void;
  onLetManager: (row: IssueRow) => void;
  /** Reads the page again. */
  again: () => void;
  open: (path: string) => void;
}) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const { data, error } = useQuery(issueDetailQuery(floorId, issue));
  const [said, setSaid] = useState<string>();
  const [refused, setRefused] = useState<string>();
  // What was opened takes the focus, once.
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <aside
      aria-labelledby={id}
      className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm shadow-xs lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          onClose();
        }
      }}
    >
      <div className="flex items-start gap-2">
        <h2
          ref={title}
          id={id}
          tabIndex={-1}
          className="min-w-0 flex-1 text-base font-semibold break-words outline-none"
        >
          {data?.issue.title ?? `Issue #${String(issue)}`}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close the panel"
          className="max-lg:hidden"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="lg:hidden"
        onClick={onClose}
      >
        <ArrowLeft aria-hidden />
        Back to the list
      </Button>
      {data !== undefined && (
        <p>
          <External href={data.issue.url} label={`#${String(issue)} on GitHub`}>
            #{issue}
          </External>
        </p>
      )}
      <p role="status" className="empty:hidden">
        {said}
      </p>
      {refused !== undefined && (
        <p role="alert" className="text-destructive">
          {refused}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="text-destructive">
          {data === undefined
            ? error.message
            : `It could not be read again: ${error.message}`}
        </p>
      )}
      {data === undefined ? (
        error === null && (
          <p className="text-muted-foreground">Reading the issue…</p>
        )
      ) : (
        <Detail
          detail={data}
          busy={busy}
          now={now}
          onPick={() => {
            onPick(data.issue);
          }}
          onLetManager={() => {
            onLetManager(data.issue);
          }}
          onSaid={(what) => {
            setRefused(undefined);
            setSaid(what);
          }}
          onRefused={(problem) => {
            setSaid(undefined);
            setRefused(problem);
          }}
          again={again}
          open={open}
        />
      )}
    </aside>
  );
}
