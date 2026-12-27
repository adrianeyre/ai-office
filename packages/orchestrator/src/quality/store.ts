import {
  budgetResults,
  riskScores as riskScoreTable,
  testStrengths,
  type Database,
} from "@ai-office/db";
import {
  budgetFindingsSchema,
  riskAssessmentSchema,
  testStrengthResultSchema,
  type BudgetRecord,
  type RiskAssessment,
  type TestStrengthRecord,
} from "@ai-office/shared";
import { and, asc, count, desc, eq } from "drizzle-orm";

// What AI Office measured of each pull request: its Test Strength (its PRD,
// FR-420 to FR-424), what it does to the Regression Budgets (their PRD,
// FR-507) and its Risk Score (its PRD, FR-425 to FR-430). In the database,
// or in memory for tests.

export interface NewTestStrength extends Omit<TestStrengthRecord, "createdAt"> {
  readonly floorId: string;
  readonly createdAt: Date;
}

/** What identifies a measurement of the Regression Budgets (FR-507). */
export interface BudgetKey {
  readonly floorId: string;
  readonly issue: number;
  readonly headSha: string;
  readonly baseSha: string;
  /** A hash of the settings it was measured with. */
  readonly settings: string;
}

export interface NewBudgetResult
  extends BudgetKey, Pick<BudgetRecord, "findings" | "pullRequest"> {
  /** Whether its page speed was measured (FR-505). */
  readonly speedMeasured: boolean;
  readonly createdAt: Date;
}

/** A Risk Score, with what its rules were given. */
export interface NewRiskScore {
  readonly floorId: string;
  readonly pullRequest: number;
  readonly assessment: RiskAssessment;
  readonly inputs: unknown;
  readonly createdAt: Date;
}

export interface QualityStore {
  /** Keeps a round's Test Strength, in place of any that round had. */
  recordTestStrength(record: NewTestStrength): Promise<void>;
  /** An issue's Test Strength in each round it was measured, oldest first. */
  testStrengths(floorId: string, issue: number): Promise<TestStrengthRecord[]>;
  /** Each of a pull request's issues' latest, by issue. */
  testStrengthOf(
    floorId: string,
    pullRequest: number,
  ): Promise<TestStrengthRecord[]>;

  /** Keeps a result, unless the same was measured already (FR-507). */
  recordBudgets(result: NewBudgetResult): Promise<void>;
  /** The result measured for exactly this, if there is one. */
  budgets(key: BudgetKey): Promise<BudgetRecord | undefined>;
  /** Each of a pull request's issues' latest, by issue. */
  budgetsOf(floorId: string, pullRequest: number): Promise<BudgetRecord[]>;
  /** How many of a Floor's pull requests had their page speed measured. */
  speedMeasured(floorId: string): Promise<number>;

  /** Keeps a head's Risk Score, in place of any it had. */
  recordRisk(risk: NewRiskScore): Promise<void>;
  /** A pull request's latest Risk Score, or the one for `headSha`. */
  risk(
    floorId: string,
    pullRequest: number,
    headSha?: string,
  ): Promise<RiskAssessment | undefined>;
  /** What the rules were given for `headSha`, if it was scored. */
  riskInputs(
    floorId: string,
    pullRequest: number,
    headSha: string,
  ): Promise<unknown>;
}

/** The last of each issue in `records`, which are oldest first, by issue. */
const latestByIssue = <Kept extends { readonly issue: number }>(
  records: readonly Kept[],
): Kept[] =>
  [...new Map(records.map((record) => [record.issue, record])).values()].sort(
    (a, b) => a.issue - b.issue,
  );

