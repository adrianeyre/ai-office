import { randomUUID } from "node:crypto";

import { flakyTestEvidence, flakyTests, type Database } from "@ai-office/db";
import {
  flakyTestStates,
  quarantineEndReasons,
  type FlakyEvidence,
  type FlakyTest,
  type FlakyTestState,
  type QuarantineEndReason,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";

// Where flaky tests and their Quarantines are kept (Flaky Test Quarantine
// PRD, FR-560 to FR-568): in the database, or in memory for tests. Nothing
// here decides who may set one in Quarantine; only `quarantine.ts` calls
// it, for the Owner's signed-in requests.

/** A flaky test as it is kept. */
export interface FlakyTestRecord extends FlakyTest {
  readonly floorId: string;
  readonly noticeId: string | null;
  /** Evidence up to here was decided on already. */
  readonly decidedAt: string | null;
}

/** What changes as one is proposed, decided or ended. */
export interface FlakyTestChanges {
  readonly state?: FlakyTestState;
  readonly noticeId?: string | null;
  readonly issue?: { readonly number: number; readonly url: string } | null;
  readonly quarantinedAt?: Date | null;
  readonly endsAt?: Date | null;
  readonly endReason?: QuarantineEndReason | null;
  readonly decidedAt?: Date | null;
}

export interface FlakyTestStore {
  /**
   * Keeps that the test both failed and passed on a commit; whether that is
   * new.
   */
  addEvidence(
    floorId: string,
    name: string,
    evidence: FlakyEvidence,
  ): Promise<boolean>;
  /** A Floor's flaky tests, by name; every Floor's without one. */
  list(floorId?: string): Promise<FlakyTestRecord[]>;
  get(id: string): Promise<FlakyTestRecord | undefined>;
  /** Changes it while it is in `from`; undefined when it is not. */
  change(
    id: string,
    from: readonly FlakyTestState[],
    changes: FlakyTestChanges,
  ): Promise<FlakyTestRecord | undefined>;
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

/** Keeps them in memory: for tests. */
export function memoryFlakyTestStore(): FlakyTestStore {
  const kept = new Map<string, FlakyTestRecord>();
  return {
    addEvidence(floorId, name, evidence) {
      const found =
        [...kept.values()].find(
          (each) => each.floorId === floorId && each.name === name,
        ) ??
        ({
          id: randomUUID(),
          floorId,
          name,
          state: "suspected",
          evidence: [],
          issue: null,
          quarantinedAt: null,
          endsAt: null,
          endReason: null,
          noticeId: null,
          decidedAt: null,
        } satisfies FlakyTestRecord);
      const isNew = !found.evidence.some(({ sha }) => sha === evidence.sha);
      kept.set(found.id, {
        ...found,
        evidence: isNew
          ? [evidence, ...found.evidence].sort((a, b) =>
              b.seenAt.localeCompare(a.seenAt),
            )
          : found.evidence,
      });
      return Promise.resolve(isNew);
    },
    list: (floorId) =>
      Promise.resolve(
        [...kept.values()]
          .filter((each) => floorId === undefined || each.floorId === floorId)
          .sort((a, b) => (a.name < b.name ? -1 : 1)),
      ),
    get: (id) => Promise.resolve(kept.get(id)),
    change(id, from, changes) {
      const found = kept.get(id);
      if (found === undefined || !from.includes(found.state)) {
        return Promise.resolve(undefined);
      }
      const { quarantinedAt, endsAt, decidedAt, ...rest } = changes;
      const changed: FlakyTestRecord = {
        ...found,
        ...rest,
        ...(quarantinedAt === undefined
          ? {}
          : { quarantinedAt: iso(quarantinedAt) }),
        ...(endsAt === undefined ? {} : { endsAt: iso(endsAt) }),
        ...(decidedAt === undefined ? {} : { decidedAt: iso(decidedAt) }),
      };
      kept.set(id, changed);
      return Promise.resolve(changed);
    },
  };
}

const toEvidence = (
  row: typeof flakyTestEvidence.$inferSelect,
): FlakyEvidence => ({
  sha: row.sha,
  failedUrl: row.failedUrl,
  passedUrl: row.passedUrl,
  seenAt: row.seenAt.toISOString(),
});

/** Keeps them in `flaky_tests` and `flaky_test_evidence`. */
export function databaseFlakyTestStore(db: Database): FlakyTestStore {
  const withEvidence = async (
    rows: readonly (typeof flakyTests.$inferSelect)[],
  ): Promise<FlakyTestRecord[]> => {
    const evidence =
      rows.length === 0
        ? []
        : await db
            .select()
            .from(flakyTestEvidence)
            .where(
              inArray(
                flakyTestEvidence.flakyTestId,
                rows.map(({ id }) => id),
              ),
            )
            .orderBy(desc(flakyTestEvidence.seenAt));
    return rows.map((row) => ({
      id: row.id,
      floorId: row.floorId,
      name: row.name,
      state:
        flakyTestStates.find((state) => state === row.state) ?? "suspected",
      evidence: evidence
        .filter(({ flakyTestId }) => flakyTestId === row.id)
        .map(toEvidence),
      issue:
        row.issue === null || row.issueUrl === null
          ? null
          : { number: row.issue, url: row.issueUrl },
      quarantinedAt: iso(row.quarantinedAt),
      endsAt: iso(row.endsAt),
      endReason:
        quarantineEndReasons.find((reason) => reason === row.endReason) ?? null,
      noticeId: row.noticeId,
      decidedAt: iso(row.decidedAt),
    }));
  };
  return {
    addEvidence: (floorId, name, evidence) =>
      db.transaction(async (tx) => {
        await tx
          .insert(flakyTests)
          .values({ id: randomUUID(), floorId, name, state: "suspected" })
          .onConflictDoNothing();
        const [test] = await tx
          .select({ id: flakyTests.id })
          .from(flakyTests)
          .where(
            and(eq(flakyTests.floorId, floorId), eq(flakyTests.name, name)),
          );
        if (test === undefined) {
          return false;
        }
        const added = await tx
          .insert(flakyTestEvidence)
          .values({
            flakyTestId: test.id,
            sha: evidence.sha,
            failedUrl: evidence.failedUrl,
            passedUrl: evidence.passedUrl,
            seenAt: new Date(evidence.seenAt),
          })
          .onConflictDoNothing();
        return (added.rowCount ?? 0) > 0;
      }),
    async list(floorId) {
      const rows = await db
        .select()
        .from(flakyTests)
        .where(
          floorId === undefined ? undefined : eq(flakyTests.floorId, floorId),
        )
        .orderBy(asc(flakyTests.name));
      return withEvidence(rows);
    },
    async get(id) {
      const rows = await db
        .select()
        .from(flakyTests)
        .where(eq(flakyTests.id, id));
      return (await withEvidence(rows))[0];
    },
    async change(id, from, { issue, ...changes }) {
      const rows = await db
        .update(flakyTests)
        .set({
          ...changes,
          ...(issue === undefined
            ? {}
            : {
                issue: issue?.number ?? null,
                issueUrl: issue?.url ?? null,
              }),
        })
        .where(and(eq(flakyTests.id, id), inArray(flakyTests.state, [...from])))
        .returning();
      return (await withEvidence(rows))[0];
    },
  };
}
