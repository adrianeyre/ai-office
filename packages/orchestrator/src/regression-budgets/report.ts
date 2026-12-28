import {
  blockedBudgets,
  budgetKindNames,
  type BudgetFinding,
  type BudgetResult,
} from "@ai-office/shared";

import type { QaFailure } from "../qa/report.ts";

// The Regression Budgets in words: in QA's comment, and in the coder's
// Handoff when one is over (their PRD, FR-554, FR-557).

const verdicts: Record<BudgetFinding["verdict"], string> = {
  within: "Within",
  warning: "Warning",
  blocked: "**Over**",
  not_measured: "Not measured",
};

/** Their part of QA's comment on the pull request (FR-557). */
export const budgetsComment = ({
  baseSha,
  findings,
}: BudgetResult): readonly string[] => [
  "",
  "### Regression Budgets",
  "",
  `Against \`${baseSha.slice(0, 7)}\`, the commit of the default branch it was made from.`,
  "",
  ...findings.flatMap(({ verdict, text, causes }) => [
    `- ${verdicts[verdict]}: ${text}`,
    ...causes.map((cause) => `  - ${cause}`),
  ]),
];

/** What fails the round (FR-554): each budget it is over, with its causes. */
export const budgetFailures = (result: BudgetResult): QaFailure[] =>
  blockedBudgets(result).map(({ kind, text, causes }) => ({
    what: `${budgetKindNames[kind]} is over this Floor's Regression Budget. ${text}`,
    causes,
  }));
