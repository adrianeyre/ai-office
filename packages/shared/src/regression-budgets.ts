import { z } from "zod";

// Regression Budgets (their own PRD): what a pull request does to the size,
// accessibility and speed of the product, against the default branch it was
// made from. The server and the web app share these.

/** The most pages measured (FR-500). */
export const maxBudgetPages = 10;
export const defaultBudgetPages = ["/"] as const;
export const defaultBundlePercent = 5;
export const defaultBundleKb = 10;

const command = z
  .string()
  .max(4000, { error: "Use at most 4000 characters for a command." });
export const budgetBuildCommandSchema = command;

/** Where the build leaves its files, from the top of the repository. */
export const budgetBuildOutputSchema = z
  .string()
  .trim()
  .max(255, { error: "Use at most 255 characters for the build's folder." })
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.split("/").includes("..") &&
      !/[\n\r\0]/.test(path),
    { error: "The build's folder is a path inside the repository." },
  );

export const budgetPagesSchema = z
  .array(
    z
      .string()
      .trim()
      .regex(/^\/(?!\/)[^\s\\]*$/, {
        error: "A page is a path, such as /basket.",
      })
      .max(255, { error: "Use at most 255 characters for a page." }),
  )
  .min(1, { error: "Name at least one page to measure." })
  .max(maxBudgetPages, {
    error: `Name at most ${String(maxBudgetPages)} pages to measure.`,
  })
  .refine((pages) => new Set(pages).size === pages.length, {
    error: "Name each page once.",
  });

export const bundlePercentSchema = z
  .number({ error: "The bundle limit is a percentage." })
  .min(0, { error: "The bundle limit is at least 0%." })
  .max(100, { error: "The bundle limit is at most 100%." });
export const bundleKbSchema = z
  .number({ error: "The bundle limit is a number of kB." })
  .int({ error: "The bundle limit is a whole number of kB." })
  .min(0, { error: "The bundle limit is at least 0 kB." })
  .max(100_000, { error: "The bundle limit is at most 100,000 kB." });

/** How many pull requests are measured before page speed may block (FR-505). */
export const speedBlocksAfter = 20;
/** How often each page is loaded on each side (FR-504). */
export const speedLoads = 5;
/** A page is slower past both of these (FR-504). */
export const speedPercent = 20;
export const speedMs = 200;

export const budgetKinds = ["bundle", "accessibility", "speed"] as const;
export type BudgetKind = (typeof budgetKinds)[number];
export const budgetKindNames: Record<BudgetKind, string> = {
  bundle: "Bundle size",
  accessibility: "Accessibility",
  speed: "Page speed",
};

export const budgetVerdicts = [
  "within",
  "warning",
  "blocked",
  "not_measured",
] as const;

export const budgetFindingSchema = z.object({
  kind: z.enum(budgetKinds),
  verdict: z.enum(budgetVerdicts),
  /** What was measured on each side, in words. */
  text: z.string().min(1).max(1000),
  /** What caused it: files, or pages and elements. */
  causes: z.array(z.string().max(500)).max(20),
});
export type BudgetFinding = z.infer<typeof budgetFindingSchema>;

export const budgetFindingsSchema = z.array(budgetFindingSchema).max(3);

/** A pull request against the default branch, measured. */
export const budgetResultSchema = z.object({
  /** The commit measured, and the default branch's it is held against. */
  headSha: z.string().min(1),
  baseSha: z.string().min(1),
  findings: budgetFindingsSchema,
});
export type BudgetResult = z.infer<typeof budgetResultSchema>;

export const budgetRecordSchema = budgetResultSchema.extend({
  issue: z.number().int().positive(),
  pullRequest: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type BudgetRecord = z.infer<typeof budgetRecordSchema>;

/** What blocks, if anything does. */
export const blockedBudgets = (
  result: Pick<BudgetResult, "findings">,
): BudgetFinding[] =>
  result.findings.filter(({ verdict }) => verdict === "blocked");

/** The body of `GET /api/floors/:floorId/regression-budgets`. */
export const budgetOverviewSchema = z.object({
  /** How many pull requests had their page speed measured. */
  speedMeasured: z.number().int().min(0),
});
export type BudgetOverview = z.infer<typeof budgetOverviewSchema>;
