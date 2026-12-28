import {
  designReviews,
  handoffs,
  ownerSendBacks,
  qaReports,
  reviewVerdicts,
  type Database,
} from "@ai-office/db";
import {
  isPipelineStage,
  keptVerdictCommentSchema,
  type DesignResult,
  type PipelineStage,
  type QaResult,
  type ReviewVerdict,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

// Where the Review Loop keeps what it needs across rounds and restarts
// (PRD FR-26 to FR-28): each reviewer's verdict in each round, in the
// `review_verdicts` table, the QA Agent's result in each round of QA, in
// `qa_reports`, a designer's in each round of design review, in
// `design_reviews`, and each Handoff's structured summary, in the
// `handoffs` table, and each time the Owner sent the issue back to its
// coder (Steering work in flight PRD, FR-184, FR-185), in
// `owner_send_backs`; or memory for tests.

/** One reviewer's verdict in one round, as posted. */
export interface VerdictRecord {
  readonly floorId: string;
  readonly issue: number;
  readonly pullRequest: number;
  /** The round of the Review Loop, from 1. */
  readonly round: number;
  readonly agentId: string;
  /** The pull request's head commit it reviewed. */
  readonly headSha: string;
  readonly verdict: ReviewVerdict;
  /** The review on GitHub. */
  readonly reviewUrl: string;
  readonly createdAt: Date;
}

/** The QA Agent's result in one round of QA, as commented. */
export interface QaReportRecord {
  readonly floorId: string;
  readonly issue: number;
  readonly pullRequest: number;
  /** The round of QA, from 1. */
  readonly round: number;
  readonly agentId: string;
  /** The pull request's head commit it checked, with any tests it added. */
  readonly headSha: string;
  readonly result: QaResult;
  readonly summary: string;
  /** The steps that reproduce a failure; empty for a pass. */
  readonly steps: string;
  /** Its comment on the pull request. */
  readonly commentUrl: string;
  readonly createdAt: Date;
}

/** A designer's result in one round of design review, as commented. */
export interface DesignReviewRecord {
  readonly floorId: string;
  readonly issue: number;
  readonly pullRequest: number;
  /** The round of design review, from 1. */
  readonly round: number;
  readonly agentId: string;
  /** The pull request's head commit it reviewed, with any changes it made. */
  readonly headSha: string;
  readonly result: DesignResult;
  readonly summary: string;
  /** What it asks the coder to change; empty for a pass. */
  readonly findings: string;
  /** Its comment on the pull request. */
  readonly commentUrl: string;
  readonly createdAt: Date;
}

/** A Handoff's short structured summary (FR-26), never a transcript. */
export interface HandoffSummary {
  readonly changed: string;
  readonly check: string;
  readonly risks: string;
}

/** An issue handed on to a stage, and what it carries. */
export interface HandoffRecord {
  readonly floorId: string;
  readonly issue: number;
  /** The stage it hands the issue to. */
  readonly stage: PipelineStage;
  readonly fromAgentId: string;
  readonly summary: HandoffSummary;
  /**
   * The reviewers' Handoff that starts a Premise Round (Proofs, Plan
   * Checks and Sweeps PRD, FR-160): the coder states its premise, tests it
   * directly, then fixes or rebuts. False, or absent, otherwise.
   */
  readonly premiseRound?: boolean;
  readonly createdAt: Date;
}

/**
 * Where a send-back is: `pending` while work running on the issue finishes
 * its step; `applied` once the issue is at `needs-work`, for the coder;
 * `taken` once the coder delivered a round with it; `dropped` when the
 * issue was ready to merge, merged or closed before it could go back.
 */
export type OwnerSendBackStatus = "pending" | "applied" | "taken" | "dropped";

/** How the Owner sent it back: an Owner Comment, or from AI Office. */
export type OwnerSendBackSource = "comment" | "ai-office";

/**
 * The Owner sending an issue in flight back to its coder (FR-184, FR-185),
 * with what they asked: a blocking comment from the Owner, needing no
 * Proof, ahead of the reviewers'.
 */
export interface OwnerSendBackRecord {
  readonly id: number;
  readonly floorId: string;
  readonly issue: number;
  readonly source: OwnerSendBackSource;
  /** What the Owner asked, redacted. */
  readonly text: string;
  /** An inline review comment's file and line. */
  readonly path?: string;
  readonly line?: number;
  /** The comment on GitHub it came from, if any. */
  readonly url?: string;
  readonly status: OwnerSendBackStatus;
  /** Where the issue was when it went back; null until then. */
  readonly fromStage: PipelineStage | null;
  readonly createdAt: Date;
  readonly appliedAt: Date | null;
  /** The work Agent that delivered a round with it. */
  readonly takenBy: string | null;
  readonly takenAt: Date | null;
  /**
   * The Review Loop round that reviewed that delivery: the Owner's round,
   * which counts toward no Round Cap. Null until it starts.
   */
  readonly round: number | null;
}

/** A send-back as the Owner makes it: pending. */
export type NewOwnerSendBack = Pick<
  OwnerSendBackRecord,
  | "floorId"
  | "issue"
  | "source"
  | "text"
  | "path"
  | "line"
  | "url"
  | "createdAt"
>;

/** What changes on a send-back as it is applied, taken or dropped. */
export type OwnerSendBackChanges = Partial<
  Pick<
    OwnerSendBackRecord,
    "status" | "fromStage" | "appliedAt" | "takenBy" | "takenAt" | "round"
  >
>;

export interface ReviewLoopStore {
  /** Records a verdict, replacing the reviewer's earlier one in that round. */
  recordVerdict(verdict: VerdictRecord): Promise<void>;
  /** Every verdict on an issue, by round, then oldest first. */
  verdicts(floorId: string, issue: number): Promise<VerdictRecord[]>;
  /** The latest verdict on a pull request, if it was ever reviewed. */
  latestVerdictOn(
    floorId: string,
    pullRequest: number,
  ): Promise<
    Pick<VerdictRecord, "issue" | "headSha" | "createdAt"> | undefined
  >;
  /** Records QA's result, replacing an earlier one in that round. */
  recordQaReport(report: QaReportRecord): Promise<void>;
  /** Every round of QA on an issue, oldest first. */
  qaReports(floorId: string, issue: number): Promise<QaReportRecord[]>;
  /** Records a designer's result, replacing an earlier one in that round. */
  recordDesignReview(review: DesignReviewRecord): Promise<void>;
  /** Every round of design review on an issue, oldest first. */
  designReviews(floorId: string, issue: number): Promise<DesignReviewRecord[]>;
  recordHandoff(handoff: HandoffRecord): Promise<void>;
  /** The latest Handoff of the issue to `stage`, if any. */
  latestHandoff(
    floorId: string,
    issue: number,
    stage: PipelineStage,
  ): Promise<HandoffRecord | undefined>;
  /** Every Handoff of the issue's, oldest first (Skill Proposals PRD, FR-757). */
  issueHandoffs(floorId: string, issue: number): Promise<HandoffRecord[]>;
  /** How many Premise Rounds the issue's Review Loop has started (FR-161). */
  premiseRounds(floorId: string, issue: number): Promise<number>;
  /** Keeps a send-back the Owner made, pending (FR-184). */
  addOwnerSendBack(sendBack: NewOwnerSendBack): Promise<OwnerSendBackRecord>;
  /** Every send-back on an issue, oldest first. */
  ownerSendBacks(
    floorId: string,
    issue: number,
  ): Promise<OwnerSendBackRecord[]>;
  /** Changes send-backs, by id. */
  updateOwnerSendBacks(
    ids: readonly number[],
    changes: OwnerSendBackChanges,
  ): Promise<void>;
}

const copyVerdict = (record: VerdictRecord): VerdictRecord => ({
  ...record,
  verdict: {
    ...record.verdict,
    comments: record.verdict.comments.map((comment) => ({ ...comment })),
  },
});

/** Keeps verdicts, QA's and designers' results and Handoffs in memory: for tests. */
export function memoryReviewLoopStore(): ReviewLoopStore & {
  readonly handoffs: HandoffRecord[];
} {
  const verdicts: VerdictRecord[] = [];
  const reports: QaReportRecord[] = [];
  const designs: DesignReviewRecord[] = [];
  const handed: HandoffRecord[] = [];
  const sentBack: OwnerSendBackRecord[] = [];
  return {
    handoffs: handed,
    addOwnerSendBack(sendBack) {
      const record: OwnerSendBackRecord = {
        ...sendBack,
        id: sentBack.length + 1,
        status: "pending",
        fromStage: null,
        appliedAt: null,
        takenBy: null,
        takenAt: null,
        round: null,
      };
      sentBack.push(record);
      return Promise.resolve({ ...record });
    },
    ownerSendBacks: (floorId, issue) =>
      Promise.resolve(
        sentBack
          .filter(
            (record) => record.floorId === floorId && record.issue === issue,
          )
          .map((record) => ({ ...record })),
      ),
    updateOwnerSendBacks(ids, changes) {
      for (const [index, record] of sentBack.entries()) {
        if (ids.includes(record.id)) {
          sentBack[index] = { ...record, ...changes };
        }
      }
      return Promise.resolve();
    },
    recordDesignReview(review) {
      const index = designs.findIndex(
        (known) =>
          known.floorId === review.floorId &&
          known.issue === review.issue &&
          known.round === review.round,
      );
      if (index === -1) {
        designs.push({ ...review });
      } else {
        designs[index] = { ...review };
      }
      return Promise.resolve();
    },
    designReviews: (floorId, issue) =>
      Promise.resolve(
        designs
          .filter(
            (review) => review.floorId === floorId && review.issue === issue,
          )
          .sort((a, b) => a.round - b.round)
          .map((review) => ({ ...review })),
      ),
    recordQaReport(report) {
      const index = reports.findIndex(
        (known) =>
          known.floorId === report.floorId &&
          known.issue === report.issue &&
          known.round === report.round,
      );
      if (index === -1) {
        reports.push({ ...report });
      } else {
        reports[index] = { ...report };
      }
      return Promise.resolve();
    },
    qaReports: (floorId, issue) =>
      Promise.resolve(
        reports
          .filter(
            (report) => report.floorId === floorId && report.issue === issue,
          )
          .sort((a, b) => a.round - b.round)
          .map((report) => ({ ...report })),
      ),
    recordVerdict(record) {
      const index = verdicts.findIndex(
        (known) =>
          known.floorId === record.floorId &&
          known.issue === record.issue &&
          known.round === record.round &&
          known.agentId === record.agentId,
      );
      if (index === -1) {
        verdicts.push(copyVerdict(record));
      } else {
        verdicts[index] = copyVerdict(record);
      }
      return Promise.resolve();
    },
    verdicts: (floorId, issue) =>
      Promise.resolve(
        verdicts
          .filter(
            (record) => record.floorId === floorId && record.issue === issue,
          )
          .sort(
            (a, b) =>
              a.round - b.round ||
              a.createdAt.getTime() - b.createdAt.getTime(),
          )
          .map(copyVerdict),
      ),
    latestVerdictOn: (floorId, pullRequest) =>
      Promise.resolve(
        verdicts
          .filter(
            (record) =>
              record.floorId === floorId && record.pullRequest === pullRequest,
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .at(-1),
      ),
    recordHandoff(handoff) {
      handed.push({ ...handoff, summary: { ...handoff.summary } });
      return Promise.resolve();
    },
    issueHandoffs: (floorId, issue) =>
      Promise.resolve(
        handed.filter(
          (handoff) => handoff.floorId === floorId && handoff.issue === issue,
        ),
      ),
    latestHandoff: (floorId, issue, stage) => {
      const latest = handed
        .filter(
          (handoff) =>
            handoff.floorId === floorId &&
            handoff.issue === issue &&
            handoff.stage === stage,
        )
        .at(-1);
      return Promise.resolve(
        latest === undefined
          ? undefined
          : { ...latest, summary: { ...latest.summary } },
      );
    },
    premiseRounds: (floorId, issue) =>
      Promise.resolve(
        handed.filter(
          (handoff) =>
            handoff.floorId === floorId &&
            handoff.issue === issue &&
            handoff.premiseRound === true,
        ).length,
      ),
  };
}

const handoffOf = (row: typeof handoffs.$inferSelect): HandoffRecord => ({
  floorId: row.floorId,
  issue: row.issue,
  stage: row.stage as PipelineStage,
  fromAgentId: row.fromAgentId,
  summary: { changed: row.changed, check: row.toCheck, risks: row.risks },
  ...(row.premiseRound ? { premiseRound: true } : {}),
  createdAt: row.createdAt,
});

/**
 * Keeps verdicts in `review_verdicts`, QA's results in `qa_reports`,
 * designers' in `design_reviews` and Handoffs in `handoffs`.
 */
type OwnerSendBackRow = typeof ownerSendBacks.$inferSelect;

const toOwnerSendBack = (row: OwnerSendBackRow): OwnerSendBackRecord => ({
  id: row.id,
  floorId: row.floorId,
  issue: row.issue,
  source: row.source === "ai-office" ? "ai-office" : "comment",
  text: row.text,
  ...(row.path === null ? {} : { path: row.path }),
  ...(row.line === null ? {} : { line: row.line }),
  ...(row.url === null ? {} : { url: row.url }),
  status:
    row.status === "applied" ||
    row.status === "taken" ||
    row.status === "dropped"
      ? row.status
      : "pending",
  fromStage:
    row.fromStage !== null && isPipelineStage(row.fromStage)
      ? row.fromStage
      : null,
  createdAt: row.createdAt,
  appliedAt: row.appliedAt,
  takenBy: row.takenBy,
  takenAt: row.takenAt,
  round: row.round,
});

export function databaseReviewLoopStore(db: Database): ReviewLoopStore {
  return {
    async addOwnerSendBack(sendBack) {
      const [row] = await db
        .insert(ownerSendBacks)
        .values({
          floorId: sendBack.floorId,
          issue: sendBack.issue,
          source: sendBack.source,
          text: sendBack.text,
          path: sendBack.path ?? null,
          line: sendBack.line ?? null,
          url: sendBack.url ?? null,
          status: "pending",
          createdAt: sendBack.createdAt,
        })
        .returning();
      if (row === undefined) {
        throw new Error("The send-back was not kept.");
      }
      return toOwnerSendBack(row);
    },

    async ownerSendBacks(floorId, issue) {
      const rows = await db
        .select()
        .from(ownerSendBacks)
        .where(
          and(
            eq(ownerSendBacks.floorId, floorId),
            eq(ownerSendBacks.issue, issue),
          ),
        )
        .orderBy(asc(ownerSendBacks.id));
      return rows.map(toOwnerSendBack);
    },

    async updateOwnerSendBacks(ids, changes) {
      if (ids.length === 0) {
        return;
      }
      await db
        .update(ownerSendBacks)
        .set(changes)
        .where(inArray(ownerSendBacks.id, [...ids]));
    },

    async recordDesignReview(review) {
      const values = {
        pullRequest: review.pullRequest,
        agentId: review.agentId,
        headSha: review.headSha,
        result: review.result,
        summary: review.summary,
        findings: review.findings,
        commentUrl: review.commentUrl,
        createdAt: review.createdAt,
      };
      await db
        .insert(designReviews)
        .values({
          floorId: review.floorId,
          issue: review.issue,
          round: review.round,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            designReviews.floorId,
            designReviews.issue,
            designReviews.round,
          ],
          set: values,
        });
    },

    async designReviews(floorId, issue) {
      const rows = await db
        .select()
        .from(designReviews)
        .where(
          and(
            eq(designReviews.floorId, floorId),
            eq(designReviews.issue, issue),
          ),
        )
        .orderBy(asc(designReviews.round));
      return rows.map((row) => ({
        floorId: row.floorId,
        issue: row.issue,
        pullRequest: row.pullRequest,
        round: row.round,
        agentId: row.agentId,
        headSha: row.headSha,
        result: row.result === "pass" ? "pass" : "changes",
        summary: row.summary,
        findings: row.findings,
        commentUrl: row.commentUrl,
        createdAt: row.createdAt,
      }));
    },

    async recordQaReport(report) {
      const values = {
        pullRequest: report.pullRequest,
        agentId: report.agentId,
        headSha: report.headSha,
        result: report.result,
        summary: report.summary,
        steps: report.steps,
        commentUrl: report.commentUrl,
        createdAt: report.createdAt,
      };
      await db
        .insert(qaReports)
        .values({
          floorId: report.floorId,
          issue: report.issue,
          round: report.round,
          ...values,
        })
        .onConflictDoUpdate({
          target: [qaReports.floorId, qaReports.issue, qaReports.round],
          set: values,
        });
    },

    async qaReports(floorId, issue) {
      const rows = await db
        .select()
        .from(qaReports)
        .where(and(eq(qaReports.floorId, floorId), eq(qaReports.issue, issue)))
        .orderBy(asc(qaReports.round));
      return rows.map((row) => ({
        floorId: row.floorId,
        issue: row.issue,
        pullRequest: row.pullRequest,
        round: row.round,
        agentId: row.agentId,
        headSha: row.headSha,
        result: row.result === "pass" ? "pass" : "fail",
        summary: row.summary,
        steps: row.steps,
        commentUrl: row.commentUrl,
        createdAt: row.createdAt,
      }));
    },

    async recordVerdict(record) {
      const values = {
        pullRequest: record.pullRequest,
        headSha: record.headSha,
        verdict: record.verdict.verdict,
        summary: record.verdict.summary,
        comments: record.verdict.comments,
        reviewUrl: record.reviewUrl,
        createdAt: record.createdAt,
      };
      await db
        .insert(reviewVerdicts)
        .values({
          floorId: record.floorId,
          issue: record.issue,
          round: record.round,
          agentId: record.agentId,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            reviewVerdicts.floorId,
            reviewVerdicts.issue,
            reviewVerdicts.round,
            reviewVerdicts.agentId,
          ],
          set: values,
        });
    },

    async latestVerdictOn(floorId, pullRequest) {
      const [latest] = await db
        .select({
          issue: reviewVerdicts.issue,
          headSha: reviewVerdicts.headSha,
          createdAt: reviewVerdicts.createdAt,
        })
        .from(reviewVerdicts)
        .where(
          and(
            eq(reviewVerdicts.floorId, floorId),
            eq(reviewVerdicts.pullRequest, pullRequest),
          ),
        )
        .orderBy(desc(reviewVerdicts.createdAt), desc(reviewVerdicts.id))
        .limit(1);
      return latest;
    },
    async verdicts(floorId, issue) {
      const rows = await db
        .select()
        .from(reviewVerdicts)
        .where(
          and(
            eq(reviewVerdicts.floorId, floorId),
            eq(reviewVerdicts.issue, issue),
          ),
        )
        .orderBy(
          asc(reviewVerdicts.round),
          asc(reviewVerdicts.createdAt),
          asc(reviewVerdicts.id),
        );
      return rows.map((row) => ({
        floorId: row.floorId,
        issue: row.issue,
        pullRequest: row.pullRequest,
        round: row.round,
        agentId: row.agentId,
        headSha: row.headSha,
        verdict: {
          verdict: row.verdict === "approve" ? "approve" : "changes_requested",
          summary: row.summary,
          comments: keptVerdictCommentSchema.array().parse(row.comments),
        },
        reviewUrl: row.reviewUrl,
        createdAt: row.createdAt,
      }));
    },

    async recordHandoff(handoff) {
      await db.insert(handoffs).values({
        floorId: handoff.floorId,
        issue: handoff.issue,
        stage: handoff.stage,
        fromAgentId: handoff.fromAgentId,
        changed: handoff.summary.changed,
        toCheck: handoff.summary.check,
        risks: handoff.summary.risks,
        premiseRound: handoff.premiseRound === true,
        createdAt: handoff.createdAt,
      });
    },

    async premiseRounds(floorId, issue) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(handoffs)
        .where(
          and(
            eq(handoffs.floorId, floorId),
            eq(handoffs.issue, issue),
            eq(handoffs.premiseRound, true),
          ),
        );
      return row?.count ?? 0;
    },

    async issueHandoffs(floorId, issue) {
      const rows = await db
        .select()
        .from(handoffs)
        .where(and(eq(handoffs.floorId, floorId), eq(handoffs.issue, issue)))
        .orderBy(asc(handoffs.createdAt), asc(handoffs.id));
      return rows.map(handoffOf);
    },

    async latestHandoff(floorId, issue, stage) {
      const [row] = await db
        .select()
        .from(handoffs)
        .where(
          and(
            eq(handoffs.floorId, floorId),
            eq(handoffs.issue, issue),
            eq(handoffs.stage, stage),
          ),
        )
        .orderBy(desc(handoffs.createdAt), desc(handoffs.id))
        .limit(1);
      return row === undefined ? undefined : handoffOf(row);
    },
  };
}
