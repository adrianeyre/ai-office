import { randomUUID } from "node:crypto";

import {
  exploratoryFindings,
  exploratoryRecordings,
  explorations,
  type Database,
} from "@ai-office/db";
import {
  explorationOutcomes,
  exploratoryFindingStates,
  type EvidenceMediaType,
  type Exploration,
  type ExplorationOutcome,
  type ExploratoryFinding,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, isNull, lt } from "drizzle-orm";

// Where Exploratory QA is kept (its PRD, FR-550 to FR-557): each
// exploration of a head commit, what it found, and the screenshots of each
// finding. In the database, or in memory for tests. A finding waits until
// the Owner decides, and goes with its recording a while after.

export interface RecordedShot {
  readonly mediaType: EvidenceMediaType;
  readonly content: Buffer;
}

export interface NewFinding {
  readonly title: string;
  readonly observed: string;
  readonly steps: readonly string[];
  readonly recording: readonly RecordedShot[];
}

/** An exploration with where it belongs. */
export interface ExplorationRecord extends Exploration {
  readonly floorId: string;
  readonly issue: number;
}

export interface ExplorationStore {
  /**
   * Begins one for a head commit; undefined when that commit was explored
   * already (FR-550).
   */
  begin(input: {
    readonly floorId: string;
    readonly issue: number;
    readonly pullRequest: number;
    readonly headSha: string;
    readonly startedAt: Date;
  }): Promise<string | undefined>;
  /** Keeps a finding of it. */
  addFinding(explorationId: string, finding: NewFinding): Promise<void>;
  end(
    explorationId: string,
    ended: {
      readonly outcome: Exclude<ExplorationOutcome, "running">;
      readonly reason: string;
      readonly tokens: number;
      readonly endedAt: Date;
    },
  ): Promise<void>;
  /**
   * Ends as failed those a restart cut short, with `reason`; a finding
   * accepted whose issue was not kept waits again.
   */
  endInterrupted(reason: string, at: Date): Promise<number>;
  /** A pull request's latest exploration. */
  latest(
    floorId: string,
    pullRequest: number,
  ): Promise<ExplorationRecord | undefined>;
  /** The exploration one of a Floor's findings is of. */
  ofFinding(
    floorId: string,
    findingId: string,
  ): Promise<ExplorationRecord | undefined>;
  /**
   * Keeps the Owner's decision on a waiting finding; false when it was
   * decided already.
   */
  decide(
    findingId: string,
    decision: {
      readonly state: "accepted" | "dismissed";
      readonly at: Date;
    },
  ): Promise<boolean>;
  /** Sets a finding waiting again: its issue could not be filed. */
  undecide(findingId: string): Promise<void>;
  /** Keeps the issue an accepted finding became. */
  filed(
    findingId: string,
    issue: { readonly number: number; readonly url: string },
  ): Promise<void>;
  /** One of a Floor's screenshots. */
  recording(floorId: string, id: string): Promise<RecordedShot | undefined>;
  /** Deletes the findings decided before `before`, with their recordings. */
  deleteDecidedBefore(before: Date): Promise<number>;
}

