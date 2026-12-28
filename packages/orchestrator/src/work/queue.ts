import type { EventBus } from "@ai-office/events";
import {
  defaultIssuePriority,
  sandboxStages,
  type IssuePriority,
  type IssueSize,
  type PipelineStage,
  type Role,
} from "@ai-office/shared";

import type { AgentStore } from "../agents/store.ts";
import type { IntakeQueue, QueuedWork } from "../intake/intake.ts";
import {
  chooseAgent,
  rebalance,
  roleOfWork,
  sandboxStageAt,
  takesWork,
} from "../manager/dispatch.ts";
import {
  queuedStages,
  type WorkItem,
  type WorkOutcome,
  type WorkQueueStore,
} from "./store.ts";

// The work queue (PRD FR-22): work at a sandbox stage runs in a sandbox,
// and no more sandboxes run at once than the office-wide limit (3 by
// default, read afresh each time), nor on one Floor than its own lower
// limit, when it has one (read afresh too). Work beyond them waits, and
// starts by its Floor's priority, then its issue's (from the Manager's
// triage, FR-23), then oldest first, as sandboxes free up. Each piece of it
// is queued for an Agent by the Manager's dispatch (FR-23,
// `manager/dispatch.ts`), which balances work across the Agents of a Role
// and moves waiting work to an Agent that is free, keeping an issue's work
// in the work Role its triage chose; each assignment is an
// `issue.assigned` event. An Agent works one at a time; how many wait for
// each Agent is emitted for the Office (its desk's pile of tickets, FR-62).
// A review round (FR-20, FR-27) is queued too, so it survives a restart,
// but uses no sandbox: it is the Floor's required reviewers' work, for no
// one Agent, and starts whatever the limits. The Manager's watchdog may
// queue work for an Agent it names, and stop running work that has
// stalled, to queue it again (for another Agent) or end it.
//
// The Agent the Owner chose for an issue, its Assigned Agent, keeps its work
// (Issues page PRD, FR-806): it is queued for that Agent whatever the Plan,
// the dispatch rules or the watchdog say, and waits for it, through a
// restart too, while another is free.
//
// The Owner's work comes first (Steering work in flight PRD, FR-175,
// FR-176): work on an issue of a Batch a Recurring Goal's run proposed is
// scheduled work, read as it is queued, even once the Owner approved its
// Plan. The next free sandbox or Agent goes to the Owner's work before
// scheduled work, and the order above holds within each. Nothing running
// is stopped for it.
//
// Each flow queues the next stage's work as it moves an issue on, which may
// be the stage of work still running: a review round can send an issue back
// to its coder before the coder's own work has ended. That work is queued
// once the running work ends. (After a restart there is nothing to add:
// the running work is queued again, and finds the issue at its stage.)

export interface WorkQueue extends IntakeQueue {
  /**
   * Queues work for an Agent, unless the issue is already queued at that
   * stage; resolves once the search for work to start that it set off is
   * done.
   */
  enqueue(work: QueuedWork): Promise<void>;
  /** Puts work interrupted by a restart back in the queue, then starts work. */
  start(): Promise<void>;
  /** Stops starting work and cancels what is running, waiting for it to end. */
  stop(): Promise<void>;
  /**
   * Looks for work to start now: a limit, an Agent or a Floor's priority
   * may have changed.
   */
  wake(): void;
  /** Resolves when no work is starting or running. */
  idle(): Promise<void>;
  /**
   * Stops running work, as the Manager's watchdog does (FR-23), and
   * resolves once it has ended. With `requeue` the work goes back in the
   * queue, for `agentId` when given (another Agent of its Role); without,
   * it ends as cancelled. False when the work is not running here.
   */
  interrupt(
    id: number,
    options?: { readonly requeue?: boolean; readonly agentId?: string },
  ): Promise<boolean>;
}

/**
 * Does a piece of work: runs its sandbox until it ends or `signal` aborts.
 * `requeued` puts it back in the queue, such as when its Agent was paused
 * at a Token Cap: it starts again once the Agent resumes.
 */
export type ExecuteWork = (
  work: WorkItem,
  signal: AbortSignal,
) => Promise<Exclude<WorkOutcome, "cancelled"> | "requeued">;

/**
 * Does each piece of work by its stage's flow, or by its Role's when it
 * names one (a designer's at `needs-qa`); fails work without one.
 */
