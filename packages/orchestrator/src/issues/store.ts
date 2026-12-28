import { floorIssueReads, floorIssues, type Database } from "@ai-office/db";
import { matchesWords, wordsOf } from "@ai-office/shared";
import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";

// AI Office's own copy of each Floor's issues (Issues page PRD, FR-791,
// FR-795, FR-797): the `floor_issues` table, or memory for tests. Its texts
// come redacted, and leave it only for the Owner's page: nothing that makes
// a prompt reads this store.

/** An issue without its description, as a list needs it. */
export interface CopiedIssueLine {
  readonly floorId: string;
  readonly issue: number;
  readonly title: string;
  readonly url: string;
  readonly state: "open" | "closed";
  readonly labels: readonly string[];
  readonly author: string;
  /** Another person's, which no Agent is given. */
  readonly outside: boolean;
  readonly createdAt: Date;
  readonly changedAt: Date;
}

export interface CopiedIssue extends CopiedIssueLine {
  readonly body: string;
}

export interface IssueReads {
  readonly readAt: Date;
  readonly allReadAt: Date;
}

export interface IssueCopyStore {
  /** When a Floor's issues were last read; undefined when never. */
  reads(floorId: string): Promise<IssueReads | undefined>;
  recordRead(floorId: string, at: Date, all: boolean): Promise<void>;
  put(issues: readonly CopiedIssue[]): Promise<void>;
  /** Deletes a Floor's issues but for these; how many went. */
  keepOnly(floorId: string, issues: readonly number[]): Promise<number>;
  remove(floorId: string, issue: number): Promise<void>;
  get(floorId: string, issue: number): Promise<CopiedIssue | undefined>;
  /** Every issue of these Floors, without its description. */
  lines(floorIds: readonly string[]): Promise<CopiedIssueLine[]>;
  /**
   * The issues whose number, title or description has every word, or the
   * start of it, as `issueKey` names them.
   */
  matching(
    floorIds: readonly string[],
    words: readonly string[],
  ): Promise<ReadonlySet<string>>;
  /** The copy in pages, to redact it again: those after `after`. */
  page(
    after: { readonly floorId: string; readonly issue: number } | undefined,
    limit: number,
  ): Promise<CopiedIssue[]>;
}

export const issueKey = (floorId: string, issue: number): string =>
  `${floorId}#${String(issue)}`;

/** The most of a description that is searched: more than GitHub allows. */
const maxIndexed = 100_000;

const textOf = ({ issue, title, body }: CopiedIssue): string =>
  `${String(issue)} ${title} ${body.slice(0, maxIndexed)}`;

/** Keeps the copy in memory: for tests. */
export function memoryIssueCopyStore(): IssueCopyStore {
  const issues = new Map<string, CopiedIssue>();
  const reads = new Map<string, IssueReads>();
  const inOrder = () =>
    [...issues.values()].sort(
      (a, b) => a.floorId.localeCompare(b.floorId) || a.issue - b.issue,
    );
  return {
    reads: (floorId) => Promise.resolve(reads.get(floorId)),
    recordRead(floorId, at, all) {
      reads.set(floorId, {
        readAt: at,
        allReadAt: all ? at : (reads.get(floorId)?.allReadAt ?? at),
      });
      return Promise.resolve();
    },
    put(added) {
      for (const issue of added) {
        issues.set(issueKey(issue.floorId, issue.issue), { ...issue });
      }
      return Promise.resolve();
    },
    keepOnly(floorId, kept) {
      const gone = inOrder().filter(
        (each) => each.floorId === floorId && !kept.includes(each.issue),
      );
      for (const { issue } of gone) {
        issues.delete(issueKey(floorId, issue));
      }
      return Promise.resolve(gone.length);
    },
    remove(floorId, issue) {
      issues.delete(issueKey(floorId, issue));
      return Promise.resolve();
    },
    get: (floorId, issue) =>
      Promise.resolve(issues.get(issueKey(floorId, issue))),
    lines: (floorIds) =>
      Promise.resolve(
        inOrder().filter(({ floorId }) => floorIds.includes(floorId)),
      ),
    matching: (floorIds, words) =>
      Promise.resolve(
        new Set(
          inOrder()
            .filter(
              (each) =>
                words.length > 0 &&
                floorIds.includes(each.floorId) &&
                matchesWords(textOf(each), words),
            )
            .map(({ floorId, issue }) => issueKey(floorId, issue)),
        ),
      ),
    page: (after, limit) =>
      Promise.resolve(
        inOrder()
          .filter(
            (each) =>
              after === undefined ||
              each.floorId.localeCompare(after.floorId) > 0 ||
              (each.floorId === after.floorId && each.issue > after.issue),
          )
          .slice(0, limit),
      ),
  };
}

