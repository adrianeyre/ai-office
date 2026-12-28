import type { EventBus } from "@ai-office/events";
import type { HeldWork, TokenUsageRow } from "@ai-office/shared";

import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { BatchStore } from "../batches/store.ts";
import { raiseCapInForce } from "../caps/enforcement.ts";
import type { TokenCapService } from "../caps/token-caps.ts";
import type { FloorStore } from "../floors/store.ts";
import { chooseAgent } from "../manager/dispatch.ts";
import type { Triage } from "../manager/triage.ts";
import type { Notices } from "../notices/notices.ts";
import type { ScorecardStore } from "../scorecard/store.ts";
import type { IssueKey, WorkItem, WorkQueueStore } from "../work/store.ts";
import { createEstimates, type Estimates } from "./estimates.ts";
import { createCapacityGate, type CapacityGate } from "./gate.ts";
import {
  createForecasts,
  type Forecasts,
  type ForecastsOptions,
} from "./forecast.ts";
import { createHeadroom, type AgentAvailability } from "./headroom.ts";
import type { CapacityStore } from "./store.ts";
import { createWorkHours, type WorkHoursService } from "./work-hours.ts";

// Capacity (Capacity and forecasts PRD, §6.1 to §6.4) as the server puts it
// together: estimates from finished issues, the Headroom Check, Work Hours,
// the gate the work queue asks before it starts anything, and Forecasts.

export interface Capacity {
  readonly estimates: Estimates;
  readonly workHours: WorkHoursService;
  readonly gate: CapacityGate;
  /** How long a Batch takes, and how many tokens (§6.4). */
  readonly forecasts: Forecasts;
  /** What holds each queued piece of work, by its id. */
  held(items: readonly WorkItem[]): Promise<Map<number, HeldWork>>;
  /** When a Floor's Work Hours next open; undefined while they are open. */
  opening(
    floorId: string,
  ): Promise<{ readonly at: string; readonly timeZone: string } | undefined>;
}