export const executeByStage =
  (
    flows: Partial<Record<PipelineStage, ExecuteWork>>,
    roleFlows: Partial<Record<Role, ExecuteWork>> = {},
  ): ExecuteWork =>
  (work, signal) =>
    (work.role === undefined ? flows[work.stage] : roleFlows[work.role])?.(
      work,
      signal,
    ) ?? Promise.resolve("failed");

/**
 * What holds queued work that could otherwise start (Capacity and forecasts
 * PRD): Work Hours and the Headroom Check. One is made for each search for
 * work to start.
 */
export interface WorkGatePass {
  /** Whether this work may start now, or waits while later work may. */
  check(work: WorkItem): Promise<"start" | "wait">;
  /** Told as work that passed starts. */
  started(work: WorkItem): Promise<void>;
  /** Told once the search is over. */
  end(): Promise<void>;
}

export interface WorkQueueOptions {
  readonly store: WorkQueueStore;
  readonly agents: AgentStore;
  readonly events: EventBus;
  /** The office-wide limit on running sandboxes, read before each start. */
  readonly limit: () => Promise<number>;
  /** Does the work. Without it, work is queued but nothing starts. */
  readonly execute?: ExecuteWork;
  /**
   * The Agents paused at a Token Cap (FR-33): no work starts for them, and
   * new work goes to another Agent in the Role if there is one.
   */
  readonly pausedAgents?: () => readonly string[];
  /**
   * The Floors where the Owner stopped everything: no work starts there
   * until they continue.
   */
  readonly stoppedFloors?: () => readonly string[];
  /**
   * Holds work that must wait though an Agent and a sandbox are free;
   * nothing is held without it.
   */
  readonly gate?: () => WorkGatePass;
  /**
   * An issue's priority, from the Manager's triage (FR-23), read as its
   * work is queued; normal without it.
   */
  readonly issuePriority?: (
    floorId: string,
    issue: number,
  ) => Promise<IssuePriority>;
  /**
   * Whether an issue's work is scheduled work (Steering work in flight
   * PRD, FR-175), read as its work is queued: the Owner's without it.
   */
  readonly scheduledIssue?: (
    floorId: string,
    issue: number,
  ) => Promise<boolean>;
  /**
   * Whether an issue's work goes to the front of its Floor's queue (Merge
   * Watch PRD, FR-213), read as its work is queued: none without it.
   */
  readonly frontIssue?: (floorId: string, issue: number) => Promise<boolean>;
  /**
   * The work Role chosen for an issue by the Manager's triage (FR-23), if
   * any: its work-Stage work goes only to Agents in that Role.
   */
  readonly issueRole?: (
    floorId: string,
    issue: number,
  ) => Promise<string | null>;
  /**
   * An issue's Size, from the Manager's triage (Scorecards PRD, FR-133):
   * its work at every Stage goes only to Agents that take it, when any
   * of those it may go to does.
   */
  readonly issueSize?: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /**
   * The Agent the Owner chose for a piece of work, its Assigned Agent
   * (Issues page PRD, FR-806), if any: the work is that Agent's, and waits
   * while the Agent cannot take it, whoever else is free. Read as work is
   * queued and each time work is looked for.
   */
  readonly assignedAgent?: (
    work: Pick<WorkItem, "floorId" | "issue" | "stage" | "role">,
  ) => Promise<string | null>;
  /** How often to look for work that can start, besides each change. */
  readonly pollMs?: number;
  readonly now?: () => Date;
  /** Told when looking for work, or recording its end, fails. */
  readonly onError?: (error: unknown) => void;
  /**
   * Told when a piece of work has ended here (finished, failed, cancelled
   * or back in the queue), once that is recorded: an Agent leaving its
   * Floor (FR-10) may go then.
   */
  readonly onEnded?: (work: WorkItem) => void;
}

