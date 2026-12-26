import type { EventBus } from "@ai-office/events";
import {
  dayIn,
  headroomActions,
  neverEnough,
  timeIn,
  type CapPeriod,
  type HeadroomWait,
} from "@ai-office/shared";

import {
  NoticeError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import type { WorkGatePass } from "../work/queue.ts";
import type { IssueKey, WorkItem, WorkQueueStore } from "../work/store.ts";
import type { Headroom } from "./headroom.ts";
import type { CapacityStore, WaitingIssue } from "./store.ts";
import type { WorkHoursService } from "./work-hours.ts";

// What the work queue asks before it starts a piece of work (Capacity and
// forecasts PRD): is it within its Floor's Work Hours (FR-237), and, when it
// is its issue's first, is there room for the issue (the Headroom Check,
// FR-231 to FR-233)? Work held for either stays in the queue and later work
// may start. An issue held for headroom has one Notice on the Notice Board
// (FR-234), taken off as it starts; when its Agent has no room but another
// that may do it has, and is free, the issue goes to that Agent instead.
// "Start anyway" lets an issue past both, and a Batch past Work Hours.

export interface CapacityGate {
  /** One search of the work queue for work to start. */
  pass(): WorkGatePass;
  /** The issues waiting for headroom, on every Floor. */
  waiting(): Promise<WaitingIssue[]>;
  /**
   * Starts an issue whatever its Token Caps have left, once, and, while its
   * Floor's Work Hours are closed, whatever they say, until it ends.
   */
  startIssue(issue: IssueKey): Promise<void>;
  /** Works a Batch's issues whatever the Work Hours, until it ends. */
  startBatch(floorId: string, batchId: number): Promise<void>;
  /** Resolves once what an event set off is done. */
  idle(): Promise<void>;
  /** Stops listening, and removes the Notice actions' handlers. */
  stop(): void;
}

export interface CapacityGateOptions {
  readonly store: CapacityStore;
  readonly work: Pick<WorkQueueStore, "active" | "reassign">;
  readonly workHours: WorkHoursService;
  readonly headroom: Headroom;
  /** Whether the Headroom Check is on (FR-235). */
  readonly headroomCheck: () => Promise<boolean>;
  /**
   * Another Agent the work may go to that is free, besides those named;
   * null when there is none.
   */
  readonly otherAgent?: (
    work: WorkItem,
    besides: readonly string[],
  ) => Promise<string | null>;
  readonly notices: Notices;
  readonly events: Pick<EventBus, "publish" | "subscribe">;
  /** Raises the cap in force for an Agent's work until `room` is left. */
  readonly raiseCap: (
    subject: IssueKey & { readonly agentId: string },
    period: CapPeriod,
    room: number,
  ) => Promise<void>;
  /** An issue's page on GitHub, for its Notice. */
  readonly issueUrl: (issue: IssueKey) => Promise<string | undefined>;
  readonly timeZone: () => Promise<string>;
  /** Looks for work to start. */
  readonly wake: () => void;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

const formatted = (tokens: number): string => tokens.toLocaleString("en-US");

/** Whose cap an issue waits for, as its Notice says it. */
export function capNameOf(
  wait: Extract<HeadroomWait, { lacks: "tokens" }>,
  issue: number,
): string {
  const whose = {
    issue: `#${String(issue)}'s own`,
    agent: `${wait.agentName}'s own`,
    floor: `${wait.agentName}'s (the Floor's)`,
    office: `${wait.agentName}'s (the office's)`,
  }[wait.level];
  return `${whose} ${wait.period} Token Cap`;
}

/** The time `at` is, as a Notice says it: "27 Dec at 00:00". */
function momentText(at: Date, timeZone: string): string {
  const [, month, day] = dayIn(at, timeZone).split("-");
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  return `${String(Number(day))} ${months[Number(month) - 1] ?? ""} at ${timeIn(at, timeZone)}`;
}

/** What the Owner is told of an issue waiting for headroom (FR-234). */
export function headroomNoticeTitle(
  { issue, wait }: Pick<WaitingIssue, "issue" | "wait">,
  timeZone: string,
): string {
  const number = `#${String(issue)}`;
  if (wait.lacks === "account") {
    const until =
      wait.until === null
        ? ""
        : ` One is expected on ${momentText(new Date(wait.until), timeZone)}.`;
    return `${number} waits for headroom: no AI Account can serve ${wait.agentName}'s Model now.${until}`;
  }
  const cap = capNameOf(wait, issue);
  const needs = `${number} may need ${formatted(wait.estimate)} tokens`;
  return neverEnough(wait)
    ? `${needs}, more than ${cap} of ${formatted(wait.cap)}, so waiting cannot help`
    : `${needs}, and ${cap} has ${formatted(wait.left)} left: it waits until that resets on ${momentText(new Date(wait.resetsAt), timeZone)}`;
}

/** What makes one wait's Notice different from another's, but for numbers. */
const kindOfWait = (wait: HeadroomWait): string =>
  wait.lacks === "account"
    ? "account"
    : [wait.agentId, wait.level, wait.period, neverEnough(wait)].join(":");

export function createCapacityGate(options: CapacityGateOptions): CapacityGate {
  const { store, notices, headroom, workHours } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => options.onError?.(error);

  const same = (a: IssueKey, b: IssueKey): boolean =>
    a.floorId === b.floorId && a.issue === b.issue;

  const waitOf = async (issue: IssueKey): Promise<WaitingIssue | undefined> =>
    (await store.waits()).find((each) => same(each, issue));

  /** Takes a wait's Notice off the Notice Board, if it is still there. */
  const closeNotice = async (noticeId: string | null): Promise<void> => {
    if (noticeId === null) {
      return;
    }
    try {
      await notices.dismiss(noticeId);
    } catch (error) {
      // Dismissed or acted on already.
      if (!(error instanceof NoticeError)) {
        throw error;
      }
    }
  };

  /** The issue waits no longer: it started, or left the queue. */
  const forget = async (waiting: WaitingIssue): Promise<void> => {
    await store.removeWait(waiting);
    await closeNotice(waiting.noticeId);
  };

  /** Records that an issue waits, with its Notice. */
  const hold = async (issue: IssueKey, wait: HeadroomWait): Promise<void> => {
    const before = await waitOf(issue);
    if (before !== undefined && kindOfWait(before.wait) === kindOfWait(wait)) {
      if (JSON.stringify(before.wait) !== JSON.stringify(wait)) {
        await store.putWait({ ...before, wait });
      }
      return;
    }
    // It waits for something else now: one Notice, saying what.
    await closeNotice(before?.noticeId ?? null);
    const waiting: WaitingIssue = {
      floorId: issue.floorId,
      issue: issue.issue,
      since: before?.since ?? now(),
      wait,
      noticeId: null,
    };
    await store.putWait(waiting);
    const url = await options.issueUrl(issue);
    const stuck = neverEnough(wait);
    const notice = await notices.raise({
      kind: stuck ? "action" : "info",
      title: headroomNoticeTitle(waiting, await options.timeZone()),
      floorId: issue.floorId,
      agentId: wait.agentId,
      ...(url === undefined ? {} : { issue: { number: issue.issue, url } }),
      actions: [
        ...(stuck
          ? [{ id: headroomActions.raiseCap, label: "Raise cap" }]
          : []),
        { id: headroomActions.startAnyway, label: "Start anyway" },
      ],
    });
    await store.putWait({ ...waiting, noticeId: notice.id });
  };

  const letPast = async (issue: IssueKey): Promise<boolean> =>
    (await store.startedAnyway()).some(
      (each) =>
        each.past === "headroom" && "issue" in each && same(each, issue),
    );

  /** What the issue lacks, with whichever free Agent has the most chance. */
  const lacking = async (work: WorkItem): Promise<HeadroomWait | undefined> => {
    const lacks = await headroom.lacking(work);
    if (
      lacks === undefined ||
      work.agentId === null ||
      // Its issue's cap, or a reviewer's, is the same whoever works it.
      lacks.agentId !== work.agentId ||
      (lacks.lacks === "tokens" && lacks.level === "issue")
    ) {
      return lacks;
    }
    const tried = [work.agentId];
    for (;;) {
      const other = await options.otherAgent?.(work, tried);
      if (other == null || tried.includes(other)) {
        return lacks;
      }
      tried.push(other);
      if (
        (await headroom.lacking({ ...work, agentId: other })) === undefined &&
        (await options.work.reassign(work.id, work.agentId, other))
      ) {
        await options.events.publish({
          type: "issue.assigned",
          version: 1,
          floorId: work.floorId,
          issue: work.issue,
          agentId: other,
        });
        return undefined;
      }
    }
  };

  const check = async (work: WorkItem): Promise<"start" | "wait"> => {
    if ((await workHours.heldUntil(work)) !== undefined) {
      return "wait";
    }
    if (
      work.stage !== "needs-work" ||
      !(await options.headroomCheck()) ||
      (await headroom.underWay(work)) ||
      (await letPast(work))
    ) {
      return "start";
    }
    const lacks = await lacking(work);
    if (lacks === undefined) {
      return "start";
    }
    await hold(work, lacks);
    return "wait";
  };

  const startIssue = async (issue: IssueKey): Promise<void> => {
    const at = now();
    await store.addStartAnyway(
      { floorId: issue.floorId, past: "headroom", issue: issue.issue },
      at,
    );
    if ((await workHours.opensAt(issue.floorId)) !== undefined) {
      await store.addStartAnyway(
        { floorId: issue.floorId, past: "work_hours", issue: issue.issue },
        at,
      );
    }
    options.wake();
  };

  /** The issue a headroom Notice is about, while it still waits. */
  const issueOf =
    (act: (waiting: WaitingIssue) => Promise<void>): NoticeActionHandler =>
    async (notice) => {
      const waiting = (await store.waits()).find(
        ({ noticeId }) => noticeId === notice.id,
      );
      // Started since: there is nothing left to do.
      if (waiting !== undefined) {
        await act(waiting);
      }
    };

  const unregister = [
    notices.registerAction(headroomActions.startAnyway, issueOf(startIssue)),
    notices.registerAction(
      headroomActions.raiseCap,
      issueOf(async ({ floorId, issue, wait }) => {
        if (wait.lacks === "tokens") {
          await options.raiseCap(
            { floorId, issue, agentId: wait.agentId },
            wait.period,
            wait.estimate,
          );
        }
        options.wake();
      }),
    ),
  ];

  // An issue's "Start anyway" goes as it is merged, a Batch's as it ends.
  let previous: Promise<unknown> = Promise.resolve();
  const unsubscribe = options.events.subscribe(({ event }) => {
    if (
      event.type !== "pull_request.merged" &&
      event.type !== "batch.finished"
    ) {
      return;
    }
    previous = previous
      .then(async () => {
        if (event.type === "batch.finished") {
          await store.removeStartAnyway({
            floorId: event.floorId,
            past: "work_hours",
            batchId: event.batchId,
          });
        } else if (event.issue !== undefined) {
          await store.removeStartAnyway({
            floorId: event.floorId,
            past: "work_hours",
            issue: event.issue,
          });
        }
      })
      .catch(report);
  });

  return {
    pass: () => ({
      check,
      async started(work) {
        if (work.stage !== "needs-work") {
          return;
        }
        // Let past once: the next time, it is checked as any other.
        if (await letPast(work)) {
          await store.removeStartAnyway({
            floorId: work.floorId,
            past: "headroom",
            issue: work.issue,
          });
        }
        const waiting = await waitOf(work);
        if (waiting !== undefined) {
          await forget(waiting);
        }
      },
      async end() {
        const waits = await store.waits();
        if (waits.length === 0) {
          return;
        }
        const queued = (await options.work.active()).filter(
          ({ stage, status }) => stage === "needs-work" && status === "queued",
        );
        for (const waiting of waits) {
          if (!queued.some((item) => same(item, waiting))) {
            await store.removeStartAnyway({
              floorId: waiting.floorId,
              past: "headroom",
              issue: waiting.issue,
            });
            await forget(waiting);
          }
        }
      },
    }),

    waiting: () => store.waits(),

    startIssue,

    async startBatch(floorId, batchId) {
      await store.addStartAnyway(
        { floorId, past: "work_hours", batchId },
        now(),
      );
      options.wake();
    },

    async idle() {
      await previous;
    },

    stop() {
      unsubscribe();
      for (const remove of unregister) {
        remove();
      }
    },
  };
}
