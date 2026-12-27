import { managerNextSteps, managerStarts, type Database } from "@ai-office/db";
import {
  nextStepIds,
  startingChoices,
  type NextStepId,
  type StartingChoice,
} from "@ai-office/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

// What the Manager Screen keeps (its PRD, FR-490, FR-494): each start, by
// the id made as its summary was shown, so pressing Start twice starts one
// piece of work; and the Next Step chosen on each message, so older messages
// show what was chosen. The `manager_starts` and `manager_next_steps`
// tables, or memory for tests.

export interface StartRecord {
  readonly id: string;
  readonly floorId: string;
  readonly choice: StartingChoice;
  /** The typed command that does exactly the same; null for none. */
  readonly command: string | null;
  /** The Owner's message it is kept as; null until it is. */
  readonly messageId: number | null;
  readonly createdAt: Date;
}

export interface ChosenStep {
  readonly messageId: number;
  readonly step: NextStepId;
  readonly label: string;
  readonly command: string | null;
  readonly chosenAt: Date;
}

/**
 * How long a start may be without its message before its id can be claimed
 * again: AI Office stopped between the two, so nothing was started.
 */
export const staleClaimMs = 60_000;

export interface ManagerScreenStore {
  /**
   * Claims a start's id: false when it was claimed already, unless that
   * claim is stale (`staleClaimMs`).
   */
  claim(start: Omit<StartRecord, "messageId">): Promise<boolean>;
  start(id: string): Promise<StartRecord | undefined>;
  /** Keeps the message a start is kept as. */
  started(id: string, messageId: number): Promise<void>;
  /** Gives an id back: nothing was started with it. */
  release(id: string): Promise<void>;
  /** The starts kept as these messages. */
  startsOf(messageIds: readonly number[]): Promise<StartRecord[]>;
  /** Keeps the Next Step chosen on a message; false when one was already. */
  choose(chosen: ChosenStep): Promise<boolean>;
  /** Takes back a choice that could not be done. */
  unchoose(messageId: number): Promise<void>;
  chosen(messageIds: readonly number[]): Promise<ChosenStep[]>;
}

export function memoryManagerScreenStore(): ManagerScreenStore {
  const starts = new Map<string, StartRecord>();
  const steps = new Map<number, ChosenStep>();
  return {
    claim(start) {
      const kept = starts.get(start.id);
      if (
        kept !== undefined &&
        (kept.messageId !== null ||
          start.createdAt.getTime() - kept.createdAt.getTime() < staleClaimMs)
      ) {
        return Promise.resolve(false);
      }
      starts.set(start.id, { ...start, messageId: null });
      return Promise.resolve(true);
    },
    start: (id) => Promise.resolve(starts.get(id)),
    started(id, messageId) {
      const kept = starts.get(id);
      if (kept !== undefined) {
        starts.set(id, { ...kept, messageId });
      }
      return Promise.resolve();
    },
    release(id) {
      starts.delete(id);
      return Promise.resolve();
    },
    startsOf: (messageIds) =>
      Promise.resolve(
        [...starts.values()].filter(
          ({ messageId }) =>
            messageId !== null && messageIds.includes(messageId),
        ),
      ),
    choose(chosen) {
      if (steps.has(chosen.messageId)) {
        return Promise.resolve(false);
      }
      steps.set(chosen.messageId, { ...chosen });
      return Promise.resolve(true);
    },
    unchoose(messageId) {
      steps.delete(messageId);
      return Promise.resolve();
    },
    chosen: (messageIds) =>
      Promise.resolve(
        messageIds.flatMap((id) => {
          const chosen = steps.get(id);
          return chosen === undefined ? [] : [chosen];
        }),
      ),
  };
}

const startOf = (row: typeof managerStarts.$inferSelect): StartRecord => {
  const choice = startingChoices.find((each) => each === row.choice);
  if (choice === undefined) {
    throw new Error(`A start has an unknown choice, ${row.choice}.`);
  }
  return { ...row, choice };
};

export function databaseManagerScreenStore(db: Database): ManagerScreenStore {
  return {
    async claim(start) {
      const rows = await db
        .insert(managerStarts)
        .values({ ...start, messageId: null })
        .onConflictDoUpdate({
          target: managerStarts.id,
          set: { createdAt: start.createdAt },
          setWhere: sql`${managerStarts.messageId} IS NULL AND ${managerStarts.createdAt} < ${new Date(start.createdAt.getTime() - staleClaimMs)}`,
        })
        .returning({ id: managerStarts.id });
      return rows.length > 0;
    },
    async start(id) {
      const [row] = await db
        .select()
        .from(managerStarts)
        .where(eq(managerStarts.id, id));
      return row === undefined ? undefined : startOf(row);
    },
    async started(id, messageId) {
      await db
        .update(managerStarts)
        .set({ messageId })
        .where(eq(managerStarts.id, id));
    },
    async release(id) {
      await db
        .delete(managerStarts)
        .where(and(eq(managerStarts.id, id), isNull(managerStarts.messageId)));
    },
    async startsOf(messageIds) {
      if (messageIds.length === 0) {
        return [];
      }
      const rows = await db
        .select()
        .from(managerStarts)
        .where(inArray(managerStarts.messageId, [...messageIds]));
      return rows.map(startOf);
    },
    async choose(chosen) {
      const rows = await db
        .insert(managerNextSteps)
        .values(chosen)
        .onConflictDoNothing()
        .returning({ messageId: managerNextSteps.messageId });
      return rows.length > 0;
    },
    async unchoose(messageId) {
      await db
        .delete(managerNextSteps)
        .where(eq(managerNextSteps.messageId, messageId));
    },
    async chosen(messageIds) {
      if (messageIds.length === 0) {
        return [];
      }
      const rows = await db
        .select()
        .from(managerNextSteps)
        .where(inArray(managerNextSteps.messageId, [...messageIds]));
      return rows.flatMap((row) => {
        const step = nextStepIds.find((id) => id === row.step);
        return step === undefined ? [] : [{ ...row, step }];
      });
    },
  };
}