export interface CapacityOptions {
  readonly store: CapacityStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: AgentStore;
  readonly work: Pick<WorkQueueStore, "active" | "reassign" | "workTimes">;
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly batches?: Pick<BatchStore, "list">;
  /** An issue's Size and its work Role, from its triage. */
  readonly triage: Pick<Triage, "size" | "role">;
  readonly caps: Pick<TokenCapService, "capUse" | "issueCaps" | "setIssueCaps">;
  /** The AI Gateway's request history, as Token Caps read it. */
  readonly usage: (from: Date, to: Date) => Promise<TokenUsageRow[]>;
  /** Whether an AI Account can serve the Agent's Model now. */
  readonly available: (agent: AgentRecord) => Promise<AgentAvailability>;
  /** Whether the Headroom Check is on (FR-235). */
  readonly headroomCheck: () => Promise<boolean>;
  /** The Office's time zone, the Owner's. */
  readonly timeZone: () => Promise<string>;
  /** The office-wide limit on sandboxes at once, for a Forecast. */
  readonly sandboxes: () => Promise<number>;
  /** The Sizes of a Floor's issues filed from Specs, before their triage. */
  readonly specSizes?: ForecastsOptions["specSizes"];
  /** The Agents paused at a cap, for which no work starts. */
  readonly pausedAgents?: () => readonly string[];
  /**
   * The Agent the Owner chose for a piece of work, if any (Issues page PRD,
   * FR-806): the Headroom Check never gives it to another.
   */
  readonly assignedAgent?: (work: WorkItem) => Promise<string | null>;
  readonly notices: Notices;
  readonly events: EventBus;
  /** Looks for work to start. */
  readonly wake: () => void;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

/** The Batches read to find the one an issue is in. */
const batchesRead = 100;

export function createCapacity(options: CapacityOptions): Capacity {
  const { store, floors, agents, work, triage, caps, events } = options;
  const clock = options.now === undefined ? {} : { now: options.now };
  const estimates = createEstimates({
    scorecards: options.scorecards,
    work,
    usage: options.usage,
    ...clock,
  });
  const workHours = createWorkHours({
    floors,
    store,
    timeZone: options.timeZone,
    batchOf: async ({ floorId, issue }) =>
      (await options.batches?.list(floorId, batchesRead))?.find(
        ({ status, issues }) =>
          status === "in_progress" && issues.includes(issue),
      )?.id,
    ...clock,
  });
  const headroom = createHeadroom({
    floors,
    agents,
    caps,
    work,
    estimates,
    sizeOf: (floorId, issue) => triage.size(floorId, issue),
    usage: options.usage,
    available: options.available,
    ...clock,
  });
  const forecasts = createForecasts({
    estimates,
    floors,
    agents,
    work,
    scorecards: options.scorecards,
    events,
    caps,
    workHours,
    sizeOf: (floorId, issue) => triage.size(floorId, issue),
    roleOf: (floorId, issue) => triage.role(floorId, issue),
    ...(options.specSizes === undefined
      ? {}
      : { specSizes: options.specSizes }),
    sandboxes: options.sandboxes,
    ...clock,
  });
  const issueUrl = async ({
    floorId,
    issue,
  }: IssueKey): Promise<string | undefined> => {
    const repository = (await floors.get(floorId))?.repository;
    return repository === undefined
      ? undefined
      : `https://github.com/${repository}/issues/${String(issue)}`;
  };
  const gate = createCapacityGate({
    store,
    work,
    workHours,
    headroom,
    headroomCheck: options.headroomCheck,
    async otherAgent(item, besides) {
      if (((await options.assignedAgent?.(item)) ?? null) !== null) {
        return null;
      }
      const { floorId, issue, stage } = item;
      const active = await work.active();
      // Only one with nothing to do: work never queues behind another's.
      const taken = [
        ...besides,
        ...(options.pausedAgents?.() ?? []),
        ...active.flatMap(({ agentId }) => (agentId === null ? [] : [agentId])),
      ];
      const other = chooseAgent(
        stage,
        await agents.list(floorId),
        active,
        taken,
        await triage.role(floorId, issue),
        await triage.size(floorId, issue),
      );
      return other === null || taken.includes(other) ? null : other;
    },
    notices: options.notices,
    events,
    async raiseCap(subject, period, room) {
      const use = (await caps.capUse(subject))[period];
      await raiseCapInForce(
        { caps, agents, events },
        { ...subject, period },
        use.level,
        // Twice over, or what is used and what the issue may need.
        Math.min(
          Math.max(use.cap * 2, use.used + room),
          Number.MAX_SAFE_INTEGER,
        ),
      );
    },
    issueUrl,
    timeZone: options.timeZone,
    wake: options.wake,
    ...clock,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  return {
    estimates,
    workHours,
    gate,
    forecasts,
    async held(items) {
      const queued = items.filter(({ status }) => status === "queued");
      const held = new Map<number, HeldWork>();
      if (queued.length === 0) {
        return held;
      }
      const waits = await store.waits();
      const timeZone = await options.timeZone();
      for (const item of queued) {
        const opens = await workHours.heldUntil(item);
        const waiting = waits.find(
          ({ floorId, issue }) =>
            floorId === item.floorId && issue === item.issue,
        );
        if (opens !== undefined) {
          held.set(item.id, {
            by: "work_hours",
            opens: opens.toISOString(),
            timeZone,
          });
        } else if (waiting !== undefined && item.stage === "needs-work") {
          held.set(item.id, { by: "headroom", wait: waiting.wait });
        }
      }
      return held;
    },
    async opening(floorId) {
      const opens = await workHours.opensAt(floorId);
      return opens === undefined
        ? undefined
        : { at: opens.toISOString(), timeZone: await options.timeZone() };
    },
  };
}