/** The columns of a line, by their names in `CopiedIssueLine`. */
const line = {
  floorId: floorIssues.floorId,
  issue: floorIssues.issue,
  title: floorIssues.title,
  url: floorIssues.url,
  state: floorIssues.state,
  labels: floorIssues.labels,
  author: floorIssues.author,
  outside: floorIssues.outside,
  createdAt: floorIssues.createdAt,
  changedAt: floorIssues.changedAt,
};

const lineOf = <Row extends { readonly state: string }>(
  row: Row,
): Row & { readonly state: "open" | "closed" } => ({
  ...row,
  state: row.state === "closed" ? "closed" : "open",
});

/** Written at once; more only make one statement too long. */
const written = 200;

/** Keeps the copy in the database. */
export function databaseIssueCopyStore(db: Database): IssueCopyStore {
  return {
    async reads(floorId) {
      const [row] = await db
        .select({
          readAt: floorIssueReads.readAt,
          allReadAt: floorIssueReads.allReadAt,
        })
        .from(floorIssueReads)
        .where(eq(floorIssueReads.floorId, floorId));
      return row;
    },
    async recordRead(floorId, at, all) {
      await db
        .insert(floorIssueReads)
        .values({ floorId, readAt: at, allReadAt: at })
        .onConflictDoUpdate({
          target: floorIssueReads.floorId,
          set: { readAt: at, ...(all ? { allReadAt: at } : {}) },
        });
    },
    async put(issues) {
      for (let from = 0; from < issues.length; from += written) {
        await db
          .insert(floorIssues)
          .values(
            issues.slice(from, from + written).map((issue) => ({
              ...issue,
              labels: [...issue.labels],
              words: sql<string>`to_tsvector('simple', ${wordsOf(textOf(issue)).join(" ")})`,
            })),
          )
          .onConflictDoUpdate({
            target: [floorIssues.floorId, floorIssues.issue],
            set: {
              title: sql`excluded.title`,
              body: sql`excluded.body`,
              url: sql`excluded.url`,
              state: sql`excluded.state`,
              labels: sql`excluded.labels`,
              author: sql`excluded.author`,
              outside: sql`excluded.outside`,
              changedAt: sql`excluded.changed_at`,
              words: sql`excluded.words`,
            },
          });
      }
    },
    async keepOnly(floorId, kept) {
      const keep = new Set(kept);
      const rows = await db
        .select({ issue: floorIssues.issue })
        .from(floorIssues)
        .where(eq(floorIssues.floorId, floorId));
      const gone = rows.map(({ issue }) => issue).filter((n) => !keep.has(n));
      for (let from = 0; from < gone.length; from += written) {
        await db
          .delete(floorIssues)
          .where(
            and(
              eq(floorIssues.floorId, floorId),
              inArray(floorIssues.issue, gone.slice(from, from + written)),
            ),
          );
      }
      return gone.length;
    },
    async remove(floorId, issue) {
      await db
        .delete(floorIssues)
        .where(
          and(eq(floorIssues.floorId, floorId), eq(floorIssues.issue, issue)),
        );
    },
    async get(floorId, issue) {
      const [row] = await db
        .select({ ...line, body: floorIssues.body })
        .from(floorIssues)
        .where(
          and(eq(floorIssues.floorId, floorId), eq(floorIssues.issue, issue)),
        );
      return row === undefined ? undefined : lineOf(row);
    },
    async lines(floorIds) {
      if (floorIds.length === 0) {
        return [];
      }
      const rows = await db
        .select(line)
        .from(floorIssues)
        .where(inArray(floorIssues.floorId, [...floorIds]));
      return rows.map(lineOf);
    },
    async matching(floorIds, words) {
      if (floorIds.length === 0 || words.length === 0) {
        return new Set();
      }
      // Letters and digits only, each quoted, so none is an operator.
      const query = sql`to_tsquery('simple', ${words.map((word) => `'${word}':*`).join(" & ")})`;
      const rows = await db
        .select({ floorId: floorIssues.floorId, issue: floorIssues.issue })
        .from(floorIssues)
        .where(
          and(
            inArray(floorIssues.floorId, [...floorIds]),
            sql`${floorIssues.words} @@ ${query}`,
          ),
        );
      return new Set(
        rows.map(({ floorId, issue }) => issueKey(floorId, issue)),
      );
    },
    async page(after, limit) {
      const rows = await db
        .select({ ...line, body: floorIssues.body })
        .from(floorIssues)
        .where(
          after === undefined
            ? undefined
            : or(
                gt(floorIssues.floorId, after.floorId),
                and(
                  eq(floorIssues.floorId, after.floorId),
                  gt(floorIssues.issue, after.issue),
                ),
              ),
        )
        .orderBy(asc(floorIssues.floorId), asc(floorIssues.issue))
        .limit(limit);
      return rows.map(lineOf);
    },
  };
}
