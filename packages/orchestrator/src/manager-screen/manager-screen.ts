import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  completeIssuesCommand,
  floorErrorCodes,
  issuesInWords,
  managerRole,
  managerScreenErrorCodes,
  managerScreenPath,
  ownerNoteHeading,
  plainLine,
  startAnswersProblem,
  startingChoices,
  startMessage,
  type BatchStart,
  type ChoiceBlocked,
  type IntakeSettings,
  type ManagerScreenState,
  type NewProduct,
  type OpenDecision,
  type OpenDecisionDetail,
  type Progress,
  type ScreenLink,
  type StartableIssue,
  type StartAnswers,
  type StartingChoice,
  type StartMade,
  type StartRequest,
  type StartSummary,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { AssignedAgents } from "../assigned-agents/assigned-agents.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { Batches } from "../batches/batches.ts";
import type { BatchStore } from "../batches/store.ts";
import type { Forecasts } from "../capacity/forecast.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { GrillingStore } from "../grilling/store.ts";
import { approvedIssue } from "../intake/approved.ts";
import { issueState } from "../manager/chat-tasks.ts";
import type { ManagerChat } from "../manager/chat.ts";
import type { StatusReports } from "../manager/report.ts";
import type { ManagerChatStore } from "../manager/store.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import type { Triage } from "../manager/triage.ts";
import type { Notices } from "../notices/notices.ts";
import type { OwnerSendBacks } from "../owner-comments/send-back.ts";
import type { WorkQueueStore } from "../work/store.ts";
import { createOpenDecisions, type OpenDecisions } from "./decisions.ts";
import { ManagerScreenError } from "./errors.ts";
import { createNextSteps, type NextSteps } from "./next-steps.ts";
import { composeProgress } from "./progress.ts";
import type { ManagerScreenStore } from "./store.ts";
import { startSummary, summaryInWords, type TickedIssues } from "./summary.ts";

// The Manager Screen (its PRD, FR-477 to FR-505), behind its API: what needs
// the Owner, the Starting Choices, and the Next Steps on the Manager's
// messages. It starts nothing new of its own: a choice sends the Manager
// what the Owner would type, or, for ticked issues, makes a Batch of exactly
// those (ADR 0034). The summary shown before **Start** is worked out again
// as it is pressed, and nothing starts when it has changed. Each start has
// an id made with its summary, so pressing Start twice, or again after a
// lost connection, starts one piece of work (FR-490).

