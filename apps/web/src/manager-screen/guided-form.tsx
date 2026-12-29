import {
  forecastText,
  ideaResultLabels,
  ideaResults,
  managerScreenErrorCodes,
  maxCommandIssues,
  maxStartDocuments,
  maxStartText,
  startAnswersSchema,
  startAnswersProblem,
  startingChoiceLabels,
  startResponseSchema,
  startSummarySchema,
  upkeepTasks,
  upkeepTaskWords,
  type StartAnswers,
  type StartableIssue,
  type StartSummary,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";

import { useAgentName } from "../agent-link.tsx";
import {
  floorUrl,
  planDocumentsQuery,
  startableIssuesQuery,
  useScreenSender,
} from "./api.ts";
import {
  FocusHeading,
  JobFrame,
  LinkButton,
  Muted,
  newId,
  Options,
  Problem,
  textAreaClass,
  useScreenContext,
} from "./parts.tsx";
import {
  askFocus,
  changeAnswers,
  changeScreen,
  clearForm,
  openJob,
  useFloorScreen,
  type FormAnswers,
} from "./store.ts";

// The guided forms (Manager Screen PRD, FR-485 to FR-491): at most three
// questions, with sensible answers already chosen, then what will happen,
// then **Start**. A wide screen shows a form whole; a phone, a question at
// a time. Every layout shows these same forms.

export interface Question {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  /** Why it is not answered yet; undefined once it is. */
  readonly problem?: string | undefined;
  readonly body: (labelId: string, describedBy: string) => ReactNode;
}

/** A form's questions, in order, with its place, **Back** and **Cancel**. */
export function Questions({
  questions,
  at,
  onAt,
  onDone,
  onCancel,
  pending = false,
  doneLabel = "Continue",
}: {
  questions: readonly Question[];
  at: number;
  onAt: (at: number) => void;
  onDone: () => void;
  onCancel: () => void;
  pending?: boolean;
  doneLabel?: string;
}) {
  const { phone } = useScreenContext();
  const base = useId();
  /** The questions the Owner tried to go on from: only they say why not. */
  const [tried, setTried] = useState<readonly string[]>([]);
  const place = Math.min(at, questions.length - 1);
  const shown = phone ? questions.slice(place, place + 1) : questions;
  const last = !phone || place === questions.length - 1;

  const next = () => {
    const unanswered = shown.filter(({ problem }) => problem !== undefined);
    setTried(unanswered.map(({ id }) => id));
    if (unanswered.length > 0) {
      return;
    }
    if (last) {
      onDone();
    } else {
      askFocus();
      onAt(place + 1);
    }
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      {phone && questions.length > 1 && (
        <p className="text-xs font-medium text-muted-foreground">
          Question {place + 1} of {questions.length}
        </p>
      )}
      {shown.map((question) => {
        const labelId = `${base}-${question.id}`;
        const helpId = `${labelId}-help`;
        return (
          <div key={question.id} className="space-y-2">
            <FocusHeading id={labelId} level={3} take={phone}>
              {question.label}
            </FocusHeading>
            <div id={helpId} className="space-y-1 empty:hidden">
              {question.hint !== undefined && <Muted>{question.hint}</Muted>}
              {tried.includes(question.id) &&
                question.problem !== undefined && (
                  <Problem>{question.problem}</Problem>
                )}
            </div>
            {question.body(labelId, helpId)}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending}>
          {last ? doneLabel : "Next"}
        </Button>
        {phone && place > 0 && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setTried([]);
              askFocus();
              onAt(place - 1);
            }}
          >
            Back
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A box for the Owner's own words. */
export function TextQuestion({
  box,
  labelledBy,
  describedBy,
  value,
  onChange,
  rows = 4,
  maxLength = maxStartText,
}: {
  /** The box itself, for what puts words in it. */
  box?: RefObject<HTMLTextAreaElement | null>;
  labelledBy: string;
  describedBy: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  maxLength?: number;
}) {
  return (
    <textarea
      ref={box}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      rows={rows}
      maxLength={maxLength}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      className={textAreaClass}
    />
  );
}

const pullRequestOptions = [
  {
    value: "one",
    title: "All in one pull request",
    line: "One change to read and merge, at the end.",
  },
  {
    value: "each",
    title: "A pull request for each part",
    line: "Smaller changes, each merged as it is ready.",
  },
] as const;

const pullRequestQuestion = (
  one: boolean,
  onChange: (one: boolean) => void,
): Question => ({
  id: "pull-requests",
  label: "How should it come back to you?",
  body: (labelId) => (
    <Options
      labelledBy={labelId}
      options={pullRequestOptions}
      value={one ? "one" : "each"}
      onChange={(value) => {
        onChange(value === "one");
      }}
    />
  ),
});

/** The Floor's open issues, to search and tick; some with why they cannot be. */
function IssuePicker({
  labelledBy,
  describedBy,
  ticked,
  search,
  onTicked,
  onSearch,
}: {
  labelledBy: string;
  describedBy: string;
  ticked: readonly number[];
  search: string;
  onTicked: (issues: number[]) => void;
  onSearch: (search: string) => void;
}) {
  const { floorId } = useScreenContext();
  const id = useId();
  const { data, error, isPending, refetch } = useQuery(
    startableIssuesQuery(floorId),
  );
  if (isPending) {
    return <Muted>Reading the open issues…</Muted>;
  }
  if (error !== null) {
    return (
      <div className="space-y-2">
        <Problem>The open issues could not be read: {error.message}</Problem>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void refetch()}
        >
          Read them again
        </Button>
      </div>
    );
  }
  const issues = data.issues;
  if (issues.length === 0) {
    return <Muted>There are no open issues in this repository.</Muted>;
  }
  const said = search.trim().toLowerCase();
  const found = issues.filter(
    ({ issue, title }) =>
      said === "" ||
      title.toLowerCase().includes(said) ||
      `#${String(issue)}`.includes(said),
  );
  const row = ({ issue, title, url, cannot }: StartableIssue) => (
    <li
      key={issue}
      className="item-row flex min-h-11 items-start gap-3 p-2 text-sm"
    >
      <input
        type="checkbox"
        id={`${id}-${String(issue)}`}
        className="mt-1 size-4 shrink-0"
        checked={cannot === null && ticked.includes(issue)}
        disabled={
          cannot !== null ||
          (ticked.length >= maxCommandIssues && !ticked.includes(issue))
        }
        aria-describedby={
          cannot === null ? undefined : `${id}-${String(issue)}-why`
        }
        onChange={(event) => {
          onTicked(
            event.target.checked
              ? [...ticked, issue]
              : ticked.filter((each) => each !== issue),
          );
        }}
      />
      <div className="min-w-0 flex-1">
        <label htmlFor={`${id}-${String(issue)}`} className="break-words">
          <span className="font-mono text-muted-foreground">#{issue}</span>{" "}
          {title}
        </label>
        {cannot !== null && (
          <p
            id={`${id}-${String(issue)}-why`}
            className="text-xs text-muted-foreground"
          >
            {cannot}
          </p>
        )}
      </div>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-label={`Read #${String(issue)} on GitHub`}
        className="inline-flex shrink-0 items-center text-xs underline underline-offset-4 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
      >
        Read
      </a>
    </li>
  );
  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label="Search the issues"
        placeholder="Search by title or number"
        value={search}
        onChange={(event) => {
          onSearch(event.target.value);
        }}
        // Enter searches; it does not leave the question.
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
          }
        }}
      />
      <p role="status" className="text-xs text-muted-foreground">
        {found.length === issues.length
          ? `${String(issues.length)} open`
          : `${String(found.length)} of ${String(issues.length)} shown`}
        , {ticked.length} ticked
        {ticked.length >= maxCommandIssues && ", the most at once"}.
      </p>
      <ul
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={0}
        className="max-h-80 divide-y overflow-y-auto rounded-lg border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {found.map(row)}
      </ul>
    </div>
  );
}