/** Keeps them in memory: for tests. */
export function memoryQualityStore(): QualityStore {
  const strengths: NewTestStrength[] = [];
  const budgets: NewBudgetResult[] = [];
  const risks: NewRiskScore[] = [];
  const strengthOf = (record: NewTestStrength): TestStrengthRecord => ({
    issue: record.issue,
    pullRequest: record.pullRequest,
    round: record.round,
    headSha: record.headSha,
    checkedSha: record.checkedSha,
    result: record.result,
    createdAt: record.createdAt.toISOString(),
  });
  const budgetOf = (result: NewBudgetResult): BudgetRecord => ({
    issue: result.issue,
    pullRequest: result.pullRequest,
    headSha: result.headSha,
    baseSha: result.baseSha,
    findings: result.findings,
    createdAt: result.createdAt.toISOString(),
  });
  const same = (a: BudgetKey, b: BudgetKey): boolean =>
    a.floorId === b.floorId &&
    a.issue === b.issue &&
    a.headSha === b.headSha &&
    a.baseSha === b.baseSha &&
    a.settings === b.settings;
  return {
    recordTestStrength(record) {
      const at = strengths.findIndex(
        (each) =>
          each.floorId === record.floorId &&
          each.issue === record.issue &&
          each.round === record.round,
      );
      strengths.splice(at === -1 ? strengths.length : at, 1, record);
      return Promise.resolve();
    },
    testStrengths: (floorId, issue) =>
      Promise.resolve(
        strengths
          .filter((each) => each.floorId === floorId && each.issue === issue)
          .sort((a, b) => a.round - b.round)
          .map(strengthOf),
      ),
    testStrengthOf: (floorId, pullRequest) =>
      Promise.resolve(
        latestByIssue(
          strengths
            .filter(
              (each) =>
                each.floorId === floorId && each.pullRequest === pullRequest,
            )
            .sort((a, b) => a.round - b.round),
        ).map(strengthOf),
      ),
    recordBudgets(result) {
      if (!budgets.some((each) => same(each, result))) {
        budgets.push(result);
      }
      return Promise.resolve();
    },
    budgets(key) {
      const found = budgets.find((each) => same(each, key));
      return Promise.resolve(found === undefined ? undefined : budgetOf(found));
    },
    budgetsOf: (floorId, pullRequest) =>
      Promise.resolve(
        latestByIssue(
          budgets.filter(
            (each) =>
              each.floorId === floorId && each.pullRequest === pullRequest,
          ),
        ).map(budgetOf),
      ),
    speedMeasured: (floorId) =>
      Promise.resolve(
        new Set(
          budgets
            .filter((each) => each.floorId === floorId && each.speedMeasured)
            .map(({ pullRequest }) => pullRequest),
        ).size,
      ),
    recordRisk(risk) {
      const at = risks.findIndex(
        (each) =>
          each.floorId === risk.floorId &&
          each.pullRequest === risk.pullRequest &&
          each.assessment.headSha === risk.assessment.headSha,
      );
      if (at !== -1) {
        risks.splice(at, 1);
      }
      risks.push(risk);
      return Promise.resolve();
    },
    risk: (floorId, pullRequest, headSha) =>
      Promise.resolve(
        risks.findLast(
          (each) =>
            each.floorId === floorId &&
            each.pullRequest === pullRequest &&
            (headSha === undefined || each.assessment.headSha === headSha),
        )?.assessment,
      ),
    riskInputs: (floorId, pullRequest, headSha) =>
      Promise.resolve(
        risks.find(
          (each) =>
            each.floorId === floorId &&
            each.pullRequest === pullRequest &&
            each.assessment.headSha === headSha,
        )?.inputs,
      ),
  };
}

const toStrength = (
  row: typeof testStrengths.$inferSelect,
): TestStrengthRecord => ({
  issue: row.issue,
  pullRequest: row.pullRequest,
  round: row.round,
  headSha: row.headSha,
  checkedSha: row.checkedSha,
  result: testStrengthResultSchema.parse(row.result),
  createdAt: row.createdAt.toISOString(),
});

const toBudget = (row: typeof budgetResults.$inferSelect): BudgetRecord => ({
  issue: row.issue,
  pullRequest: row.pullRequest,
  headSha: row.headSha,
  baseSha: row.baseSha,
  findings: budgetFindingsSchema.parse(row.findings),
  createdAt: row.createdAt.toISOString(),
});