export interface ManagerScreenOptions {
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly store: ManagerScreenStore;
  readonly chat: Pick<ManagerChat, "send" | "carryOutStart">;
  readonly messages: Pick<ManagerChatStore, "latest" | "get">;
  readonly batches: Pick<
    Batches,
    "create" | "describe" | "preview" | "startable" | "approve"
  >;
  readonly batchStore: Pick<
    BatchStore,
    "get" | "open" | "list" | "latestPlan" | "chatIssue"
  >;
  readonly forecasts?: Pick<Forecasts, "ofBatch">;
  readonly grilling: Pick<GrillingStore, "active" | "get">;
  readonly notices: Pick<Notices, "open" | "act">;
  /** Checks the Agent the Owner chose for the issues they start (FR-808). */
  readonly assignedAgents?: Pick<AssignedAgents, "coder">;
  readonly triage: Pick<Triage, "answer">;
  readonly triageStore: Pick<TriageStore, "get">;
  readonly sendBacks: Pick<OwnerSendBacks, "sendBack">;
  readonly reports: Pick<StatusReports, "compose">;
  readonly work: Pick<WorkQueueStore, "active">;
  readonly github: GitHubApp;
  readonly settings: () => Promise<Pick<IntakeSettings, "ownerLogin">>;
  readonly events: EventBus;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** Why no Agent can work here at all, such as no sandbox runner. */
  readonly cannotRun?: () => string | undefined;
  /** The New Products not finished (their PRD, FR-542). */
  readonly products?: () => Promise<NewProduct[]>;
  /** Why a Floor's Spec's issues may not be started yet, if they may not. */
  readonly holdsSpecIssues?: (floorId: string) => Promise<string | undefined>;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

export interface ManagerScreen {
  state(floorId: string): Promise<ManagerScreenState>;
  startable(floorId: string): Promise<StartableIssue[]>;
  summary(floorId: string, answers: StartAnswers): Promise<StartSummary>;
  /** Starts what the Owner approved, once; `already` when its id had. */
  start(
    floorId: string,
    request: StartRequest,
  ): Promise<{ readonly start: StartMade; readonly already: boolean }>;
  chooseNextStep: NextSteps["choose"];
  progress(floorId: string): Promise<Progress>;
  openDecisions(): Promise<OpenDecision[]>;
  openDecision(floorId: string, id: string): Promise<OpenDecisionDetail>;
  /** The Owner's answer to an issue that waits for them, in a sentence. */
  answerIssue(floorId: string, issue: number, text: string): Promise<string>;
  readonly decisions: OpenDecisions;
  stop(): void;
}

const link = (label: string, href: string): ScreenLink => ({ label, href });

export function createManagerScreen(
  options: ManagerScreenOptions,
): ManagerScreen {
  const { store, batches, batchStore, events } = options;
  const now = options.now ?? (() => new Date());
  const decisions = createOpenDecisions({
    floors: options.floors,
    notices: options.notices,
    batches: batchStore,
    grilling: options.grilling,
    triage: options.triageStore,
    github: options.github,
    events,
    now,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  const nextSteps = createNextSteps({
    chat: options.chat,
    messages: options.messages,
    batches,
    batchStore,
    grilling: options.grilling,
    notices: options.notices,
    decisions,
    store,
    ...(options.holdsSpecIssues === undefined
      ? {}
      : { holdsSpecIssues: options.holdsSpecIssues }),
    now,
  });

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };

  /** Why each choice cannot work now, and what puts it right (FR-491). */
  const blockedOf = async (floor: FloorRecord) => {
    const settings = `/floor-settings/${encodeURIComponent(floor.id)}`;
    const team = await options.agents.list(floor.id);
    const manager = team.find(({ role }) => role === managerRole);
    const session = await options.grilling.active(floor.id);
    const defaults = await options.defaultModels?.();
    const noManager: ChoiceBlocked | null =
      floor.archivedAt !== null
        ? {
            reason: "This Floor is archived, so nothing starts on it.",
            fix: link("Open Floor Settings", "/floor-settings"),
          }
        : manager === undefined
          ? {
              reason: "This Floor has no Manager.",
              fix: link("Open Floor Settings", settings),
            }
          : !manager.enabled
            ? {
                reason: `${manager.name}, the Manager, is paused.`,
                fix: link("Turn the Manager back on", settings),
              }
            : modelOf(manager, defaults) === undefined
              ? {
                  reason: `${manager.name}, the Manager, has no Model to think with.`,
                  fix: link("Choose a Model", "/ai-settings"),
                }
              : null;
    const cannotRun = options.cannotRun?.();
    const noWork: ChoiceBlocked | null =
      cannotRun === undefined
        ? null
        : {
            reason:
              "No Agent can work here yet: no sandbox runner is set up for them to work in.",
            fix: link("Open General Settings", "/general-settings"),
          };
    const asking: ChoiceBlocked | null =
      session === undefined
        ? null
        : {
            reason: `You are in the middle of thinking an idea through${session.topic === "" ? "" : `: ${plainLine(session.topic, 80)}`}. Finish or pause it first.`,
            fix: link(
              "Go back to it",
              managerScreenPath(floor.id, { session: String(session.id) }),
            ),
          };
    const noRequests: ChoiceBlocked | null = floor.spinOffFromChat
      ? null
      : {
          reason:
            "“Manager spins off work from chat” is turned off for this Floor, so the Manager cannot start work from a description.",
          fix: link("Turn it on in Floor Settings", settings),
        };
    return (choice: StartingChoice, answers?: StartAnswers) => {
      switch (choice) {
        case "build":
        case "bug":
          return noManager ?? noRequests ?? noWork ?? asking;
        case "existing":
          return noManager ?? noWork;
        case "idea":
          return noManager ?? asking;
        case "upkeep":
          return answers?.choice === "upkeep" && answers.task === "release"
            ? null
            : answers === undefined
              ? null
              : (noManager ?? asking ?? noWork);
        case "progress":
        case "product":
          return null;
      }
    };
  };

  /** What ticked issues' summary is made from, as they are now. */
  const tickedOf = async (
    floor: FloorRecord,
    answers: Extract<StartAnswers, { choice: "existing" }>,
  ): Promise<TickedIssues> => {
    const preview = await batches.preview(floor.id, answers.issues, {
      onePullRequest: answers.onePullRequest,
    });
    const written: number[] = [];
    for (const { number } of preview.issues) {
      if (await batchStore.chatIssue(floor.id, number)) {
        written.push(number);
      }
    }
    let forecast: TickedIssues["forecast"] = null;
    if (preview.plan !== undefined && options.forecasts !== undefined) {
      try {
        const of = await options.forecasts.ofBatch(
          {
            id: 0,
            floorId: floor.id,
            issues: preview.issues.map(({ number }) => number),
            status: "awaiting_approval",
            agentId: "",
            createdAt: now(),
            startedAt: null,
            finishedAt: null,
            wrapUp: null,
            chatMessageId: null,
            onePullRequest: answers.onePullRequest,
            planCheck: null,
            goal: null,
            firstForecast: null,
          },
          preview.plan,
        );
        forecast = of?.forecast ?? null;
      } catch (error) {
        // A Forecast that cannot be made never keeps work from starting.
        options.onError?.(error);
      }
    }
    const coder =
      answers.agentId === undefined
        ? undefined
        : ((await options.assignedAgents?.coder(
            floor.id,
            answers.agentId,
            preview.issues.map(({ number }) => number),
          )) ?? { refused: "No Agent can be chosen here." });
    return {
      ...(coder === undefined ? {} : { coder }),
      issues: preview.issues,
      leftOut: preview.leftOut,
      forecast,
      mergePolicy: floor.mergePolicy,
      written,
    };
  };

  const summarise = async (
    floor: FloorRecord,
    answers: StartAnswers,
  ): Promise<{ summary: StartSummary; ticked: TickedIssues | undefined }> => {
    const problem = startAnswersProblem(answers);
    const blocked =
      problem === undefined
        ? (await blockedOf(floor))(answers.choice, answers)
        : { reason: problem, fix: null };
    const ticked =
      answers.choice === "existing"
        ? await tickedOf(floor, answers)
        : undefined;
    return { summary: startSummary(answers, blocked, ticked), ticked };
  };

  /** The typed command that does exactly what a start does (FR-497). */
  const commandOf = (
    floor: FloorRecord,
    answers: StartAnswers,
    ticked: TickedIssues | undefined,
  ): string | null => {
    if (answers.choice !== "existing") {
      return startMessage(answers) ?? null;
    }
    // With plan approval on, the typed command waits on the whiteboard.
    // No command names an Agent.
    return floor.planApproval ||
      ticked === undefined ||
      answers.agentId !== undefined
      ? null
      : completeIssuesCommand(
          ticked.issues.map(({ number }) => number),
          answers.onePullRequest,
        );
  };

  const madeOf = (record: {
    readonly id: string;
    readonly choice: StartingChoice;
    readonly messageId: number | null;
    readonly command: string | null;
  }): StartMade => ({
    id: record.id,
    choice: record.choice,
    messageId: record.messageId,
    command: record.command,
  });

  const start: ManagerScreen["start"] = async (floorId, request) => {
    const floor = await floorOf(floorId);
    const before = await store.start(request.id);
    // Without its message it may be a claim AI Office stopped on: `claim`
    // knows.
    if (before !== undefined && before.messageId !== null) {
      if (before.floorId !== floorId) {
        throw new ManagerScreenError(
          managerScreenErrorCodes.cannotStart,
          "That was started on another Floor.",
        );
      }
      return { start: madeOf(before), already: true };
    }
    const { summary, ticked } = await summarise(floor, request.answers);
    if (summary.digest !== request.digest) {
      throw new ManagerScreenError(
        managerScreenErrorCodes.summaryChanged,
        "Nothing was started: something changed since you read this. Read it again, then start.",
        summary,
      );
    }
    if (summary.blocked !== null) {
      throw new ManagerScreenError(
        managerScreenErrorCodes.cannotStart,
        `Nothing was started: ${summary.blocked.reason}`,
        summary,
      );
    }
    const claim = {
      id: request.id,
      floorId,
      choice: request.answers.choice,
      command: commandOf(floor, request.answers, ticked),
      createdAt: now(),
    };
    if (!(await store.claim(claim))) {
      const kept = await store.start(request.id);
      return {
        start: madeOf(kept ?? { ...claim, messageId: null }),
        already: true,
      };
    }
    let messageId: number;
    try {
      const text = startMessage(request.answers);
      if (text !== undefined) {
        messageId = (await options.chat.send(floorId, text)).message.id;
      } else {
        const issues = ticked?.issues.map(({ number }) => number) ?? [];
        const onePullRequest =
          request.answers.choice === "existing" &&
          request.answers.onePullRequest;
        const message = await options.chat.carryOutStart(
          floorId,
          summary.headline,
          async (id) => {
            const approved: BatchStart = {
              id: request.id,
              messageId: id,
              issues,
              pullRequests: summary.pullRequests ?? issues.length,
              summary: summaryInWords(summary),
            };
            const coder = ticked?.coder;
            const outcome = await batches.create(floorId, issues, undefined, {
              onePullRequest,
              start: approved,
              ...(coder === undefined || "refused" in coder
                ? {}
                : { agent: coder.agent }),
            });
            return {
              text: await batches.describe(floorId, outcome),
              ...(outcome.batch === undefined
                ? {}
                : {
                    about: {
                      kind: "batch" as const,
                      batchId: outcome.batch.id,
                    },
                  }),
            };
          },
        );
        messageId = message.id;
      }
    } catch (error) {
      // The Manager took nothing: the same start may be pressed again.
      await store.release(request.id);
      throw error;
    }
    await store.started(request.id, messageId);
    return { start: madeOf({ ...claim, messageId }), already: false };
  };

  /** Each open Batch with where its issues stand, newest first. */
  const underWay = async (
    floorId: string,
  ): Promise<ManagerScreenState["underWay"]> => {
    const active = (await options.work.active()).filter(
      (item) => item.floorId === floorId,
    );
    const open = (await batchStore.open(floorId))
      .filter(({ status }) => status === "in_progress")
      .toReversed();
    return Promise.all(
      open.map(async (batch) => ({
        batchId: batch.id,
        onePullRequest: batch.onePullRequest,
        issues: await Promise.all(
          ((await batchStore.latestPlan(batch.id))?.items ?? []).map(
            async ({ issue, title }) => {
              const [latest] = await events.history({
                filter: {
                  floorId,
                  issue,
                  types: ["issue.label_changed", "pull_request.merged"],
                },
                limit: 1,
              });
              const event = latest?.event;
              return {
                issue,
                title: plainLine(title),
                state: issueState({
                  merged: event?.type === "pull_request.merged",
                  label:
                    event?.type === "issue.label_changed" ? event.to : null,
                  work: active.filter((item) => item.issue === issue),
                }),
              };
            },
          ),
        ),
      })),
    );
  };

  return {
    decisions,
    async state(floorId) {
      const floor = await floorOf(floorId);
      const [blocked, open, steps, way, products, messages] = await Promise.all(
        [
          blockedOf(floor),
          decisions.list(floorId),
          nextSteps.list(floorId),
          underWay(floorId),
          options.products?.() ?? [],
          options.messages.latest(floorId, 200),
        ],
      );
      const starts = await store.startsOf(messages.map(({ id }) => id));
      return {
        choices: startingChoices.map((id) => ({ id, blocked: blocked(id) })),
        decisions: open,
        nextSteps: steps,
        starts: starts.map(madeOf),
        underWay: way,
        products,
      };
    },
    async startable(floorId) {
      return batches.startable((await floorOf(floorId)).id);
    },
    async summary(floorId, answers) {
      return (await summarise(await floorOf(floorId), answers)).summary;
    },
    start,
    chooseNextStep: async (floorId, messageId, step, confirmed) => {
      await floorOf(floorId);
      return nextSteps.choose(floorId, messageId, step, confirmed);
    },
    async progress(floorId) {
      return composeProgress({
        floor: await floorOf(floorId),
        reports: options.reports,
        decisions: await decisions.list(floorId),
        events,
        batches: batchStore,
        now: now(),
      });
    },
    openDecisions: () => decisions.all(),
    async openDecision(floorId, id) {
      await floorOf(floorId);
      return decisions.detail(floorId, id);
    },
    async answerIssue(floorId, number, text) {
      const floor = await floorOf(floorId);
      const gone = (why: string) =>
        new ManagerScreenError(
          managerScreenErrorCodes.stepGone,
          `Nothing was sent: ${why}`,
        );
      const waiting = (await decisions.list(floorId)).find(
        ({ issue }) => issue?.number === number && issue.answer !== null,
      )?.issue;
      if (waiting == null) {
        throw gone(`${issuesInWords([number])} no longer waits for you.`);
      }
      if (waiting.answer === "questions") {
        const client = options.github.repository(floor.repository);
        const { ownerLogin } = await options.settings();
        const issue = await approvedIssue(client, number, ownerLogin);
        // GitHub keeps the record, under the heading the Owner Comment
        // reader skips: it is read here, once.
        const comment = await client.createComment(
          number,
          [
            ownerNoteHeading,
            "",
            ...text.split("\n").map((line) => `> ${line}`),
          ].join("\n"),
        );
        const decision = await options.triage.answer(floor, issue, {
          commentId: comment.id,
          text,
          createdAt: comment.createdAt,
        });
        if (decision === undefined) {
          throw gone(`${issuesInWords([number])} no longer waits for you.`);
        }
        return decision.proceed
          ? `Thank you. ${issuesInWords([number])} is clear now, and is worked next.`
          : `Your answer is kept, but ${issuesInWords([number])} is still not clear. See what it asks now.`;
      }
      const sent = await options.sendBacks.sendBack({
        floorId,
        issue: number,
        instruction: { text },
        source: "ai-office",
        onlyFrom: ["needs-human", "ready-to-merge"],
      });
      if (sent.status !== "sent_back") {
        throw gone(`${issuesInWords([number])} no longer waits for you.`);
      }
      return `Sent back: an Agent works on ${issuesInWords([number])} again, starting with what you wrote.`;
    },
    stop() {
      decisions.stop();
    },
  };
}