/** Keeps them in memory: for tests. */
export function memoryExplorationStore(): ExplorationStore {
  interface KeptFinding extends ExploratoryFinding {
    decidedAt: Date | null;
  }
  interface Kept extends Omit<ExplorationRecord, "findings"> {
    findings: KeptFinding[];
  }
  const kept: Kept[] = [];
  const shots = new Map<string, RecordedShot & { readonly floorId: string }>();
  const shown = (each: Kept): ExplorationRecord => ({
    ...each,
    findings: each.findings.map((finding) => ({
      id: finding.id,
      title: finding.title,
      observed: finding.observed,
      steps: finding.steps,
      recording: finding.recording,
      state: finding.state,
      issue: finding.issue,
    })),
  });
  const change = (id: string, changes: Partial<KeptFinding>): void => {
    for (const each of kept) {
      each.findings = each.findings.map((finding) =>
        finding.id === id ? { ...finding, ...changes } : finding,
      );
    }
  };
  const find = (id: string) =>
    kept.flatMap(({ findings }) => findings).find((each) => each.id === id);
  const replace = (id: string, changes: Partial<Kept>): void => {
    const at = kept.findIndex((each) => each.id === id);
    const found = kept[at];
    if (found !== undefined) {
      kept[at] = { ...found, ...changes };
    }
  };
  return {
    begin(input) {
      if (
        kept.some(
          (each) =>
            each.floorId === input.floorId &&
            each.pullRequest === input.pullRequest &&
            each.headSha === input.headSha,
        )
      ) {
        return Promise.resolve(undefined);
      }
      const id = randomUUID();
      kept.push({
        ...input,
        id,
        outcome: "running",
        reason: "",
        tokens: 0,
        findings: [],
        startedAt: input.startedAt.toISOString(),
        endedAt: null,
      });
      return Promise.resolve(id);
    },
    addFinding(explorationId, { recording, ...finding }) {
      const each = kept.find(({ id }) => id === explorationId);
      if (each !== undefined) {
        const ids = recording.map((shot) => {
          const id = randomUUID();
          shots.set(id, { ...shot, floorId: each.floorId });
          return id;
        });
        each.findings.push({
          ...finding,
          id: randomUUID(),
          steps: [...finding.steps],
          recording: ids,
          state: "waiting",
          issue: null,
          decidedAt: null,
        });
      }
      return Promise.resolve();
    },
    end(explorationId, { endedAt, ...ended }) {
      replace(explorationId, { ...ended, endedAt: endedAt.toISOString() });
      return Promise.resolve();
    },
    endInterrupted(reason, at) {
      const running = kept.filter(({ outcome }) => outcome === "running");
      for (const { id } of running) {
        replace(id, { outcome: "failed", reason, endedAt: at.toISOString() });
      }
      for (const { id, state, issue } of kept.flatMap(
        (each) => each.findings,
      )) {
        if (state === "accepted" && issue === null) {
          change(id, { state: "waiting", decidedAt: null });
        }
      }
      return Promise.resolve(running.length);
    },
    latest(floorId, pullRequest) {
      const found = kept.findLast(
        (each) => each.floorId === floorId && each.pullRequest === pullRequest,
      );
      return Promise.resolve(found === undefined ? undefined : shown(found));
    },
    ofFinding(floorId, findingId) {
      const found = kept.find(
        (each) =>
          each.floorId === floorId &&
          each.findings.some(({ id }) => id === findingId),
      );
      return Promise.resolve(found === undefined ? undefined : shown(found));
    },
    decide(findingId, { state, at }) {
      if (find(findingId)?.state !== "waiting") {
        return Promise.resolve(false);
      }
      change(findingId, { state, decidedAt: at });
      return Promise.resolve(true);
    },
    undecide(findingId) {
      change(findingId, { state: "waiting", decidedAt: null });
      return Promise.resolve();
    },
    filed(findingId, issue) {
      change(findingId, { issue: { ...issue } });
      return Promise.resolve();
    },
    recording(floorId, id) {
      const found = shots.get(id);
      return Promise.resolve(
        found?.floorId === floorId
          ? { mediaType: found.mediaType, content: found.content }
          : undefined,
      );
    },
    deleteDecidedBefore(before) {
      let deleted = 0;
      for (const each of kept) {
        const left = each.findings.filter(
          ({ decidedAt }) => decidedAt === null || decidedAt >= before,
        );
        for (const { id, recording } of each.findings) {
          if (!left.some((finding) => finding.id === id)) {
            deleted += 1;
            recording.forEach((shot) => shots.delete(shot));
          }
        }
        each.findings = left;
      }
      return Promise.resolve(deleted);
    },
  };
}

/** Deletes the findings decided before `before`: retention and Storage. */
export async function deleteFindingsDecidedBefore(
  db: Database,
  before: Date,
): Promise<number> {
  const deleted = await db
    .delete(exploratoryFindings)
    .where(lt(exploratoryFindings.decidedAt, before));
  return deleted.rowCount ?? 0;
}