export function createWorkQueue(options: WorkQueueOptions): WorkQueue {
  const { store, events, execute } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  /** The last queue length emitted for each Agent. */
  const emitted = new Map<string, number>();
  const emitQueueLength = async (
    floorId: string,
    agentId: string | null,
  ): Promise<void> => {
    if (agentId === null) {
      return;
    }
    const queued = (await store.active()).filter(
      (item) => item.agentId === agentId && item.status === "queued",
    ).length;
    if (emitted.get(agentId) === queued) {
      return;
    }
    emitted.set(agentId, queued);
    await events.publish({
      type: "agent.queue_changed",
      version: 1,
      floorId,
      agentId,
      queued,
    });
  };

  const paused = (): readonly string[] => options.pausedAgents?.() ?? [];

  /** Records the Manager's dispatch of an issue's work to an Agent. */
  const assigned = (
    floorId: string,
    issue: number,
    agentId: string,
  ): Promise<unknown> =>
    events.publish({
      type: "issue.assigned",
      version: 1,
      floorId,
      issue,
      agentId,
    });

  /** The work Role chosen for an issue, for its work at `stage`. */
  const roleFor = async (
    floorId: string,
    issue: number,
    stage: PipelineStage,
  ): Promise<string | null> =>
    sandboxStageAt(stage) === "work"
      ? ((await options.issueRole?.(floorId, issue)) ?? null)
      : null;

  /** The Size of an issue, for its work at every Stage (FR-133). */
  const sizeFor = async (
    floorId: string,
    issue: number,
  ): Promise<IssueSize | null> =>
    (await options.issueSize?.(floorId, issue)) ?? null;

  /** The Agent the Owner chose for a piece of work; null for none. */
  const assignedTo = async (
    work: Pick<WorkItem, "floorId" | "issue" | "stage" | "role">,
  ): Promise<string | null> =>
    sandboxStageAt(work.stage) === undefined
      ? null
      : ((await options.assignedAgent?.(work)) ?? null);

  /** Whether the Agent a piece of sandbox work is for takes work now. */
  const canTake = async (item: WorkItem): Promise<boolean> => {
    if (item.agentId === null || sandboxStageAt(item.stage) === undefined) {
      return true;
    }
    const agent = (await options.agents.list(item.floorId)).find(
      ({ id }) => id === item.agentId,
    );
    return agent !== undefined && takesWork(agent);
  };

  /** Moves queued work to the Agent the Owner chose for it, if it differs. */
  const giveToAssigned = async (
    item: WorkItem,
    chosen: string,
  ): Promise<void> => {
    if (await store.reassign(item.id, item.agentId, chosen)) {
      await assigned(item.floorId, item.issue, chosen);
      await emitQueueLength(item.floorId, item.agentId);
      await emitQueueLength(item.floorId, chosen);
    }
  };

  /** The Agent the Manager dispatches new work to. */
  const assign = async (work: QueuedWork): Promise<string | null> =>
    chooseAgent(
      work.stage,
      await options.agents.list(work.floorId),
      await store.active(),
      paused(),
      roleOfWork(work) ?? (await roleFor(work.floorId, work.issue, work.stage)),
      await sizeFor(work.floorId, work.issue),
    );

  /**
   * Moves waiting work to the Agents that are free (the Manager's
   * dispatch), and gives the sandbox Agents paused in the Agent editor,
   * leaving their Floor or removed from it that have work waiting: no work
   * starts for them.
   */
  const balance = async (): Promise<string[]> => {
    let active = await store.active();
    // First, what the Owner chose an Agent for goes to that Agent.
    const chosen = new Set<number>();
    let moved = false;
    for (const item of active) {
      if (item.status !== "queued") {
        continue;
      }
      const to = await assignedTo(item);
      if (to !== null) {
        chosen.add(item.id);
        if (to !== item.agentId) {
          await giveToAssigned(item, to);
          moved = true;
        }
      }
    }
    if (moved) {
      active = await store.active();
    }
    const floorIds = new Set(
      active
        .filter(
          (item) =>
            item.status === "queued" &&
            sandboxStageAt(item.stage) !== undefined,
        )
        .map(({ floorId }) => floorId),
    );
    const disabled: string[] = [];
    for (const floorId of floorIds) {
      const agents = await options.agents.list(floorId);
      disabled.push(
        ...agents
          .filter(
            (agent) =>
              !takesWork(agent) &&
              agent.stage !== null &&
              sandboxStages.includes(agent.stage),
          )
          .map(({ id }) => id),
      );
      const onFloor = active.filter((item) => item.floorId === floorId);
      // An Agent removed from its Floor starts nothing more: its waiting
      // work moves to another once one is free.
      disabled.push(
        ...onFloor
          .filter(
            ({ status, agentId }) =>
              status === "queued" &&
              agentId !== null &&
              !agents.some(({ id }) => id === agentId),
          )
          .flatMap(({ agentId }) => (agentId === null ? [] : [agentId])),
      );
      const roles = new Map<number, string | null>();
      const sizes = new Map<number, IssueSize | null>();
      for (const item of onFloor) {
        if (item.status === "queued" && !roles.has(item.issue)) {
          roles.set(
            item.issue,
            await roleFor(floorId, item.issue, "needs-work"),
          );
          sizes.set(item.issue, await sizeFor(floorId, item.issue));
        }
      }
      const moves = rebalance(
        agents,
        onFloor,
        paused(),
        (issue) => roles.get(issue),
        (issue) => sizes.get(issue),
        ({ id }) => chosen.has(id),
      );
      for (const move of moves) {
        if (!(await store.reassign(move.id, move.from, move.to))) {
          continue;
        }
        await assigned(move.floorId, move.issue, move.to);
        await emitQueueLength(move.floorId, move.from);
        await emitQueueLength(move.floorId, move.to);
      }
    }
    return disabled;
  };

  let started = false;
  let timer: NodeJS.Timeout | undefined;
  const running = new Map<number, AbortController>();
  const executions = new Set<Promise<void>>();
  /** Each running piece of work's execution, by id. */
  const ending = new Map<number, Promise<void>>();
  /** How work the Manager's watchdog stopped goes on, by id. */
  const interruptions = new Map<
    number,
    { readonly requeue?: boolean; readonly agentId?: string }
  >();
  let pumping: Promise<void> | undefined;
  /** Whether something changed during a search, so it must search again. */
  let again = false;
  const searchAgain = (): boolean => again && started;

  /** Resolves once no search for work to start is running. */
  const searched = async (): Promise<void> => {
    while (pumping !== undefined) {
      await pumping;
    }
  };

  /** Work to queue once the running work (by id) for its stage ends. */
  const followUps = new Map<number, QueuedWork[]>();

  const enqueue = async (work: QueuedWork): Promise<void> => {
    if (!queuedStages.includes(work.stage)) {
      throw new Error(
        `Work at ${work.stage} is no Agent's to do, so it is not queued.`,
      );
    }
    const named = roleOfWork(work);
    const agentId =
      sandboxStageAt(work.stage) === undefined
        ? null
        : // The Owner's choice first, then a Plan's, then the Manager's.
          ((await assignedTo({
            floorId: work.floorId,
            issue: work.issue,
            stage: work.stage,
            ...(named === undefined ? {} : { role: named }),
          })) ??
          work.agentId ??
          (await assign(work)));
    const priority =
      (await options.issuePriority?.(work.floorId, work.issue)) ??
      defaultIssuePriority;
    const scheduled =
      (await options.scheduledIssue?.(work.floorId, work.issue)) ?? false;
    const front =
      (await options.frontIssue?.(work.floorId, work.issue)) ?? false;
    const added = await store.add(
      {
        floorId: work.floorId,
        issue: work.issue,
        stage: work.stage,
        agentId,
        // The stage's own Agents are assumed, so only a Role that works
        // its label after them (a designer's review at QA) is named.
        ...(roleOfWork(work) === undefined ? {} : { role: work.role }),
        priority,
        ...(scheduled ? { scheduled: true } : {}),
        ...(front ? { front: true } : {}),
      },
      now(),
    );
    if (added !== undefined) {
      if (added.agentId !== null) {
        await assigned(added.floorId, added.issue, added.agentId);
      }
      await emitQueueLength(added.floorId, added.agentId);
      pump();
      // Resolved once the search it started has dispatched it, so each
      // Agent's queue length is told in the order its work changed.
      await searched();
      return;
    }
    const busy = (await store.active()).find(
      (item) =>
        item.status === "running" &&
        item.floorId === work.floorId &&
        item.issue === work.issue &&
        item.stage === work.stage,
    );
    if (busy !== undefined) {
      followUps.set(busy.id, [...(followUps.get(busy.id) ?? []), work]);
    }
  };

  const launch = (item: WorkItem, work: ExecuteWork): void => {
    const controller = new AbortController();
    running.set(item.id, controller);
    const execution = (async () => {
      let outcome: WorkOutcome | "requeued";
      try {
        outcome = await work(item, controller.signal);
      } catch {
        outcome = "failed";
      }
      const interruption = interruptions.get(item.id);
      interruptions.delete(item.id);
      if (controller.signal.aborted) {
        outcome = interruption?.requeue === true ? "requeued" : "cancelled";
      }
      try {
        if (outcome === "requeued") {
          await store.requeue(item.id, now());
          const to = interruption?.agentId;
          if (
            to !== undefined &&
            to !== item.agentId &&
            (await store.reassign(item.id, item.agentId, to))
          ) {
            await assigned(item.floorId, item.issue, to);
            await emitQueueLength(item.floorId, to);
          }
          await emitQueueLength(item.floorId, item.agentId);
        } else {
          await store.end(item.id, outcome, now());
        }
      } catch (error) {
        report(error);
      }
      running.delete(item.id);
      try {
        options.onEnded?.(item);
      } catch (error) {
        report(error);
      }
      const follow = followUps.get(item.id) ?? [];
      followUps.delete(item.id);
      // Requeued or cancelled work runs again itself.
      if (outcome === "finished" || outcome === "failed") {
        for (const next of follow) {
          await enqueue(next).catch(report);
        }
      }
    })();
    executions.add(execution);
    ending.set(item.id, execution);
    void execution.finally(() => {
      executions.delete(execution);
      ending.delete(item.id);
      pump();
    });
  };

  /** Starts work while sandboxes are free; one search at a time. */
  const pump = (): void => {
    if (!started || execute === undefined) {
      return;
    }
    if (pumping !== undefined) {
      again = true;
      return;
    }
    pumping = (async () => {
      do {
        again = false;
        const disabled = await balance();
        const pass = options.gate?.();
        /** The work the gate holds, by id: passed over in this search. */
        const waiting: number[] = [];
        for (;;) {
          const limit = await options.limit();
          const held = [...paused(), ...disabled];
          const stopped = options.stoppedFloors?.() ?? [];
          let only: number | undefined;
          if (pass !== undefined) {
            const next = await store.peekNext(limit, held, stopped, {
              skip: waiting,
            });
            if (next === undefined) {
              break;
            }
            const answer = await pass.check(next);
            if (answer !== "start") {
              waiting.push(next.id);
              continue;
            }
            only = next.id;
          }
          const item = await store.claimNext(
            limit,
            now(),
            held,
            stopped,
            only === undefined ? { skip: waiting } : { only },
          );
          if (item === undefined) {
            if (only === undefined) {
              break;
            }
            // It may no longer start, as when its Agent was paused since:
            // look again, and give up on it when that finds it once more.
            waiting.push(only);
            continue;
          }
          // An Agent paused while the claim looked may hold what it found,
          // work queued since among it: a review round its Floor's newly
          // paused reviewer must do. Put it back, and look again.
          if (paused().some((id) => !held.includes(id))) {
            await store.unclaim(item.id);
            continue;
          }
          // The Owner chose another Agent while the claim looked: it is
          // that Agent's, and the next search starts it.
          const chosen = await assignedTo(item);
          if (chosen !== null && chosen !== item.agentId) {
            await store.unclaim(item.id);
            await giveToAssigned(item, chosen);
            waiting.push(item.id);
            again = true;
            continue;
          }
          // Queued since this search looked at the teams, for an Agent who
          // is paused, leaving or gone: it waits for the next.
          if (!(await canTake(item))) {
            await store.unclaim(item.id);
            waiting.push(item.id);
            continue;
          }
          await pass?.started(item);
          launch(item, execute);
          await emitQueueLength(item.floorId, item.agentId);
        }
        await pass?.end();
      } while (searchAgain());
    })()
      .catch(report)
      .finally(() => {
        pumping = undefined;
        // Asked to look again after the search's last check: look now.
        if (searchAgain()) {
          pump();
        }
      });
  };

  const schedule = (): void => {
    clearTimeout(timer);
    if (started) {
      timer = setTimeout(() => {
        pump();
        schedule();
      }, options.pollMs ?? 30_000);
    }
  };

  return {
    enqueue,

    async start() {
      if (started) {
        return;
      }
      await store.requeueRunning();
      started = true;
      schedule();
      pump();
    },

    async stop() {
      started = false;
      clearTimeout(timer);
      await pumping;
      for (const controller of running.values()) {
        controller.abort(new Error("AI Office is stopping."));
      }
      await Promise.all(executions);
    },

    wake: pump,

    async idle() {
      while (pumping !== undefined || executions.size > 0) {
        await Promise.all([pumping, ...executions]);
      }
    },

    async interrupt(id, how = {}) {
      const controller = running.get(id);
      const execution = ending.get(id);
      if (controller === undefined || execution === undefined) {
        return false;
      }
      interruptions.set(id, how);
      controller.abort(new Error("The Manager interrupted this work."));
      await execution;
      return true;
    },
  };
}
