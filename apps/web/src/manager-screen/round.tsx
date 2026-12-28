import {
  composeGrillingAnswers,
  resumeGrillingText,
  type GrillingQuestion,
  type GrillingSession,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";

import { Button } from "@/components/ui/button.tsx";

import { useDictation } from "../dictation/dictation.tsx";
import {
  answersOf,
  useRoundDraft,
  type AnswerDraft,
} from "../grilling-drafts.ts";
import {
  GrillingBar,
  grillingSessionQuery,
  grillingSessionsQuery,
  sessionTitle,
  SpecDraft,
} from "../grilling.tsx";
import {
  FocusHeading,
  JobFrame,
  Muted,
  Problem,
  SendProblem,
  textAreaClass,
  useScreenContext,
} from "./parts.tsx";
import { askFocus, openJob, useScreenView } from "./store.ts";

// The questions of a Grilling Session (Manager Screen PRD, FR-498): one at
// a time in Step by step, the whole round in the other layouts. Each has
// its recommended answer, a box of the Owner's own, and **Accept the
// rest**; then every answer is shown, to change before it is sent. The
// answers go to the Manager as if typed, and typing them in the box works
// as ever.

/** The text of an answer as it will be sent. */
const answerText = (
  question: GrillingQuestion,
  draft: AnswerDraft | undefined,
): string | undefined =>
  draft?.accepted === true
    ? question.recommended
    : draft === undefined || draft.text.trim() === ""
      ? undefined
      : draft.text.trim();

/** One question: its recommended answer, and a box of the Owner's own. */
function QuestionFields({
  question,
  draft,
  onAnswer,
  onAccepted,
}: {
  question: GrillingQuestion;
  draft: AnswerDraft | undefined;
  onAnswer: (answer: AnswerDraft) => void;
  /** After the recommended answer was taken. */
  onAccepted?: () => void;
}) {
  const id = useId();
  const { floorId } = useScreenContext();
  const box = useRef<HTMLTextAreaElement>(null);
  const accepted = draft?.accepted === true;
  const dictation = useDictation({
    floorId,
    box,
    what: `your answer to question ${String(question.number)}`,
    onText: (text) => {
      onAnswer({ text, accepted: false });
    },
  });
  return (
    <>
      <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
        <p>
          <span className="text-muted-foreground">Recommended: </span>
          {question.recommended}
        </p>
        <Button
          type="button"
          size="sm"
          variant={accepted ? "secondary" : "default"}
          aria-label={`Use this answer to question ${String(question.number)}`}
          aria-pressed={accepted}
          onClick={() => {
            onAnswer({ text: "", accepted: true });
            onAccepted?.();
          }}
        >
          Use this answer
        </Button>
        {accepted && (
          <p className="text-xs text-muted-foreground">
            This is your answer now.
          </p>
        )}
      </div>
      <div className="space-y-1">
        <label htmlFor={id} className="text-sm font-medium">
          Or write your own
          <span className="sr-only"> answer to question {question.number}</span>
        </label>
        <textarea
          ref={box}
          id={id}
          rows={3}
          value={accepted ? "" : (draft?.text ?? "")}
          onChange={(event) => {
            onAnswer({ text: event.target.value, accepted: false });
          }}
          className={textAreaClass}
        />
        {dictation.button}
        {dictation.status}
      </div>
    </>
  );
}

function OpenRound({
  session,
  whole,
}: {
  session: GrillingSession;
  /** The whole round at once, not a question at a time. */
  whole: boolean;
}) {
  const { floorId, conversation } = useScreenContext();
  const { draft, change, answer, forget } = useRoundDraft(
    floorId,
    session.id,
    session.round,
  );
  const open = session.questions.filter(
    ({ round, status }) => round === session.round && status === "open",
  );
  const { answers } = draft;
  const isAnswered = (question: GrillingQuestion) =>
    answerText(question, answers.get(question.number)) !== undefined;
  const found = open.findIndex(({ number }) => number === draft.question);
  const at = found >= 0 ? found : 0;
  const question = open[at];
  if (question === undefined) {
    return null;
  }

  const show = (number: number | null) => {
    askFocus();
    change({ question: number, reviewing: number === null });
  };
  const goOn = () => {
    show(open[at + 1]?.number ?? null);
  };
  const { sender, held, answering, name, sendFromCards } = conversation;

  if (draft.reviewing) {
    const ready = answersOf(answers, open);
    return (
      <div className="space-y-4">
        <FocusHeading level={3}>Your answers</FocusHeading>
        <ol className="space-y-3">
          {open.map((each) => {
            const text = answerText(each, answers.get(each.number));
            return (
              <li key={each.number} className="space-y-1 rounded-lg border p-3">
                <p className="text-sm text-muted-foreground">{each.text}</p>
                <p className="font-medium break-words whitespace-pre-wrap">
                  {text ?? "No answer yet: it stays open."}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`${text === undefined ? "Answer" : "Change"} question ${String(each.number)}`}
                    onClick={() => {
                      show(each.number);
                    }}
                  >
                    {text === undefined ? "Answer" : "Change"}
                  </Button>
                  {answers.get(each.number)?.accepted === true && (
                    <span className="text-xs text-muted-foreground">
                      The recommended answer
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        {answering && (
          <Muted>{name} is writing: you can send once that ends.</Muted>
        )}
        <Button
          type="button"
          pending={sender.sending}
          disabled={held || ready.length === 0}
          onClick={() => {
            void sendFromCards(composeGrillingAnswers(ready, false)).then(
              (sent) => {
                if (sent) {
                  askFocus();
                  forget();
                }
              },
            );
          }}
        >
          Send answers
        </Button>
        <SendProblem />
      </div>
    );
  }

  const acceptRest = (
    <Button
      type="button"
      variant="ghost"
      onClick={() => {
        for (const each of open) {
          if (!isAnswered(each)) {
            answer(each.number, { text: "", accepted: true });
          }
        }
        show(null);
      }}
    >
      Accept the rest
    </Button>
  );
  const about = (
    <Muted>
      “Accept the rest” takes the recommended answer to every question you have
      not answered. You see them all before anything is sent.
    </Muted>
  );
  if (whole) {
    return (
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          show(null);
        }}
      >
        <ol className="space-y-5">
          {open.map((each, index) => (
            <li key={each.number} className="space-y-3">
              <FocusHeading level={3} take={index === at}>
                {each.text}
              </FocusHeading>
              <QuestionFields
                question={each}
                draft={answers.get(each.number)}
                onAnswer={(next) => {
                  answer(each.number, next);
                }}
              />
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline">
            Review your answers
          </Button>
          {acceptRest}
        </div>
        {about}
      </form>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        goOn();
      }}
    >
      <p className="text-xs font-medium text-muted-foreground">
        Question {at + 1} of {open.length}
      </p>
      <FocusHeading level={3} className="text-base">
        {question.text}
      </FocusHeading>
      <QuestionFields
        key={question.number}
        question={question}
        draft={answers.get(question.number)}
        onAnswer={(next) => {
          answer(question.number, next);
        }}
        onAccepted={goOn}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline">
          {at + 1 === open.length ? "Review your answers" : "Next"}
        </Button>
        {at > 0 && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              show(open[at - 1]?.number ?? null);
            }}
          >
            Back
          </Button>
        )}
        {acceptRest}
      </div>
      {about}
    </form>
  );
}

/** The running Grilling Session, or the one to carry on. */
export function RoundJob({ onClose }: { onClose?: (() => void) | undefined }) {
  const { floorId, conversation } = useScreenContext();
  const view = useScreenView((state) => state.view);
  const { data } = useQuery(grillingSessionsQuery(floorId));
  const running = data?.sessions.find(({ status }) => status === "active");
  const paused = data?.sessions.find(({ status }) => status === "paused");
  const { data: detail, isError } = useQuery({
    ...grillingSessionQuery(floorId, running?.id ?? 0),
    enabled: running !== undefined,
  });
  const { held, answering, name, sendFromCards } = conversation;
  const session = running === undefined ? undefined : detail?.session;
  const close =
    onClose ??
    (() => {
      openJob(floorId, null);
    });

  if (running === undefined) {
    return (
      <JobFrame title="Questions for you" onClose={close}>
        {answering ? (
          <p role="status">{name} is preparing the first questions…</p>
        ) : (
          <Muted>
            No questions are open.{" "}
            {data?.sessions[0]?.status === "ended" &&
              `${sessionTitle(data.sessions[0])} has ended: what to do next is on the start page.`}
          </Muted>
        )}
        {paused !== undefined && !answering && (
          <div className="space-y-2">
            <p>{sessionTitle(paused)} is paused.</p>
            <Button
              type="button"
              disabled={held}
              onClick={() => {
                void sendFromCards(resumeGrillingText(paused.id));
              }}
            >
              Carry on with it
            </Button>
          </div>
        )}
        <SendProblem />
      </JobFrame>
    );
  }
  const open =
    session?.questions.some(
      ({ round, status }) => round === session.round && status === "open",
    ) === true;
  return (
    <JobFrame
      title="Questions for you"
      line={running.topic === "" ? undefined : running.topic}
      takeHeadingFocus={!open}
      onClose={close}
    >
      <GrillingBar floorId={floorId} disabled={held} onSend={sendFromCards} />
      {isError && <Problem>The questions could not be read.</Problem>}
      {session !== undefined &&
        (open ? (
          <OpenRound
            key={`${String(session.id)}:${String(session.round)}`}
            session={session}
            whole={view !== "step"}
          />
        ) : answering ? (
          <p role="status">{name} is thinking about your answers…</p>
        ) : session.awaitingConfirmation ? (
          <div className="space-y-2">
            <p>
              Every question is settled.{" "}
              {session.spec === null
                ? "Confirm to end the questions and have the result written."
                : "Read the draft, then confirm it above."}
            </p>
            <SpecDraft session={session} />
          </div>
        ) : (
          <Muted>
            Nothing is asked just now. Write to {name} to go on, or end the
            session above.
          </Muted>
        ))}
    </JobFrame>
  );
}
