import { headroomWaits, startAnyway, type Database } from "@ai-office/db";
import { headroomWaitSchema, type HeadroomWait } from "@ai-office/shared";
import { and, asc, eq, isNull } from "drizzle-orm";

import type { IssueKey } from "../work/store.ts";

// What holds work back and what the Owner let through (Capacity and
// forecasts PRD, FR-233, FR-234, FR-238): the `headroom_waits` and
// `start_anyway` tables, or memory for tests.

/** An issue the Headroom Check holds, since when, and its Notice. */
export interface WaitingIssue extends IssueKey {
  readonly since: Date;
  readonly wait: HeadroomWait;
  /** The Notice that tells the Owner; null until it is raised. */
  readonly noticeId: string | null;
}

/** What the Owner started anyway: past what, and for an issue or a Batch. */
export type StartedAnyway =
  | {
      readonly floorId: string;
      readonly past: "headroom" | "work_hours";
      readonly issue: number;
    }
  | {
      readonly floorId: string;
      readonly past: "work_hours";
      readonly batchId: number;
    };

export interface CapacityStore {
  /** The issues the Headroom Check holds, the longest first. */
  waits(): Promise<WaitingIssue[]>;
  /** Records that an issue waits, in place of what it waited for. */
  putWait(waiting: WaitingIssue): Promise<void>;
  removeWait(issue: IssueKey): Promise<void>;
  /** Everything the Owner started anyway that has not ended. */
  startedAnyway(): Promise<StartedAnyway[]>;
  addStartAnyway(started: StartedAnyway, at: Date): Promise<void>;
  removeStartAnyway(started: StartedAnyway): Promise<void>;
}

const sameStart = (a: StartedAnyway, b: StartedAnyway): boolean =>
  a.floorId === b.floorId &&
  a.past === b.past &&
  ("issue" in a
    ? "issue" in b && a.issue === b.issue
    : "batchId" in b && a.batchId === b.batchId);

/** Keeps them in memory: for tests. */
export function memoryCapacityStore(): CapacityStore {
  const waiting = new Map<string, WaitingIssue>();
  const keyOf = ({ floorId, issue }: IssueKey) => `${floorId}#${String(issue)}`;
  let started: StartedAnyway[] = [];
  return {
    waits: () =>
      Promise.resolve(
        [...waiting.values()].sort(
          (a, b) => a.since.getTime() - b.since.getTime(),
        ),
      ),
    putWait(wait) {
      waiting.set(keyOf(wait), { ...wait });
      return Promise.resolve();
    },
    removeWait(issue) {
      waiting.delete(keyOf(issue));
      return Promise.resolve();
    },
    startedAnyway: () => Promise.resolve([...started]),
    addStartAnyway(each) {
      if (!started.some((other) => sameStart(other, each))) {
        started.push(each);
      }
      return Promise.resolve();
    },
    removeStartAnyway(each) {
      started = started.filter((other) => !sameStart(other, each));
      return Promise.resolve();
    },
  };
}

/** Keeps them in the `headroom_waits` and `start_anyway` tables. */
export function databaseCapacityStore(db: Database): CapacityStore {
  return {
    async waits() {
      const rows = await db
        .select()
        .from(headroomWaits)
        .orderBy(asc(headroomWaits.since));
      return rows.flatMap((row) => {
        const wait = headroomWaitSchema.safeParse(row.wait);
        return wait.success ? [{ ...row, wait: wait.data }] : [];
      });
    },
    async putWait({ floorId, issue, since, wait, noticeId }) {
      await db
        .insert(headroomWaits)
        .values({ floorId, issue, since, wait, noticeId })
        .onConflictDoUpdate({
          target: [headroomWaits.floorId, headroomWaits.issue],
          set: { since, wait, noticeId },
        });
    },
    async removeWait({ floorId, issue }) {
      await db
        .delete(headroomWaits)
        .where(
          and(
            eq(headroomWaits.floorId, floorId),
            eq(headroomWaits.issue, issue),
          ),
        );
    },
    async startedAnyway() {
      const rows = await db
        .select()
        .from(startAnyway)
        .orderBy(asc(startAnyway.id));
      return rows.flatMap(
        ({ floorId, past, issue, batchId }): StartedAnyway[] =>
          issue !== null
            ? [
                {
                  floorId,
                  past:
                    past === "headroom"
                      ? ("headroom" as const)
                      : ("work_hours" as const),
                  issue,
                },
              ]
            : batchId !== null
              ? [{ floorId, past: "work_hours" as const, batchId }]
              : [],
      );
    },
    async addStartAnyway(started, at) {
      await db
        .insert(startAnyway)
        .values({ ...started, createdAt: at })
        .onConflictDoNothing();
    },
    async removeStartAnyway(started) {
      await db
        .delete(startAnyway)
        .where(
          and(
            eq(startAnyway.floorId, started.floorId),
            eq(startAnyway.past, started.past),
            "issue" in started
              ? eq(startAnyway.issue, started.issue)
              : and(
                  isNull(startAnyway.issue),
                  eq(startAnyway.batchId, started.batchId),
                ),
          ),
        );
    },
  };
}
