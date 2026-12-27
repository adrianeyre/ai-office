import {
  grillingDraftsIssues,
  issuesInWords,
  managerScreenErrorCodes,
  mergeActions,
  nextStepCommand,
  nextStepsFor,
  type MessageAbout,
  type MessageNextSteps,
  type NextStepId,
  type NextStepState,
} from "@ai-office/shared";

import type { Batches } from "../batches/batches.ts";
import type { BatchStore } from "../batches/store.ts";
import type { GrillingStore } from "../grilling/store.ts";
import type { ManagerChat } from "../manager/chat.ts";
import type { ChatMessageRecord, ManagerChatStore } from "../manager/store.ts";
import { NoticeError, type Notices } from "../notices/notices.ts";
import type { OpenDecisions } from "./decisions.ts";
import { ManagerScreenError } from "./errors.ts";
import type { ManagerScreenStore } from "./store.ts";

// Next Steps (Manager Screen PRD, FR-492 to FR-494): what the Owner can do
// about a Manager's message, from the state of what the message is about.
// What that is comes from the plain code that wrote the message (`about`),
// the Grilling Session it belongs to, or its being an error: never from its
// text, so nothing a Model or an issue's author writes adds, names or
// chooses one. The newest message about each thing since the Owner last
// spoke has them; older ones show the one chosen, if any. Choosing one reads
// the state again first, and does nothing when it has changed.

/** How many of the latest messages are looked at. */
const recentMessages = 200;

export interface NextStepsOptions {
  readonly chat: Pick<ManagerChat, "send">;
  readonly messages: Pick<ManagerChatStore, "latest" | "get">;
  readonly batches: Pick<Batches, "approve">;
  readonly batchStore: Pick<BatchStore, "get" | "latestPlan">;
  readonly grilling: Pick<GrillingStore, "get">;
  readonly notices: Pick<Notices, "act">;
  readonly decisions: Pick<OpenDecisions, "list">;
  readonly store: ManagerScreenStore;
  /** Why a Floor's Spec's issues may not be started yet, if they may not. */
  readonly holdsSpecIssues?: (floorId: string) => Promise<string | undefined>;
  readonly now: () => Date;
}

export interface NextSteps {
  /** Of the Floor's latest messages: those with some, or with one chosen. */
  list(floorId: string): Promise<MessageNextSteps[]>;
  /**
   * Does the Next Step the Owner chose on a message, once: refused, saying
   * what is true now, when it no longer applies.
   */
  choose(
    floorId: string,
    messageId: number,
    step: NextStepId,
    confirmed: boolean,
  ): Promise<{ readonly done: string; readonly href: string | null }>;
}

/** What a message is about: one key per thing. */
const subjectOf = (message: ChatMessageRecord): string | undefined => {
  const { about } = message;
  if (about !== undefined) {
    return about.kind === "batch"
      ? `batch:${String(about.batchId)}`
      : `issue:${String(about.issue)}`;
  }
  if (message.grilling !== null) {
    return `session:${String(message.grilling.sessionId)}`;
  }
  return message.kind === "error" ? "failed" : undefined;
};

/** The messages whose Next Steps are live: the newest about each thing. */
export function liveMessages(
  messages: readonly ChatMessageRecord[],
): ChatMessageRecord[] {
  const spoke = messages.findLastIndex(({ kind }) => kind === "owner");
  const newest = new Map<string, ChatMessageRecord>();
  for (const message of messages.slice(spoke + 1)) {
    const subject = subjectOf(message);
    if (subject !== undefined) {
      newest.set(subject, message);
    }
  }
  return [...newest.values()];
}

