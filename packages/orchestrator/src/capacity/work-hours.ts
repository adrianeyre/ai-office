import {
  nextOpening,
  type PipelineStage,
  type WorkHours,
} from "@ai-office/shared";

import type { FloorStore } from "../floors/store.ts";
import type { IssueKey } from "../work/store.ts";
import type { CapacityStore } from "./store.ts";

// Work Hours (Capacity and forecasts PRD, FR-236 to FR-239): outside a
// Floor's hours no Stage's work starts there, and scheduled runs wait for
// the next opening. What is running finishes. The Merge Policy's gate only
// asks GitHub, so it is no Agent's work and carries on, as do chats, triage
// and Merge Watch, which are not in the work queue. "Start anyway" carries
// one issue, or one Batch's issues, through every Stage to their end.

export interface WorkHoursService {
  /**
   * When work next starts on a Floor from `at` (now when absent); undefined
   * when it may start then.
   */
  opensAt(floorId: string, at?: Date): Promise<Date | undefined>;
  /** A Floor's Work Hours now, asked of any time: as `opensAt`, at once. */
  openings(floorId: string): Promise<(at: Date) => Date | undefined>;
  /**
   * When this work may start; undefined when it may now: within its
   * Floor's hours, or because the Owner started its issue or Batch anyway.
   */
  heldUntil(
    work: IssueKey & { readonly stage: PipelineStage },
  ): Promise<Date | undefined>;
  /** Whether the Owner started an issue, or its Batch, anyway. */
  startedAnyway(issue: IssueKey): Promise<boolean>;
}

export interface WorkHoursOptions {
  readonly floors: Pick<FloorStore, "get">;
  readonly store: Pick<CapacityStore, "startedAnyway">;
  /** The Office's time zone, the Owner's. */
  readonly timeZone: () => Promise<string>;
  /** The Batch in progress an issue is in, if any. */
  readonly batchOf?: (issue: IssueKey) => Promise<number | undefined>;
  readonly now?: () => Date;
}

export function createWorkHours(options: WorkHoursOptions): WorkHoursService {
  const now = options.now ?? (() => new Date());

  const openings = async (
    floorId: string,
  ): Promise<(at: Date) => Date | undefined> => {
    const hours: WorkHours =
      (await options.floors.get(floorId))?.workHours ?? null;
    if (hours === null) {
      return () => undefined;
    }
    const timeZone = await options.timeZone();
    return (at) => nextOpening(hours, at, timeZone);
  };

  const opensAt = async (
    floorId: string,
    at = now(),
  ): Promise<Date | undefined> => (await openings(floorId))(at);

  const startedAnyway = async (key: IssueKey): Promise<boolean> => {
    const started = (await options.store.startedAnyway()).filter(
      (each) => each.floorId === key.floorId && each.past === "work_hours",
    );
    if (started.some((each) => "issue" in each && each.issue === key.issue)) {
      return true;
    }
    if (!started.some((each) => "batchId" in each)) {
      return false;
    }
    const batchId = await options.batchOf?.(key);
    return (
      batchId !== undefined &&
      started.some((each) => "batchId" in each && each.batchId === batchId)
    );
  };

  return {
    opensAt,
    openings,
    startedAnyway,
    async heldUntil(work) {
      if (work.stage === "ready-to-merge") {
        return undefined;
      }
      const opens = await opensAt(work.floorId);
      return opens === undefined || (await startedAnyway(work))
        ? undefined
        : opens;
    },
  };
}