/** Keeps them in `explorations` and the two tables that hang from it. */
export function databaseExplorationStore(db: Database): ExplorationStore {
  const whole = async (
    row: typeof explorations.$inferSelect | undefined,
  ): Promise<ExplorationRecord | undefined> => {
    if (row === undefined) {
      return undefined;
    }
    const findings = await db
      .select()
      .from(exploratoryFindings)
      .where(eq(exploratoryFindings.explorationId, row.id))
      .orderBy(asc(exploratoryFindings.position));
    const recordings =
      findings.length === 0
        ? []
        : await db
            // Never the bytes, which listing does not need.
            .select({
              id: exploratoryRecordings.id,
              findingId: exploratoryRecordings.findingId,
            })
            .from(exploratoryRecordings)
            .where(
              inArray(
                exploratoryRecordings.findingId,
                findings.map(({ id }) => id),
              ),
            )
            .orderBy(asc(exploratoryRecordings.position));
    return {
      id: row.id,
      floorId: row.floorId,
      issue: row.issue,
      pullRequest: row.pullRequest,
      headSha: row.headSha,
      outcome:
        explorationOutcomes.find((outcome) => outcome === row.outcome) ??
        "failed",
      reason: row.reason,
      tokens: row.tokens,
      findings: findings.map((finding) => ({
        id: finding.id,
        title: finding.title,
        observed: finding.observed,
        steps: finding.steps,
        recording: recordings
          .filter(({ findingId }) => findingId === finding.id)
          .map(({ id }) => id),
        state:
          exploratoryFindingStates.find((state) => state === finding.state) ??
          "waiting",
        issue:
          finding.issue === null || finding.issueUrl === null
            ? null
            : { number: finding.issue, url: finding.issueUrl },
      })),
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
    };
  };
  return {
    async begin(input) {
      const [row] = await db
        .insert(explorations)
        .values({ ...input, id: randomUUID(), outcome: "running" })
        .onConflictDoNothing()
        .returning({ id: explorations.id });
      return row?.id;
    },
    addFinding: (explorationId, finding) =>
      db.transaction(async (tx) => {
        const position = await tx.$count(
          exploratoryFindings,
          eq(exploratoryFindings.explorationId, explorationId),
        );
        const id = randomUUID();
        await tx.insert(exploratoryFindings).values({
          id,
          explorationId,
          position,
          title: finding.title,
          observed: finding.observed,
          steps: [...finding.steps],
        });
        for (const [index, shot] of finding.recording.entries()) {
          await tx.insert(exploratoryRecordings).values({
            id: randomUUID(),
            findingId: id,
            position: index,
            mediaType: shot.mediaType,
            content: shot.content,
          });
        }
      }),
    async end(explorationId, ended) {
      await db
        .update(explorations)
        .set(ended)
        .where(eq(explorations.id, explorationId));
    },
    async endInterrupted(reason, at) {
      const ended = await db
        .update(explorations)
        .set({ outcome: "failed", reason, endedAt: at })
        .where(eq(explorations.outcome, "running"));
      await db
        .update(exploratoryFindings)
        .set({ state: "waiting", decidedAt: null })
        .where(
          and(
            eq(exploratoryFindings.state, "accepted"),
            isNull(exploratoryFindings.issue),
          ),
        );
      return ended.rowCount ?? 0;
    },
    async latest(floorId, pullRequest) {
      const [row] = await db
        .select()
        .from(explorations)
        .where(
          and(
            eq(explorations.floorId, floorId),
            eq(explorations.pullRequest, pullRequest),
          ),
        )
        .orderBy(desc(explorations.startedAt))
        .limit(1);
      return whole(row);
    },
    async ofFinding(floorId, findingId) {
      const [row] = await db
        .select({ exploration: explorations })
        .from(explorations)
        .innerJoin(
          exploratoryFindings,
          eq(exploratoryFindings.explorationId, explorations.id),
        )
        .where(
          and(
            eq(explorations.floorId, floorId),
            eq(exploratoryFindings.id, findingId),
          ),
        );
      return whole(row?.exploration);
    },
    async decide(findingId, { state, at }) {
      const decided = await db
        .update(exploratoryFindings)
        .set({ state, decidedAt: at })
        .where(
          and(
            eq(exploratoryFindings.id, findingId),
            eq(exploratoryFindings.state, "waiting"),
          ),
        );
      return (decided.rowCount ?? 0) > 0;
    },
    async undecide(findingId) {
      await db
        .update(exploratoryFindings)
        .set({ state: "waiting", decidedAt: null })
        .where(
          and(
            eq(exploratoryFindings.id, findingId),
            isNull(exploratoryFindings.issue),
          ),
        );
    },
    async filed(findingId, { number, url }) {
      await db
        .update(exploratoryFindings)
        .set({ issue: number, issueUrl: url })
        .where(eq(exploratoryFindings.id, findingId));
    },
    async recording(floorId, id) {
      const [row] = await db
        .select({
          mediaType: exploratoryRecordings.mediaType,
          content: exploratoryRecordings.content,
        })
        .from(exploratoryRecordings)
        .innerJoin(
          exploratoryFindings,
          eq(exploratoryFindings.id, exploratoryRecordings.findingId),
        )
        .innerJoin(
          explorations,
          eq(explorations.id, exploratoryFindings.explorationId),
        )
        .where(
          and(
            eq(explorations.floorId, floorId),
            eq(exploratoryRecordings.id, id),
          ),
        );
      return row === undefined
        ? undefined
        : {
            mediaType: row.mediaType as EvidenceMediaType,
            content: row.content,
          };
    },
    deleteDecidedBefore: (before) => deleteFindingsDecidedBefore(db, before),
  };
}