/** The Agent the Owner chose for the issues, and a way to undo it. */
function ChosenAgent({
  floorId,
  agentId,
}: {
  floorId: string;
  agentId: string;
}) {
  const name = useAgentName(floorId, agentId);
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      {name ?? "The Agent you chose"} works on them, one at a time: your choice.
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          changeAnswers(floorId, "existing", { agentId: null });
        }}
      >
        Let the Manager choose
      </Button>
    </p>
  );
}

/** The PRDs and ADRs written already, to make issues from. */
function DocumentPicker({
  labelledBy,
  chosen,
  onChosen,
}: {
  labelledBy: string;
  chosen: readonly string[];
  onChosen: (documents: string[]) => void;
}) {
  const { floorId } = useScreenContext();
  const { data, error, isPending } = useQuery(planDocumentsQuery(floorId));
  if (isPending) {
    return <Muted>Reading the repository…</Muted>;
  }
  if (error !== null) {
    return <Problem>The documents could not be read: {error.message}</Problem>;
  }
  if (data.length === 0) {
    return (
      <Muted>
        There are none yet. Choose “A PRD” above to write the first.
      </Muted>
    );
  }
  return (
    <ul
      aria-labelledby={labelledBy}
      tabIndex={0}
      className="max-h-64 overflow-y-auto rounded-lg border p-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {data.map((path) => (
        <li key={path}>
          <label
            title={path}
            className="flex min-h-9 min-w-0 items-center gap-3 text-sm pointer-coarse:min-h-11"
          >
            <input
              type="checkbox"
              className="size-4 shrink-0"
              checked={chosen.includes(path)}
              disabled={
                chosen.length >= maxStartDocuments && !chosen.includes(path)
              }
              onChange={(event) => {
                onChosen(
                  event.target.checked
                    ? [...chosen, path]
                    : chosen.filter((each) => each !== path),
                );
              }}
            />
            <span className="min-w-0 font-mono text-xs break-all">
              {path.slice(path.lastIndexOf("/") + 1)}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** The choices that end in **Start**: the others have screens of their own. */
export type FormChoice = StartAnswers["choice"];

/** What the form sends, from what the Owner filled in. */
function toStartAnswers(
  choice: FormChoice,
  answers: FormAnswers,
): StartAnswers {
  const given =
    choice === "existing"
      ? {
          issues: [...answers.existing.issues],
          onePullRequest: answers.existing.onePullRequest,
          ...(answers.existing.agentId === null
            ? {}
            : { agentId: answers.existing.agentId }),
        }
      : choice === "idea"
        ? {
            ...answers.idea,
            large: answers.idea.result === "prd" && answers.idea.large,
            documents:
              answers.idea.result === "issues" ? answers.idea.documents : [],
          }
        : answers[choice];
  return startAnswersSchema.parse({ choice, ...given });
}

/** One form's questions, with its answers so far. */
function questionsOf(
  floorId: string,
  choice: FormChoice,
  answers: FormAnswers,
): Question[] {
  const wordsMissing = (text: string, problem: string) =>
    text.trim() === "" ? problem : undefined;
  switch (choice) {
    case "build": {
      const { what, onePullRequest } = answers.build;
      return [
        {
          id: "what",
          label: "What should they build?",
          hint: "A sentence or two is enough. Say who it is for and what it should do.",
          problem: wordsMissing(what, "Say what to build."),
          body: (labelledBy, describedBy) => (
            <TextQuestion
              {...{ labelledBy, describedBy }}
              value={what}
              onChange={(value) => {
                changeAnswers(floorId, "build", { what: value });
              }}
            />
          ),
        },
        pullRequestQuestion(onePullRequest, (one) => {
          changeAnswers(floorId, "build", { onePullRequest: one });
        }),
      ];
    }
    case "existing": {
      const { issues, search, onePullRequest, agentId } = answers.existing;
      return [
        {
          id: "issues",
          label: "Which issues should they work on?",
          problem: issues.length === 0 ? "Tick at least one issue." : undefined,
          body: (labelledBy, describedBy) => (
            <>
              {agentId !== null && (
                <ChosenAgent floorId={floorId} agentId={agentId} />
              )}
              <IssuePicker
                {...{ labelledBy, describedBy, search }}
                ticked={issues}
                onTicked={(ticked) => {
                  changeAnswers(floorId, "existing", { issues: ticked });
                }}
                onSearch={(value) => {
                  changeAnswers(floorId, "existing", { search: value });
                }}
              />
            </>
          ),
        },
        pullRequestQuestion(onePullRequest, (one) => {
          changeAnswers(floorId, "existing", { onePullRequest: one });
        }),
      ];
    }
    case "idea": {
      const { idea, result, large, documents } = answers.idea;
      return [
        {
          id: "result",
          label: "What do you want at the end?",
          body: (labelledBy) => (
            <Options
              labelledBy={labelledBy}
              options={ideaResults.map((value) => ({
                value,
                title: ideaResultLabels[value],
              }))}
              value={result}
              onChange={(value) => {
                changeAnswers(floorId, "idea", { result: value });
              }}
            />
          ),
        },
        result === "issues"
          ? {
              id: "documents",
              label: "Which documents should the issues come from?",
              problem:
                documents.length === 0
                  ? "Choose at least one document."
                  : undefined,
              body: (labelledBy) => (
                <DocumentPicker
                  labelledBy={labelledBy}
                  chosen={documents}
                  onChosen={(chosen) => {
                    changeAnswers(floorId, "idea", { documents: chosen });
                  }}
                />
              ),
            }
          : {
              id: "idea",
              label: "What is the idea?",
              hint: "Rough is fine: the Manager asks about the rest, with a recommended answer for each question.",
              problem: wordsMissing(idea, "Say what the idea is."),
              body: (labelledBy, describedBy) => (
                <TextQuestion
                  {...{ labelledBy, describedBy }}
                  value={idea}
                  onChange={(value) => {
                    changeAnswers(floorId, "idea", { idea: value });
                  }}
                />
              ),
            },
        ...(result === "prd"
          ? [
              {
                id: "size",
                label: "How big is it?",
                body: (labelledBy: string) => (
                  <Options
                    labelledBy={labelledBy}
                    options={[
                      { value: "feature", title: "One feature" },
                      {
                        value: "effort",
                        title: "A large effort",
                        line: "Mapped out first, then taken a part at a time.",
                      },
                    ]}
                    value={large ? "effort" : "feature"}
                    onChange={(value) => {
                      changeAnswers(floorId, "idea", {
                        large: value === "effort",
                      });
                    }}
                  />
                ),
              },
            ]
          : []),
      ];
    }
    case "bug": {
      const { happens, expected } = answers.bug;
      return [
        {
          id: "happens",
          label: "What goes wrong?",
          hint: "Describe it, or paste the error.",
          problem: wordsMissing(happens, "Say what goes wrong."),
          body: (labelledBy, describedBy) => (
            <TextQuestion
              {...{ labelledBy, describedBy }}
              value={happens}
              onChange={(value) => {
                changeAnswers(floorId, "bug", { happens: value });
              }}
            />
          ),
        },
        {
          id: "expected",
          label: "What should happen instead?",
          hint: "Leave it empty if it is plain.",
          body: (labelledBy, describedBy) => (
            <TextQuestion
              {...{ labelledBy, describedBy }}
              rows={2}
              value={expected}
              onChange={(value) => {
                changeAnswers(floorId, "bug", { expected: value });
              }}
            />
          ),
        },
      ];
    }
    case "upkeep":
      return [
        {
          id: "task",
          label: "What should be done?",
          body: (labelledBy) => (
            <Options
              labelledBy={labelledBy}
              options={upkeepTasks.map((value) => ({
                value,
                ...upkeepTaskWords(value),
              }))}
              value={answers.upkeep.task}
              onChange={(task) => {
                changeAnswers(floorId, "upkeep", { task });
              }}
            />
          ),
        },
      ];
  }
}

/** What will happen, before **Start** (FR-486). */
export function Summary({ summary }: { summary: StartSummary }) {
  const { pullRequests, forecast, merging, leftOut, blocked, issues } = summary;
  return (
    <div className="space-y-3 text-sm">
      <p className="text-base font-medium">{summary.headline}</p>
      {summary.agent !== undefined && (
        <div className="space-y-1">
          <p>
            <strong className="font-medium">{summary.agent.name}</strong> works
            on {issues.length === 1 ? "it" : "them, one at a time"}: your
            choice.
          </p>
          {summary.agent.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5">
              <TriangleAlert
                aria-hidden
                className="mt-0.5 size-4 shrink-0 text-tone-warning-foreground"
              />
              {warning}
            </p>
          ))}
        </div>
      )}
      {issues.length > 0 && (
        <ul aria-label="The issues" className="list-disc space-y-1 pl-5">
          {issues.map(({ issue, title }) => (
            <li key={issue} className="break-words">
              #{issue} {title}
            </li>
          ))}
        </ul>
      )}
      {(pullRequests !== null || forecast !== null) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {pullRequests !== null && (
            <>
              <dt className="text-muted-foreground">Pull requests</dt>
              <dd>
                {pullRequests === 1 ? "One" : `At most ${String(pullRequests)}`}
              </dd>
            </>
          )}
          {forecast !== null && (
            <>
              <dt className="text-muted-foreground">Forecast</dt>
              <dd>{forecastText(forecast, false)}</dd>
            </>
          )}
        </dl>
      )}
      {merging !== null && <p>{merging}</p>}
      {leftOut.length > 0 && (
        <div>
          <p className="font-medium">Left out</p>
          <ul aria-label="Left out" className="list-disc space-y-1 pl-5">
            {leftOut.map(({ issue, reason }) => (
              <li key={issue}>
                #{issue}: {reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {blocked !== null && (
        <div className="space-y-2 rounded-lg border border-l-4 border-l-tone-warning-foreground p-3">
          <p>It cannot start now: {blocked.reason}</p>
          {blocked.fix !== null && <LinkButton link={blocked.fix} />}
        </div>
      )}
    </div>
  );
}

const startedText: Readonly<Record<FormChoice, string>> = {
  build: "Started. The Manager plans it, then the Agents build it.",
  existing: "Started. The Agents take the issues in turn.",
  idea: "Started. The Manager is preparing its first questions.",
  bug: "Started. The Manager hands the bug to an Agent.",
  upkeep: "Started. What it finds shows here.",
};

/** One Starting Choice's form, its summary and its **Start**. */
export function GuidedForm({ choice }: { choice: FormChoice }) {
  const { floorId, phone } = useScreenContext();
  const { answers, at, ready, summarise: asked } = useFloorScreen(floorId);
  const sender = useScreenSender(floorId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [changed, setChanged] = useState(false);
  const shown = ready[choice];
  const { title, line } = startingChoiceLabels[choice];

  const show = (summary: StartSummary, id = newId()) => {
    askFocus();
    changeScreen(floorId, ({ ready: before }) => ({
      ready: { ...before, [choice]: { id, summary } },
    }));
  };
  const summarise = async () => {
    const parsed = toStartAnswers(choice, answers);
    const refused = startAnswersProblem(parsed);
    if (refused !== undefined) {
      setProblem(refused);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    setChanged(false);
    const sent = await sender.post(
      `${floorUrl(floorId)}/starts/summary`,
      { answers: parsed },
      startSummarySchema,
    );
    setBusy(false);
    if (sent.ok) {
      show(sent.body);
    } else {
      setProblem(sent.message);
    }
  };
  // Asked for with everything chosen already: its summary opens at once.
  const askedFor = useEffectEvent(() => {
    changeScreen(floorId, { summarise: null });
    void summarise();
  });
  useEffect(() => {
    if (asked !== choice || !sender.ready) {
      return;
    }
    const soon = setTimeout(askedFor, 0);
    return () => {
      clearTimeout(soon);
    };
  }, [asked, choice, sender.ready]);
  const start = async () => {
    if (shown === undefined) {
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const sent = await sender.post(
      `${floorUrl(floorId)}/starts`,
      {
        id: shown.id,
        digest: shown.summary.digest,
        answers: toStartAnswers(choice, answers),
      },
      startResponseSchema,
    );
    setBusy(false);
    if (sent.ok) {
      clearForm(floorId, choice, { sent: true });
      openJob(
        floorId,
        choice === "idea" ? { kind: "round" } : null,
        sent.body.already ? "It had started already." : startedText[choice],
      );
      return;
    }
    if (
      sent.code === managerScreenErrorCodes.summaryChanged &&
      sent.summary !== undefined
    ) {
      setChanged(true);
      show(sent.summary, shown.id);
      return;
    }
    // The id is kept: should it have started after all, it starts once.
    setProblem(sent.message);
  };
  const cancel = () => {
    clearForm(floorId, choice);
    openJob(floorId, null);
  };

  if (shown !== undefined) {
    return (
      <JobFrame title="What will happen" line={title}>
        {changed && (
          <p role="alert" className="text-sm font-medium">
            Nothing has started: something changed since you read this. Here is
            what would happen now.
          </p>
        )}
        <Summary summary={shown.summary} />
        {problem !== undefined && <Problem>{problem}</Problem>}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            pending={busy}
            disabled={!sender.ready || shown.summary.blocked !== null}
            onClick={() => void start()}
          >
            {busy ? "Starting…" : "Start"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setProblem(undefined);
              setChanged(false);
              askFocus();
              changeScreen(floorId, ({ ready: before }) => ({
                ready: { ...before, [choice]: undefined },
              }));
            }}
          >
            Back
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </Button>
        </div>
      </JobFrame>
    );
  }
  return (
    <JobFrame title={title} line={line} takeHeadingFocus={!phone}>
      <Questions
        questions={questionsOf(floorId, choice, answers)}
        at={at[choice] ?? 0}
        onAt={(next) => {
          changeScreen(floorId, ({ at: before }) => ({
            at: { ...before, [choice]: next },
          }));
        }}
        pending={busy}
        onDone={() => void summarise()}
        onCancel={cancel}
      />
      {problem !== undefined && <Problem>{problem}</Problem>}
    </JobFrame>
  );
}