export function createNextSteps(options: NextStepsOptions): NextSteps {
  const { batchStore, grilling, decisions, store } = options;

  const nothing = (now: string): NextStepState => ({ kind: "nothing", now });

  const ofBatch = async (
    floorId: string,
    batchId: number,
  ): Promise<NextStepState> => {
    const batch = await batchStore.get(batchId);
    if (batch?.floorId !== floorId) {
      return nothing("That Batch is gone.");
    }
    switch (batch.status) {
      case "awaiting_approval":
        return { kind: "plan_waiting", floorId, batchId };
      case "in_progress":
        return nothing(
          `Batch ${String(batchId)}'s Plan is approved, and its work has started.`,
        );
      case "finished":
        return {
          kind: "batch_finished",
          floorId,
          batchId,
          merged: batch.wrapUp?.totals.merged ?? 0,
          blocked: (batch.wrapUp?.issues ?? [])
            .filter(({ outcome }) => outcome === "blocked")
            .map(({ issue }) => issue),
        };
    }
  };

  const ofIssue = async (
    floorId: string,
    issue: number,
  ): Promise<NextStepState> => {
    const waiting = (await decisions.list(floorId)).filter(
      (decision) => decision.issue?.number === issue,
    );
    const merge = waiting.find((decision) =>
      decision.notice?.actions.some(
        ({ id }) => id === mergeActions.approveAndMerge,
      ),
    );
    if (merge?.notice?.pullRequest != null) {
      return {
        kind: "merge_waiting",
        floorId,
        issue,
        pullRequest: merge.notice.pullRequest.number,
        noticeId: merge.notice.id,
      };
    }
    const [asked] = waiting;
    return asked?.issue == null
      ? nothing(`#${String(issue)} no longer waits for you.`)
      : {
          kind: "issue_blocked",
          floorId,
          issue,
          decisionId: asked.id,
          url: asked.issue.url,
          answerable: asked.issue.answer !== null,
        };
  };

  const ofSession = async (
    floorId: string,
    sessionId: number,
  ): Promise<NextStepState> => {
    const session = await grilling.get(floorId, sessionId);
    if (session?.status !== "ended") {
      return nothing("The questions are still under way.");
    }
    const drafts = session.issues?.drafts ?? [];
    const filed = drafts.flatMap((draft) =>
      draft.filed === null ? [] : [draft.filed.number],
    );
    const spec = session.spec !== null;
    const held =
      spec && filed.length < drafts.length
        ? await options.holdsSpecIssues?.(floorId)
        : undefined;
    if (held !== undefined) {
      return nothing(held);
    }
    return {
      kind: "session_ended",
      floorId,
      sessionId,
      drafts: !grillingDraftsIssues(session.skill)
        ? "none"
        : drafts.length === 0
          ? "not_drafted"
          : filed.length < drafts.length
            ? "drafted"
            : // Filing a Spec's issues starts work on them.
              spec
              ? "none"
              : "filed",
      filed,
      spec,
    };
  };

  /** What went wrong, and how it is started again. */
  const ofFailure = async (
    floorId: string,
    message: ChatMessageRecord,
  ): Promise<NextStepState> => {
    const asked =
      message.replyTo === null
        ? undefined
        : await options.messages.get(floorId, message.replyTo);
    const [start] = asked === undefined ? [] : await store.startsOf([asked.id]);
    return {
      kind: "failed",
      floorId,
      choice: start?.choice ?? null,
      again:
        asked === undefined || asked.attachments.length > 0 ? null : asked.text,
    };
  };

  const stateOf = (
    floorId: string,
    message: ChatMessageRecord,
  ): Promise<NextStepState> => {
    const about: MessageAbout | undefined = message.about;
    if (about !== undefined) {
      return about.kind === "batch"
        ? ofBatch(floorId, about.batchId)
        : ofIssue(floorId, about.issue);
    }
    return message.grilling === null
      ? ofFailure(floorId, message)
      : ofSession(floorId, message.grilling.sessionId);
  };

  return {
    async list(floorId) {
      const messages = await options.messages.latest(floorId, recentMessages);
      const chosen = new Map(
        (await store.chosen(messages.map(({ id }) => id))).map((each) => [
          each.messageId,
          each,
        ]),
      );
      const live = new Set(liveMessages(messages).map(({ id }) => id));
      const listed: MessageNextSteps[] = [];
      for (const message of messages) {
        const done = chosen.get(message.id);
        if (done !== undefined) {
          listed.push({
            messageId: message.id,
            steps: [],
            chosen: {
              label: done.label,
              command: done.command,
              at: done.chosenAt.toISOString(),
            },
          });
          continue;
        }
        if (!live.has(message.id)) {
          continue;
        }
        const steps = nextStepsFor(await stateOf(floorId, message));
        if (steps.length > 0) {
          listed.push({ messageId: message.id, steps, chosen: null });
        }
      }
      return listed;
    },

    async choose(floorId, messageId, id, confirmed) {
      const gone = (now: string) =>
        new ManagerScreenError(managerScreenErrorCodes.stepGone, now);
      const message = await options.messages.get(floorId, messageId);
      if (message === undefined || subjectOf(message) === undefined) {
        throw gone("There is nothing to do about that message.");
      }
      const [before] = await store.chosen([messageId]);
      if (before !== undefined) {
        throw gone(
          `Nothing was done: you chose “${before.label}” here already.`,
        );
      }
      const messages = await options.messages.latest(floorId, recentMessages);
      if (!liveMessages(messages).some((each) => each.id === messageId)) {
        throw gone(
          "Nothing was done: the conversation has gone on since. Look at the latest message.",
        );
      }
      const state = await stateOf(floorId, message);
      const step = nextStepsFor(state).find((each) => each.id === id);
      if (step === undefined) {
        throw gone(`Nothing was done. ${whatIsTrue(state)}`);
      }
      if (step.href !== null) {
        return { done: "", href: step.href };
      }
      if (step.confirm !== null && !confirmed) {
        throw new ManagerScreenError(
          managerScreenErrorCodes.confirmationNeeded,
          step.confirm,
        );
      }
      const command = nextStepCommand(state, id);
      // Claimed first, so pressing it twice does it once.
      const kept = await store.choose({
        messageId,
        step: id,
        label: step.label,
        command: command ?? null,
        chosenAt: options.now(),
      });
      if (!kept) {
        throw gone(`Nothing was done: you chose “${step.label}” here already.`);
      }
      try {
        if (command !== undefined) {
          await options.chat.send(floorId, command);
          return { done: "The Manager is on it.", href: null };
        }
        if (id === "approve_plan" && state.kind === "plan_waiting") {
          const plan = await batchStore.latestPlan(state.batchId);
          if (plan === undefined) {
            throw gone("Nothing was done: that Plan is gone.");
          }
          const { started } = await options.batches.approve(
            floorId,
            state.batchId,
            plan.version,
          );
          return {
            done: `Approved. ${started.length === 0 ? "Its work starts as soon as it can." : `Work started on ${issuesInWords(started)}.`}`,
            href: null,
          };
        }
        if (id === "merge" && state.kind === "merge_waiting") {
          await options.notices.act(
            state.noticeId,
            mergeActions.approveAndMerge,
          );
          return {
            done: `Merged pull request #${String(state.pullRequest)}.`,
            href: null,
          };
        }
        throw new Error(`The Next Step ${id} does nothing.`);
      } catch (error) {
        await store.unchoose(messageId);
        if (error instanceof NoticeError) {
          throw gone(`Nothing was merged: ${error.message}`);
        }
        throw error;
      }
    },
  };
}

/** What is true now, for a Next Step that no longer applies. */
function whatIsTrue(state: NextStepState): string {
  switch (state.kind) {
    case "nothing":
      return state.now;
    case "plan_waiting":
      return `Batch ${String(state.batchId)}'s Plan waits for you to approve it.`;
    case "issue_blocked":
      return `#${String(state.issue)} is blocked and waits for you.`;
    case "merge_waiting":
      return `Pull request #${String(state.pullRequest)} waits for you to merge it.`;
    case "batch_finished":
      return `Batch ${String(state.batchId)} has finished.`;
    case "session_ended":
      return {
        none: "The questions have ended.",
        not_drafted: "The questions have ended, and no issues are drafted.",
        drafted: "Its issues are drafted, and wait for you to file them.",
        filed: `Its issues are filed: ${issuesInWords(state.filed)}.`,
      }[state.drafts];
    case "failed":
      return "It can be tried again from the home page.";
  }
}
