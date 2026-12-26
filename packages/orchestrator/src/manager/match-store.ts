import { dismissedMatches, type Database } from "@ai-office/db";
import type { IssueMatchKind } from "@ai-office/shared";
import { and, eq, or } from "drizzle-orm";

// What the duplicate check found an issue to match (Duplicate check PRD,
// FR-312), and the matches the Owner turned down (FR-313), which are never
// flagged again: the `dismissed_matches` table, or memory for tests. A pair
// of issues is kept once, under its lower number, so "Not a duplicate"
// holds whichever of the two is triaged next.

/** Another issue, a pull request or a commit, as a match names it. */
export interface MatchRef {
  readonly kind: IssueMatchKind;
  /** The issue's or pull request's number, or the commit's SHA. */
  readonly ref: string;
}

/** What an issue repeats, or what fixed it, and why the Manager thinks so. */
export interface IssueMatch extends MatchRef {
  /** Its title, or the commit's subject line; redacted. */
  readonly title: string;
  readonly url: string;
  /** Why, in the Manager's words; redacted. */
  readonly reason: string;
}

export interface DismissedMatchStore {
  /** The matches the Owner turned down for the issue. */
  of(floorId: string, issue: number): Promise<MatchRef[]>;
  /** Keeps that the Owner turned this match down; once, however often. */
  dismiss(
    floorId: string,
    issue: number,
    match: MatchRef,
    at: Date,
  ): Promise<void>;
}

interface Pair extends MatchRef {
  readonly issue: number;
}

/** The pair as it is kept: of two issues, under the lower number. */
const kept = (issue: number, { kind, ref }: MatchRef): Pair =>
  kind === "issue" && Number(ref) < issue
    ? { issue: Number(ref), kind, ref: String(issue) }
    : { issue, kind, ref };

/** A kept pair, as a match of `issue`. */
const seenFrom = (issue: number, pair: Pair): MatchRef => ({
  kind: pair.kind,
  ref: pair.issue === issue ? pair.ref : String(pair.issue),
});

const concerns = (issue: number, pair: Pair): boolean =>
  pair.issue === issue || (pair.kind === "issue" && pair.ref === String(issue));

/** Keeps the matches turned down in memory: for tests. */
export function memoryDismissedMatchStore(): DismissedMatchStore {
  const pairs = new Map<string, { floorId: string; pair: Pair }>();
  return {
    of: (floorId, issue) =>
      Promise.resolve(
        [...pairs.values()]
          .filter(
            (entry) => entry.floorId === floorId && concerns(issue, entry.pair),
          )
          .map(({ pair }) => seenFrom(issue, pair)),
      ),
    dismiss(floorId, issue, match) {
      const pair = kept(issue, match);
      pairs.set(JSON.stringify([floorId, pair]), { floorId, pair });
      return Promise.resolve();
    },
  };
}

/** Keeps the matches turned down in the `dismissed_matches` table. */
export function databaseDismissedMatchStore(db: Database): DismissedMatchStore {
  return {
    async of(floorId, issue) {
      const rows = await db
        .select()
        .from(dismissedMatches)
        .where(
          and(
            eq(dismissedMatches.floorId, floorId),
            or(
              eq(dismissedMatches.issue, issue),
              and(
                eq(dismissedMatches.kind, "issue"),
                eq(dismissedMatches.ref, String(issue)),
              ),
            ),
          ),
        );
      return rows.map((row) =>
        seenFrom(issue, {
          issue: row.issue,
          kind: row.kind as IssueMatchKind,
          ref: row.ref,
        }),
      );
    },
    async dismiss(floorId, issue, match, at) {
      await db
        .insert(dismissedMatches)
        .values({ floorId, ...kept(issue, match), dismissedAt: at })
        .onConflictDoNothing();
    },
  };
}
