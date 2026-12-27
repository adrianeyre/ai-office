import {
  runnerCodes,
  runnerLeases,
  runners,
  type Database,
} from "@ai-office/db";
import type { RunnerStage } from "@ai-office/shared";
import { and, asc, count, eq, gt, isNull, lte } from "drizzle-orm";

// Where Runners are kept (Remote sandbox runners PRD, FR-674 to FR-685):
// `runners`, `runner_codes` and `runner_leases`, or memory for tests. Keys
// and codes are kept only as hashes.

export interface RunnerRecord {
  readonly id: string;
  readonly name: string;
  readonly keyHash: string;
  readonly capacity: number;
  readonly enrolledAt: Date;
  readonly lastSeenAt: Date | null;
  /** Whether it should be connected: until it is lost or says it stops. */
  readonly online: boolean;
}

export interface RunnerCodeRecord {
  readonly codeHash: string;
  readonly name: string;
  readonly capacity: number;
  readonly expiresAt: Date;
}

export type LeaseOutcome = "finished" | "lost" | "removed" | "stopped";

/** What a Runner holds: one sandbox's work. */
export interface NewLease {
  readonly runnerId: string;
  readonly floorId: string;
  readonly issue: number;
  readonly agentId: string;
  readonly stage: RunnerStage;
  readonly startedAt: Date;
}

export interface RunnerStore {
  /** Keeps a code; false when `most` are waiting to be used already. */
  addCode(code: RunnerCodeRecord, most: number, now: Date): Promise<boolean>;
  /** Uses a code up: it is given once, and never after it expired. */
  takeCode(codeHash: string, now: Date): Promise<RunnerCodeRecord | undefined>;
  /** False when another has the name. */
  add(runner: RunnerRecord): Promise<boolean>;
  list(): Promise<RunnerRecord[]>;
  byKey(keyHash: string): Promise<RunnerRecord | undefined>;
  change(
    id: string,
    changes: Partial<Pick<RunnerRecord, "capacity" | "lastSeenAt" | "online">>,
  ): Promise<RunnerRecord | undefined>;
  /** Deletes it, and its key with it; whether it was there. */
  remove(id: string): Promise<boolean>;
  /** The new lease's number: higher than every one before it. */
  startLease(lease: NewLease): Promise<number>;
  /** Ends a lease; false when it had ended, or its Runner is gone. */
  endLease(number: number, outcome: LeaseOutcome, at: Date): Promise<boolean>;
  /** Ends every lease an AI Office before this one left running. */
  endAllLeases(at: Date): Promise<void>;
}

/** Keeps them in memory: for tests. */
export function memoryRunnerStore(): RunnerStore {
  let kept: RunnerRecord[] = [];
  let codes: RunnerCodeRecord[] = [];
  const leases = new Map<number, NewLease & { ended?: LeaseOutcome }>();
  let last = 0;
  return {
    addCode(code, most, now) {
      codes = codes.filter(({ expiresAt }) => expiresAt > now);
      if (codes.length >= most) {
        return Promise.resolve(false);
      }
      codes.push(code);
      return Promise.resolve(true);
    },
    takeCode(codeHash, now) {
      const found = codes.find((code) => code.codeHash === codeHash);
      codes = codes.filter((code) => code !== found);
      return Promise.resolve(
        found !== undefined && found.expiresAt > now ? found : undefined,
      );
    },
    add(runner) {
      if (kept.some(({ name }) => name === runner.name)) {
        return Promise.resolve(false);
      }
      kept.push(runner);
      return Promise.resolve(true);
    },
    list: () => Promise.resolve([...kept]),
    byKey: (keyHash) =>
      Promise.resolve(kept.find((runner) => runner.keyHash === keyHash)),
    change(id, changes) {
      kept = kept.map((runner) =>
        runner.id === id ? { ...runner, ...changes } : runner,
      );
      return Promise.resolve(kept.find((runner) => runner.id === id));
    },
    remove(id) {
      const before = kept.length;
      kept = kept.filter((runner) => runner.id !== id);
      return Promise.resolve(kept.length < before);
    },
    startLease(lease) {
      last += 1;
      leases.set(last, lease);
      return Promise.resolve(last);
    },
    endLease(number, outcome) {
      const lease = leases.get(number);
      if (lease === undefined || lease.ended !== undefined) {
        return Promise.resolve(false);
      }
      leases.set(number, { ...lease, ended: outcome });
      return Promise.resolve(true);
    },
    endAllLeases() {
      for (const [number, lease] of leases) {
        leases.set(number, { ...lease, ended: lease.ended ?? "stopped" });
      }
      return Promise.resolve();
    },
  };
}

/** Keeps them in the database. */
export function databaseRunnerStore(db: Database): RunnerStore {
  return {
    async addCode(code, most, now) {
      return db.transaction(async (tx) => {
        await tx.delete(runnerCodes).where(lte(runnerCodes.expiresAt, now));
        const [waiting] = await tx.select({ codes: count() }).from(runnerCodes);
        if ((waiting?.codes ?? 0) >= most) {
          return false;
        }
        await tx.insert(runnerCodes).values(code);
        return true;
      });
    },
    async takeCode(codeHash, now) {
      // One statement, so that of two asking at once only one gets it.
      const [row] = await db
        .delete(runnerCodes)
        .where(
          and(
            eq(runnerCodes.codeHash, codeHash),
            gt(runnerCodes.expiresAt, now),
          ),
        )
        .returning();
      return row;
    },
    async add(runner) {
      const added = await db
        .insert(runners)
        .values(runner)
        .onConflictDoNothing({ target: runners.name })
        .returning({ id: runners.id });
      return added.length > 0;
    },
    list: () => db.select().from(runners).orderBy(asc(runners.enrolledAt)),
    async byKey(keyHash) {
      const [row] = await db
        .select()
        .from(runners)
        .where(eq(runners.keyHash, keyHash));
      return row;
    },
    async change(id, changes) {
      const [row] = await db
        .update(runners)
        .set(changes)
        .where(eq(runners.id, id))
        .returning();
      return row;
    },
    async remove(id) {
      const removed = await db
        .delete(runners)
        .where(eq(runners.id, id))
        .returning({ id: runners.id });
      return removed.length > 0;
    },
    async startLease(lease) {
      const [row] = await db
        .insert(runnerLeases)
        .values(lease)
        .returning({ number: runnerLeases.number });
      if (row === undefined) {
        throw new Error("The lease was not kept.");
      }
      return row.number;
    },
    async endLease(number, outcome, at) {
      const ended = await db
        .update(runnerLeases)
        .set({ outcome, endedAt: at })
        .where(
          and(eq(runnerLeases.number, number), isNull(runnerLeases.endedAt)),
        )
        .returning({ number: runnerLeases.number });
      return ended.length > 0;
    },
    async endAllLeases(at) {
      await db
        .update(runnerLeases)
        .set({ outcome: "stopped", endedAt: at })
        .where(isNull(runnerLeases.endedAt));
    },
  };
}
