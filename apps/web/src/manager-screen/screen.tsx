import {
  clearCommand,
  compactCommand,
  startingChoiceLabels,
  startingChoices,
  type ManagerChatMessage,
  type ManagerScreenState,
  type OpenDecision,
  type StartingChoice,
  issuesPath,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { cn } from "@/lib/utils.ts";

import { AvailableSkillList } from "../available-skills.tsx";
import { useChatAttachments } from "../chat-attachments.tsx";
import { PendingReply } from "../chat-pending-reply.tsx";
import { ChatTaskList } from "../chat-task-list.tsx";
import { ToolUses } from "../chat-tool-use.tsx";
import { useContextUsage } from "../context-usage.tsx";
import { StopEverything } from "../floor-stop.tsx";
import {
  GrillingBar,
  GrillingSessionDialog,
  GrillingSessionList,
  grillingSessionsQuery,
  sessionTitle,
} from "../grilling.tsx";
import { HourlyStatusUpdatesSwitch } from "../hourly-status-setting.tsx";
import {
  ManagerComposer,
  ManagerLog,
  Message,
  managerChatQuery,
  useManagerConversation,
  type ComposerInsert,
  type ManagerConversation,
} from "../manager-chat.tsx";
import { ManagerModelPicker } from "../manager-model-picker.tsx";
import { ManagerStatusLine } from "../manager-status-line.tsx";
import { usePhoneView } from "../phone-view.ts";
import { ReleaseCard } from "../release-card.tsx";
import { StatusUpdateButton, StatusUpdatePanel } from "../status-update.tsx";
import { managerScreenQuery, useLiveScreen } from "./api.ts";
import { DecisionJob, NeedsYou } from "./decisions.tsx";
import { GuidedForm } from "./guided-form.tsx";
import { MoreMenu } from "./more-menu.tsx";
import { ProductJob } from "./new-product.tsx";
import { MessageSteps } from "./next-steps.tsx";
import {
  FocusHeading,
  JobFrame,
  LinkButton,
  Muted,
  Problem,
  SendProblem,
  ScreenContext,
  useOpenPath,
  useScreenContext,
} from "./parts.tsx";
import { ProgressJob } from "./progress.tsx";
import { RoundJob } from "./round.tsx";
import {
  changeScreen,
  openJob,
  screenViewLabels,
  screenViews,
  sideTabs,
  useFloorScreen,
  useScreenView,
  type ScreenJob,
  type SideTab,
} from "./store.ts";

// The Manager Screen (its PRD, FR-477 to FR-505): what needs the Owner, the
// Manager's latest message with its Next Steps, the Starting Choices, the
// work under way and the box, with the whole conversation one click away.
// Its three layouts arrange the same parts: **Step by step** (one thing at
// a time), **Chat** (everything in the conversation) and **Side by side**
// (choices, the open job and the conversation, as tabs where it is
// narrow). What is open and what was written is kept outside them
// (`store.ts`), so changing the view keeps it. The 3D Office shows this
// same screen over the scene (`embedded`).

/** Under this width, in pixels, three columns do not fit. */
const narrowPx = 900;

/** Whether `element` is too narrow for three columns, as it changes. */
function useNarrow(element: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const measured = element.current;
    if (measured === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const measure = () => {
      setNarrow(measured.clientWidth > 0 && measured.clientWidth < narrowPx);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(measured);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  return narrow;
}

/** **View**: the three layouts, changed at once (FR-504). */
function ViewSwitch() {
  const { view, setView } = useScreenView();
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-labelledby={id}
      className="flex items-center gap-2"
    >
      <span id={id} className="text-sm font-medium max-sm:sr-only">
        View
      </span>
      <div className="flex rounded-lg border bg-card p-0.5 shadow-xs">
        {screenViews.map((each) => (
          <label
            key={each}
            className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2.5 text-sm whitespace-nowrap has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          >
            <input
              type="radio"
              name={id}
              className="sr-only"
              checked={view === each}
              onChange={() => {
                setView(each);
              }}
            />
            {screenViewLabels[each]}
          </label>
        ))}
      </div>
    </div>
  );
}

function ChoiceList({
  state,
  error,
  compact = false,
}: {
  state: ManagerScreenState | undefined;
  /** Why what may be started could not be read, if it could not. */
  error: Error | null;
  compact?: boolean;
}) {
  const { floorId } = useScreenContext();
  const id = useId();
  const blockedOf = (choice: StartingChoice) =>
    state?.choices.find((each) => each.id === choice)?.blocked ?? null;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-lg font-semibold">
        What would you like to do?
      </h2>
      {error !== null && <Problem>{error.message}</Problem>}
      <ul
        className={cn(
          "grid gap-2",
          !compact && "sm:grid-cols-2",
          compact && "@md:grid-cols-2",
        )}
      >
        {startingChoices.map((choice) => {
          const { title, line } = startingChoiceLabels[choice];
          const blocked = blockedOf(choice);
          const words = (
            <>
              <span className="block font-medium">{title}</span>
              <span className="block text-sm opacity-80">{line}</span>
            </>
          );
          return (
            <li key={choice} data-choice={choice}>
              {blocked === null ? (
                <button
                  type="button"
                  disabled={state === undefined}
                  onClick={() => {
                    openJob(floorId, { kind: "choice", choice });
                  }}
                  className="h-full min-h-11 w-full rounded-lg border bg-card p-3 text-left shadow-xs outline-none hover:border-input hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:text-muted-foreground"
                >
                  {words}
                </button>
              ) : (
                <div className="h-full space-y-2 rounded-lg border border-dashed p-3">
                  <div>{words}</div>
                  <p className="text-sm">Not possible now: {blocked.reason}</p>
                  {blocked.fix !== null && <LinkButton link={blocked.fix} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The latest the Manager said or is saying, with what to do about it. */
function Latest({ state }: { state: ManagerScreenState | undefined }) {
  const { floorId, conversation } = useScreenContext();
  const { chat, liveTools, name } = conversation;
  const { data: sessions } = useQuery(grillingSessionsQuery(floorId));
  const messages = chat.data?.messages ?? [];
  const latest = messages.findLast(
    ({ kind }) => kind !== "owner" && kind !== "clear" && kind !== "summary",
  );
  const writing = chat.data?.pending.at(-1);
  const active = sessions?.sessions.find(({ status }) => status === "active");
  const asks =
    latest?.grilling?.round != null &&
    active?.id === latest.grilling.sessionId &&
    active.round === latest.grilling.round &&
    active.openQuestions > 0;
  return (
    <section aria-label={`From ${name}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FocusHeading>Latest from {name}</FocusHeading>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            openJob(floorId, { kind: "conversation" });
          }}
        >
          Whole conversation
        </Button>
      </div>
      {chat.isError && <Problem>The conversation could not be loaded.</Problem>}
      <div aria-live="polite" className="[&_div]:max-w-full">
        {writing !== undefined ? (
          <PendingReply name={name} text={writing.text}>
            <ToolUses tools={liveTools[writing.replyTo] ?? []} live />
          </PendingReply>
        ) : latest === undefined ? (
          chat.isSuccess && (
            <Muted>
              Nothing yet. Choose something below, or write to {name}.
            </Muted>
          )
        ) : (
          <Message
            floorId={floorId}
            message={latest}
            managerName={name}
            round={
              latest.grilling?.round == null ? undefined : asks ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    openJob(floorId, { kind: "round" });
                  }}
                >
                  Answer {active.openQuestions}{" "}
                  {active.openQuestions === 1 ? "question" : "questions"}
                </Button>
              ) : (
                <Muted>These questions are answered.</Muted>
              )
            }
          />
        )}
      </div>
      {latest !== undefined && writing === undefined && (
        <MessageSteps key={latest.id} messageId={latest.id} state={state} />
      )}
      <ReleaseCard floorId={floorId} />
    </section>
  );
}

const stateWords = {
  queued: "Queued",
  running: "Running",
  in_review: "In review",
  blocked: "Blocked",
  done: "Done",
} as const;

const stateTones = {
  queued: "neutral",
  running: "info",
  in_review: "violet",
  blocked: "danger",
  done: "success",
} as const satisfies Record<keyof typeof stateWords, BadgeTone>;

/** What is going on: Batches, a Grilling Session, New Products. */
function UnderWay({ state }: { state: ManagerScreenState | undefined }) {
  const { floorId, conversation } = useScreenContext();
  const id = useId();
  const { data } = useQuery(grillingSessionsQuery(floorId));
  const session =
    data?.sessions.find(({ status }) => status === "active") ??
    data?.sessions.find(({ status }) => status === "paused");
  const batches = state?.underWay ?? [];
  const products = state?.products ?? [];
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-lg font-semibold">
        Under way
      </h2>
      {batches.length === 0 &&
        session === undefined &&
        products.length === 0 && <Muted>Nothing is under way.</Muted>}
      {session !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
          <p className="min-w-0 flex-1 basis-60 break-words">
            {sessionTitle(session)}
            {session.status === "paused" && ", paused"}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              openJob(floorId, { kind: "round" });
            }}
          >
            {session.status === "paused" ? "Carry on" : "Open the questions"}
          </Button>
        </div>
      )}
      {products.map((product) => (
        <div
          key={product.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
        >
          <p className="min-w-0 flex-1 basis-60 break-words">
            New product {product.name}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Carry on with ${product.name}`}
            onClick={() => {
              changeScreen(floorId, { product: product.id });
              openJob(floorId, { kind: "choice", choice: "product" });
            }}
          >
            Carry on
          </Button>
        </div>
      ))}
      {batches.map((batch) => (
        <div
          key={batch.batchId}
          className="item-row rounded-lg border p-3 text-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">
              Batch {batch.batchId}
              {batch.onePullRequest && ", in one pull request"}
            </h3>
            <LinkButton
              link={{
                label: "Open",
                href: `/floors/${encodeURIComponent(floorId)}/whiteboard?batch=${String(batch.batchId)}`,
              }}
            />
          </div>
          <ul className="mt-1 space-y-1">
            {batch.issues.map((issue) => (
              <li key={issue.issue} className="flex items-start gap-2">
                <Badge tone={stateTones[issue.state]} className="shrink-0">
                  {stateWords[issue.state]}
                </Badge>
                <span className="min-w-0 break-words">
                  #{issue.issue} {issue.title}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {/* Contractors, research and who works each issue. */}
      {conversation.chat.isSuccess && (
        <ChatTaskList floorId={floorId} defaultOpen={false} />
      )}
    </section>
  );
}

/** The Manager's usage, with choosing its Model and effort first in it. */
export function ManagerUsage({
  floorId,
  manager,
}: {
  floorId: string;
  manager: { readonly id: string; readonly aiProvider: string };
}) {
  const { usageOf } = useContextUsage(floorId);
  return (
    <ManagerStatusLine
      floorId={floorId}
      manager={manager}
      contextUsage={usageOf(manager.id)}
    >
      <ManagerModelPicker
        floorId={floorId}
        managerId={manager.id}
        chatQueryKey={managerChatQuery(floorId).queryKey}
      />
    </ManagerStatusLine>
  );
}

/** The Model, the Status update, Stop everything and past sessions. */
function ToolsJob({ embedded }: { embedded: boolean }) {
  const { floorId, phone, conversation } = useScreenContext();
  const { chat, held, sendFromCards } = conversation;
  const [clearing, setClearing] = useState(false);
  const manager = chat.data?.manager;
  const sendAndShow = (text: string) => {
    void sendFromCards(text).then((sent) => {
      if (sent) {
        setClearing(false);
        openJob(floorId, { kind: "conversation" });
      }
    });
  };
  return (
    <JobFrame
      title="Tools"
      line="The Manager's Model, the Status update, stopping everything, and past questions."
      onClose={() => {
        openJob(floorId, null);
      }}
    >
      {/* A wide page has it in its header (page.tsx). */}
      {manager !== undefined && (embedded || phone) && (
        <section className="space-y-2">
          <h3 className="font-medium">The Manager</h3>
          <ManagerUsage floorId={floorId} manager={manager} />
        </section>
      )}
      <section className="space-y-2">
        <h3 className="font-medium">The conversation</h3>
        {clearing ? (
          <div role="group" aria-label="Clear the conversation">
            <p className="mb-2 text-sm">
              Clear it? The Manager no longer remembers what was said.
              Decisions, Plans and Batches are kept.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                autoFocus
                disabled={held}
                onClick={() => {
                  sendAndShow(clearCommand);
                }}
              >
                Yes, clear it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setClearing(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={held}
              onClick={() => {
                sendAndShow(compactCommand);
              }}
            >
              Shorten it to a summary
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={held}
              onClick={() => {
                setClearing(true);
              }}
            >
              Clear it
            </Button>
          </div>
        )}
        <SendProblem />
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Status update</h3>
        <Muted>What each Agent did and does next.</Muted>
        <div className="flex flex-wrap items-center gap-3">
          <StatusUpdateButton floorId={floorId} />
          <HourlyStatusUpdatesSwitch floorId={floorId} />
        </div>
        {/* The Office shows it itself, with everyone at the table. */}
        {!embedded && (
          <StatusUpdatePanel floorId={floorId} className="w-full max-w-none" />
        )}
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Stop everything</h3>
        <Muted>
          Every Agent on the Floor stops at once. Their work waits in the queue
          until you let them continue where they were.
        </Muted>
        <StopEverything floorId={floorId} />
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Grilling Sessions</h3>
        <GrillingSessionList
          floorId={floorId}
          disabled={held}
          onSend={sendFromCards}
        />
      </section>
    </JobFrame>
  );
}

function Job({
  job,
  state,
  embedded,
  onDone,
}: {
  job: Exclude<ScreenJob, { kind: "conversation" }>;
  state: ManagerScreenState | undefined;
  embedded: boolean;
  onDone: (said: string) => void;
}) {
  switch (job.kind) {
    case "round":
      return <RoundJob />;
    case "tools":
      return <ToolsJob embedded={embedded} />;
    case "decision":
      return (
        <DecisionJob
          key={job.id}
          id={job.id}
          others={state?.decisions ?? []}
          onDone={onDone}
        />
      );
    case "choice":
      return job.choice === "progress" ? (
        <ProgressJob />
      ) : job.choice === "product" ? (
        <ProductJob products={state?.products ?? []} />
      ) : (
        <GuidedForm key={job.choice} choice={job.choice} />
      );
  }
}

/** The conversation whole, with its Skills and past sessions beside it. */
function Conversation({
  after,
  withAside,
  onSkill,
}: {
  after: (message: ManagerChatMessage) => ReactNode;
  withAside: boolean;
  onSkill: (name: string) => void;
}) {
  const { floorId, conversation } = useScreenContext();
  const skillsId = useId();
  const sessionsId = useId();
  const { held, sendFromCards } = conversation;
  const log = (
    <div className="flex min-w-0 flex-col gap-3">
      <GrillingBar floorId={floorId} disabled={held} onSend={sendFromCards} />
      <ChatTaskList floorId={floorId} defaultOpen={withAside} />
      <ManagerLog
        conversation={conversation}
        after={after}
        className="h-[60vh] flex-none"
      />
    </div>
  );
  return withAside ? (
    <div className="grid min-h-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {log}
      <aside
        aria-labelledby={skillsId}
        className="space-y-2 lg:max-h-[70vh] lg:overflow-y-auto"
      >
        <h2 id={skillsId} className="font-semibold">
          Available Skills
        </h2>
        <p className="text-xs text-muted-foreground">
          Open one to read it; run it to put its command in the box.
        </p>
        <AvailableSkillList floorId={floorId} onRun={onSkill} />
        <h2 id={sessionsId} className="pt-4 font-semibold">
          Grilling Sessions
        </h2>
        <GrillingSessionList
          floorId={floorId}
          disabled={held}
          onSend={sendFromCards}
        />
      </aside>
    </div>
  ) : (
    log
  );
}

export interface ManagerScreenProps {
  readonly floorId: string;
  /** Over the 3D Office, which has its own Status update and header. */
  readonly embedded?: boolean;
  /** Told when a path leaves the screen, such as to close its panel. */
  readonly conversation: ManagerConversation;
  /** A Skill the address names, to put in the box. */
  readonly skill?: { readonly name: string; readonly seq: number } | undefined;
}

export function ManagerScreen({
  floorId,
  embedded = false,
  conversation,
  skill,
}: ManagerScreenProps) {
  const phone = usePhoneView();
  const frame = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(frame);
  const view = useScreenView((state) => state.view);
  const screen = useFloorScreen(floorId);
  const { job, said, text, session, tab } = screen;
  const open = useOpenPath(floorId);
  const { data: state, error } = useQuery(managerScreenQuery(floorId));
  const refresh = useLiveScreen(floorId);
  const { data: sessions } = useQuery(grillingSessionsQuery(floorId));

  // The Next Steps come with the message they are about.
  const newest = conversation.chat.data?.messages.at(-1)?.id;
  useEffect(() => {
    if (newest !== undefined) {
      refresh();
    }
  }, [newest, refresh]);

  // The box: one for every layout, with what is written kept outside them.
  const attached = useChatAttachments(floorId);
  const setText = useCallback(
    (next: string) => {
      changeScreen(floorId, { text: next });
    },
    [floorId],
  );
  const [insert, setInsert] = useState<ComposerInsert>();
  const put = (
    what: { readonly skill: string } | { readonly text: string },
  ) => {
    setInsert((before) => ({ ...what, seq: (before?.seq ?? 0) + 1 }));
  };
  const [taken, setTaken] = useState<number>();
  if (skill !== undefined && skill.seq !== taken) {
    setTaken(skill.seq);
    put({ skill: skill.name });
  }
  const onSkill = (name: string) => {
    put({ skill: name });
  };
  const composer = (
    <ManagerComposer
      conversation={conversation}
      draft={{ text, setText, attached }}
      insert={insert}
      more={
        <MoreMenu
          floorId={floorId}
          onSkill={onSkill}
          onCommand={(command) => {
            put({ text: command });
          }}
        />
      }
    />
  );

  const decisions: readonly OpenDecision[] = state?.decisions ?? [];
  const onDone = (done: string) => {
    if (job?.kind === "decision") {
      openJob(floorId, null, done);
    } else {
      changeScreen(floorId, { said: done });
    }
    refresh();
  };
  const active = sessions?.sessions.find(({ status }) => status === "active");
  const after = (message: ManagerChatMessage) => (
    <MessageSteps messageId={message.id} state={state} />
  );
  const choices = (compact = false) => (
    <ChoiceList state={state} error={error} compact={compact} />
  );
  const shownJob = (current: Exclude<ScreenJob, { kind: "conversation" }>) => (
    <Job job={current} state={state} embedded={embedded} onDone={onDone} />
  );
  const inConversation = job?.kind === "conversation";
  const openedJob = job === null || inConversation ? undefined : job;

  // Side by side, as tabs: which hold something the Owner has not seen.
  const lastSeen = useRef<number | undefined>(undefined);
  const [seen, setSeen] = useState<number>();
  useEffect(() => {
    if (newest !== undefined && lastSeen.current === undefined) {
      lastSeen.current = newest;
      setSeen(newest);
    }
  }, [newest]);
  const spokenSince =
    seen !== undefined &&
    (conversation.chat.data?.messages.some(
      ({ id, kind }) => id > seen && kind !== "owner",
    ) ??
      false);
  if (tab === "conversation" && view === "side" && newest !== seen) {
    setSeen(newest);
  }
  const waiting: Readonly<Record<SideTab, string | undefined>> = {
    start:
      decisions.length === 0
        ? undefined
        : `${String(decisions.length)} waiting`,
    now:
      active !== undefined && active.openQuestions > 0
        ? `${String(active.openQuestions)} to answer`
        : openedJob !== undefined
          ? "open"
          : undefined,
    conversation: spokenSince ? "new" : undefined,
  };

  const layouts = {
    step: () => (
      <div className={cn("space-y-6", !inConversation && "mx-auto max-w-3xl")}>
        {inConversation ? (
          <section aria-label="The whole conversation" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FocusHeading>The whole conversation</FocusHeading>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  openJob(floorId, null);
                }}
              >
                Back to the start
              </Button>
            </div>
            <Conversation
              after={after}
              withAside={!embedded}
              onSkill={onSkill}
            />
          </section>
        ) : openedJob !== undefined ? (
          shownJob(openedJob)
        ) : (
          <>
            <Latest state={state} />
            {choices()}
            <UnderWay state={state} />
          </>
        )}
        {composer}
      </div>
    ),
    chat: () => (
      <div className="mx-auto max-w-4xl space-y-4">
        <ManagerLog
          conversation={conversation}
          after={after}
          roundCards={false}
          className="h-[65vh] flex-none"
        >
          <div className="@container mt-6 space-y-6">
            {openedJob !== undefined ? (
              shownJob(openedJob)
            ) : active !== undefined && active.openQuestions > 0 ? (
              shownJob({ kind: "round" })
            ) : (
              <>
                {choices(true)}
                <UnderWay state={state} />
              </>
            )}
          </div>
        </ManagerLog>
        {composer}
      </div>
    ),
    side: () => {
      const now =
        openedJob !== undefined ? (
          shownJob(openedJob)
        ) : active !== undefined ? (
          shownJob({ kind: "round" })
        ) : (
          <div className="space-y-4">
            <FocusHeading>Now</FocusHeading>
            <UnderWay state={state} />
          </div>
        );
      const talk = (
        <div className="space-y-3">
          <ManagerLog
            conversation={conversation}
            after={after}
            roundCards={false}
            compact
            className="h-[60vh] flex-none"
          />
          {composer}
        </div>
      );
      const parts: Readonly<Record<SideTab, ReactNode>> = {
        start: <div className="@container">{choices(true)}</div>,
        now,
        conversation: talk,
      };
      if (phone || narrow) {
        const labels: Readonly<Record<SideTab, string>> = {
          start: "Start",
          now: "Now",
          conversation: "Conversation",
        };
        return (
          <Tabs
            label="Parts of the screen"
            selected={tab}
            onSelect={(id) => {
              const chosen = sideTabs.find((each) => each === id);
              if (chosen !== undefined) {
                changeScreen(floorId, { tab: chosen });
              }
            }}
            tabs={sideTabs.map((id) => ({
              id,
              label: (
                <>
                  {labels[id]}
                  {waiting[id] !== undefined && id !== tab && (
                    <Badge tone="warning">{waiting[id]}</Badge>
                  )}
                </>
              ),
              content: parts[id],
            }))}
          />
        );
      }
      return (
        <div className="grid grid-cols-[minmax(13rem,1fr)_minmax(0,2fr)_minmax(0,2fr)] items-start gap-4">
          {parts.start}
          <div className="min-w-0">{parts.now}</div>
          <section aria-label="Conversation" className="min-w-0">
            {parts.conversation}
          </section>
        </div>
      );
    },
  };

  return (
    <ScreenContext value={{ floorId, phone, conversation, open }}>
      <div
        ref={frame}
        data-testid="manager-screen"
        data-view={view}
        className="@container min-w-0 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ViewSwitch />
          <LinkButton
            link={{ label: "Issues", href: issuesPath({ floorId }) }}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              openJob(floorId, { kind: "tools" });
            }}
          >
            Tools
          </Button>
        </div>
        <NeedsYou
          decisions={decisions}
          folded={openedJob !== undefined}
          onDone={onDone}
        />
        <div role="status" className="text-sm font-medium empty:hidden">
          {said !== null && said !== "" && <p>{said}</p>}
        </div>
        {layouts[view]()}
        <GrillingSessionDialog
          floorId={floorId}
          sessionId={session ?? undefined}
          disabled={conversation.held}
          onSend={conversation.sendFromCards}
          onClose={() => {
            changeScreen(floorId, { session: null });
          }}
        />
      </div>
    </ScreenContext>
  );
}

/** The screen on its own, reading its own conversation: over the 3D Office. */
export function EmbeddedManagerScreen({ floorId }: { floorId: string }) {
  const conversation = useManagerConversation(floorId);
  return (
    <ManagerScreen floorId={floorId} conversation={conversation} embedded />
  );
}
