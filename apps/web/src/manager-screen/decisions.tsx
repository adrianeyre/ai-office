import {
  answerIssueRequestSchema,
  mergeActions,
  type OpenDecision,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import { useDictation } from "../dictation/dictation.tsx";
import { NoticeItem } from "../notice-board.tsx";
import { useAtNeedsHuman } from "../send-back-to-coder.tsx";
import { TextQuestion } from "./guided-form.tsx";
import {
  anyBody,
  floorUrl,
  openDecisionQuery,
  useScreenSender,
} from "./api.ts";
import {
  JobFrame,
  LinkButton,
  Muted,
  Problem,
  useScreenContext,
} from "./parts.tsx";
import { RoundJob } from "./round.tsx";
import { openJob } from "./store.ts";

// What needs the Owner (Manager Screen PRD, FR-481 to FR-483) and one Open
// Decision alone, as a Notice's link opens it (Phone PRD, FR-525 to
// FR-530). Every button does what it does elsewhere: a Notice's calls the
// Notice's own action, a Plan's approves the version shown.

/** How many are listed before **Show all** (FR-482). */
const firstShown = 3;

const planHref = (floorId: string, batchId: number): string =>
  `/floors/${encodeURIComponent(floorId)}/whiteboard?batch=${String(batchId)}`;

/** Approves a Plan as it is read here: an older version is refused. */
function ApprovePlan({
  decision,
  onDone,
}: {
  decision: OpenDecision;
  onDone: (said: string) => void;
}) {
  const sender = useScreenSender(decision.floorId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { plan } = decision;
  if (plan === null) {
    return null;
  }
  return (
    <>
      <Button
        type="button"
        size="sm"
        pending={busy}
        disabled={!sender.ready}
        onClick={() => {
          setBusy(true);
          setProblem(undefined);
          void sender
            .post(
              `${floorUrl(decision.floorId)}/batches/${String(plan.batchId)}/approve`,
              { version: plan.version },
              anyBody,
            )
            .then((sent) => {
              setBusy(false);
              if (sent.ok) {
                onDone("The Plan is approved, and its work starts.");
              } else {
                setProblem(sent.message);
              }
            });
        }}
      >
        Approve and start
      </Button>
      {problem !== undefined && <Problem>{problem}</Problem>}
    </>
  );
}

/** One of a Notice's own actions, in the list. */
function NoticeActions({
  decision,
  onDone,
}: {
  decision: OpenDecision;
  onDone: (said: string) => void;
}) {
  const sender = useScreenSender(decision.floorId);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { notice } = decision;
  return (
    <>
      {notice?.actions
        // One that asks for the Owner's password is taken where it is read.
        .filter(({ needsProof }) => needsProof !== true)
        .map(({ id, label, href }) =>
          href !== undefined ? (
            <LinkButton key={id} link={{ label, href }} variant="default" />
          ) : (
            <Button
              key={id}
              type="button"
              size="sm"
              pending={busy === id}
              disabled={!sender.ready || busy !== undefined}
              onClick={() => {
                setBusy(id);
                setProblem(undefined);
                void sender
                  .post(
                    `/api/notices/${encodeURIComponent(notice.id)}/act`,
                    { action: id },
                    anyBody,
                  )
                  .then((sent) => {
                    setBusy(undefined);
                    if (sent.ok) {
                      onDone(`Done: ${label}.`);
                    } else {
                      setProblem(sent.message);
                    }
                  });
              }}
            >
              {label}
            </Button>
          ),
        )}
      {problem !== undefined && <Problem>{problem}</Problem>}
    </>
  );
}

function DecisionRow({
  decision,
  onDone,
}: {
  decision: OpenDecision;
  onDone: (said: string) => void;
}) {
  const { floorId, phone } = useScreenContext();
  const open = () => {
    openJob(
      floorId,
      decision.round === null
        ? { kind: "decision", id: decision.id }
        : { kind: "round" },
    );
  };
  // A phone has one button on each line, which opens the decision with all
  // of its own: the list stays within a third of its screen (FR-500).
  const label =
    decision.round !== null || decision.issue?.answer != null
      ? "Answer"
      : "Open";
  return (
    <li
      data-decision={decision.id}
      className="item-row-flush flex items-center gap-x-3 gap-y-2 py-0.5 text-sm sm:flex-wrap sm:py-2"
    >
      <p className="min-w-0 flex-1 truncate sm:basis-60" title={decision.line}>
        {decision.blocking && (
          <span className="font-semibold">Work waits: </span>
        )}
        {decision.line}
      </p>
      <div className="flex shrink-0 flex-wrap gap-2">
        {!phone && decision.plan !== null && (
          <>
            <ApprovePlan decision={decision} onDone={onDone} />
            <LinkButton
              link={{
                label: "Read the Plan",
                href: planHref(decision.floorId, decision.plan.batchId),
              }}
            />
          </>
        )}
        {!phone && decision.notice !== null && (
          <NoticeActions decision={decision} onDone={onDone} />
        )}
        {(phone || decision.plan === null) && (
          <Button
            type="button"
            size="sm"
            variant={
              phone || decision.notice === null || decision.round !== null
                ? "default"
                : "outline"
            }
            aria-label={`${label}: ${decision.line}`}
            onClick={open}
          >
            {label}
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * What needs the Owner, over the screen: hidden while nothing does. While
 * a job is open it is a count, which opens the list beside the job.
 */
export function NeedsYou({
  decisions,
  folded,
  onDone,
}: {
  decisions: readonly OpenDecision[];
  /** Whether a job is open, so only the count shows at first. */
  folded: boolean;
  onDone: (said: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  if (decisions.length === 0) {
    return null;
  }
  const count = `${String(decisions.length)} ${decisions.length === 1 ? "needs" : "need"} you`;
  const listed = !folded || unfolded;
  const shown = all ? decisions : decisions.slice(0, firstShown);
  return (
    <section
      aria-label="Needs you"
      data-testid="needs-you"
      className="rounded-xl border border-l-4 border-l-tone-warning-foreground bg-card px-4 py-1 shadow-sm sm:py-2"
    >
      {/* The rest are a click from the count, so a phone's list stays short. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        {folded ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={unfolded}
            className="-ml-2 font-semibold"
            onClick={() => {
              setUnfolded(!unfolded);
            }}
          >
            {count}
            <ChevronDown
              aria-hidden
              className={cn("transition-transform", unfolded && "rotate-180")}
            />
          </Button>
        ) : (
          <h2 className="text-sm font-semibold">{count}</h2>
        )}
        {listed && decisions.length > firstShown && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-mr-2"
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? "Show fewer" : `Show all ${String(decisions.length)}`}
          </Button>
        )}
      </div>
      {listed && (
        <ul className="divide-y">
          {shown.map((decision) => (
            <DecisionRow
              key={decision.id}
              decision={decision}
              onDone={onDone}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Answering a blocked issue, or its questions, where it is read (FR-527). */
function AnswerIssue({
  decision,
  onDone,
}: {
  decision: OpenDecision;
  onDone: (said: string) => void;
}) {
  const sender = useScreenSender(decision.floorId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { issue } = decision;
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({
    floorId: decision.floorId,
    box,
    what: "your answer",
    onText: setText,
  });
  if (issue?.answer == null) {
    return null;
  }
  const id = `answer-${String(issue.number)}`;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const body = answerIssueRequestSchema.safeParse({ text });
        if (!body.success) {
          setProblem(body.error.issues[0]?.message ?? "Write an answer.");
          return;
        }
        setBusy(true);
        setProblem(undefined);
        void sender
          .post(
            `${floorUrl(decision.floorId)}/issues/${String(issue.number)}/answer`,
            body.data,
            anyBody,
          )
          .then((sent) => {
            setBusy(false);
            if (sent.ok) {
              onDone(`Your answer to #${String(issue.number)} is sent.`);
            } else {
              setProblem(sent.message);
            }
          });
      }}
    >
      {issue.questions.length > 0 && (
        <ol
          aria-label="Its questions"
          className="list-decimal space-y-1 pl-5 text-sm"
        >
          {issue.questions.map((question) => (
            <li key={question} className="break-words">
              {question}
            </li>
          ))}
        </ol>
      )}
      <h3 id={id} className="font-medium">
        {issue.answer === "questions"
          ? "Your answer"
          : "What should the coder do?"}
      </h3>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        It is posted on GitHub, and work on the issue goes on.
      </p>
      <TextQuestion
        box={box}
        labelledBy={id}
        describedBy={`${id}-help`}
        maxLength={2000}
        value={text}
        onChange={setText}
      />
      {dictation.button}
      {dictation.status}
      <Button
        type="submit"
        size="sm"
        pending={busy}
        disabled={!sender.ready || text.trim() === ""}
      >
        Send
      </Button>
      {problem !== undefined && <Problem>{problem}</Problem>}
    </form>
  );
}

/** One Open Decision alone, whatever screen it is opened on. */
export function DecisionJob({
  id,
  others,
  onDone,
}: {
  id: string;
  /** What else waits for the Owner, once this one no longer does. */
  others: readonly OpenDecision[];
  onDone: (said: string) => void;
}) {
  const { floorId, phone } = useScreenContext();
  const { data, error, isPending } = useQuery(openDecisionQuery(floorId, id));
  const decision = data?.decision ?? null;
  const atNeedsHuman = useAtNeedsHuman(floorId, decision?.issue?.number);
  const close = () => {
    openJob(floorId, null);
  };
  if (isPending) {
    return (
      <JobFrame title="Needs you" onClose={close}>
        <Muted>Reading it…</Muted>
      </JobFrame>
    );
  }
  if (error !== null) {
    return (
      <JobFrame title="Needs you" onClose={close}>
        <Problem>It could not be read: {error.message}</Problem>
      </JobFrame>
    );
  }
  if (decision === null) {
    const waiting = others.filter((other) => other.id !== id);
    return (
      <JobFrame title="Nothing waits here now" onClose={close}>
        <p>It was decided already, or no longer needs you.</p>
        {waiting.length > 0 && (
          <ul className="divide-y">
            {waiting.map((other) => (
              <DecisionRow key={other.id} decision={other} onDone={onDone} />
            ))}
          </ul>
        )}
      </JobFrame>
    );
  }
  if (decision.round !== null && decision.notice === null) {
    return <RoundJob />;
  }
  const { plan, notice, issue } = decision;
  const changes = data.changes;
  // On a phone, a risky merge waits for a larger screen (FR-530).
  const heldMerge = phone ? (data.largerScreen?.reason ?? null) : null;
  // The Notice has its own box for sending an issue back.
  const boxElsewhere =
    notice?.pullRequest != null &&
    atNeedsHuman &&
    issue?.answer === "send_back";
  return (
    <JobFrame title={decision.line} line={decision.floorName} onClose={close}>
      {changes !== null && (
        <p className="text-sm break-words">
          {changes.title}: {changes.files}{" "}
          {changes.files === 1 ? "file" : "files"}, {changes.additions} lines
          added and {changes.deletions} taken out.
        </p>
      )}
      {plan !== null && (
        <div className="space-y-3 text-sm">
          <p className="break-words whitespace-pre-wrap">{plan.summary}</p>
          <p>
            Issues {plan.issues.map((each) => `#${String(each)}`).join(", ")},{" "}
            {plan.onePullRequest
              ? "in one pull request"
              : "each in its own pull request"}
            .
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ApprovePlan decision={decision} onDone={onDone} />
            <LinkButton
              link={{
                label: "Read or change the Plan",
                href: planHref(decision.floorId, plan.batchId),
              }}
            />
          </div>
        </div>
      )}
      {notice !== null && (
        <ul className="@container">
          <NoticeItem
            notice={notice}
            floorName={decision.floorName}
            highlighted={false}
            withoutAction={
              heldMerge === null
                ? null
                : {
                    id: mergeActions.approveAndMerge,
                    why: heldMerge,
                  }
            }
            onDone={() => {
              onDone("Done.");
            }}
          />
        </ul>
      )}
      {decision.round !== null && (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            openJob(floorId, { kind: "round" });
          }}
        >
          Answer the questions
        </Button>
      )}
      {!boxElsewhere && <AnswerIssue decision={decision} onDone={onDone} />}
      {issue !== null && notice === null && (
        <LinkButton
          link={{
            label: `Read #${String(issue.number)} on GitHub`,
            href: issue.url,
          }}
        />
      )}
    </JobFrame>
  );
}