/** Keeps them in `test_strengths`, `budget_results` and `risk_scores`. */
export function databaseQualityStore(db: Database): QualityStore {
  return {
    async recordTestStrength(record) {
      const { floorId, issue, round, ...rest } = record;
      await db
        .insert(testStrengths)
        .values({ floorId, issue, round, ...rest })
        .onConflictDoUpdate({
          target: [
            testStrengths.floorId,
            testStrengths.issue,
            testStrengths.round,
          ],
          set: rest,
        });
    },
    async testStrengths(floorId, issue) {
      const rows = await db
        .select()
        .from(testStrengths)
        .where(
          and(
            eq(testStrengths.floorId, floorId),
            eq(testStrengths.issue, issue),
          ),
        )
        .orderBy(asc(testStrengths.round));
      return rows.map(toStrength);
    },
    async testStrengthOf(floorId, pullRequest) {
      const rows = await db
        .select()
        .from(testStrengths)
        .where(
          and(
            eq(testStrengths.floorId, floorId),
            eq(testStrengths.pullRequest, pullRequest),
          ),
        )
        .orderBy(asc(testStrengths.round));
      return latestByIssue(rows.map(toStrength));
    },
    async recordBudgets(result) {
      await db.insert(budgetResults).values(result).onConflictDoNothing();
    },
    async budgets(key) {
      const [row] = await db
        .select()
        .from(budgetResults)
        .where(
          and(
            eq(budgetResults.floorId, key.floorId),
            eq(budgetResults.issue, key.issue),
            eq(budgetResults.headSha, key.headSha),
            eq(budgetResults.baseSha, key.baseSha),
            eq(budgetResults.settings, key.settings),
          ),
        );
      return row === undefined ? undefined : toBudget(row);
    },
    async budgetsOf(floorId, pullRequest) {
      const rows = await db
        .select()
        .from(budgetResults)
        .where(
          and(
            eq(budgetResults.floorId, floorId),
            eq(budgetResults.pullRequest, pullRequest),
          ),
        )
        .orderBy(asc(budgetResults.createdAt));
      return latestByIssue(rows.map(toBudget));
    },
    async speedMeasured(floorId) {
      const pullRequests = db
        .selectDistinct({ pullRequest: budgetResults.pullRequest })
        .from(budgetResults)
        .where(
          and(
            eq(budgetResults.floorId, floorId),
            eq(budgetResults.speedMeasured, true),
          ),
        )
        .as("measured");
      const [row] = await db.select({ many: count() }).from(pullRequests);
      return row?.many ?? 0;
    },
    async recordRisk({ floorId, pullRequest, assessment, inputs, createdAt }) {
      const { headSha, ...rest } = assessment;
      await db
        .insert(riskScoreTable)
        .values({ floorId, pullRequest, headSha, ...rest, inputs, createdAt })
        .onConflictDoUpdate({
          target: [
            riskScoreTable.floorId,
            riskScoreTable.pullRequest,
            riskScoreTable.headSha,
          ],
          set: { ...rest, inputs, createdAt },
        });
    },
    async risk(floorId, pullRequest, headSha) {
      const [row] = await db
        .select()
        .from(riskScoreTable)
        .where(
          and(
            eq(riskScoreTable.floorId, floorId),
            eq(riskScoreTable.pullRequest, pullRequest),
            ...(headSha === undefined
              ? []
              : [eq(riskScoreTable.headSha, headSha)]),
          ),
        )
        .orderBy(desc(riskScoreTable.createdAt))
        .limit(1);
      return row === undefined ? undefined : riskAssessmentSchema.parse(row);
    },
    async riskInputs(floorId, pullRequest, headSha) {
      const [row] = await db
        .select({ inputs: riskScoreTable.inputs })
        .from(riskScoreTable)
        .where(
          and(
            eq(riskScoreTable.floorId, floorId),
            eq(riskScoreTable.pullRequest, pullRequest),
            eq(riskScoreTable.headSha, headSha),
          ),
        );
      return row?.inputs;
    },
  };
}
