import { z } from "zod";

// Security Alerts (Security alerts PRD, FR-309 to FR-318): GitHub's
// dependency and code-scanning alerts on a Floor's repository, which AI
// Office files as issues. They wait for the Owner to hand them over.

/** How bad an alert is, worst first: the order issues are filed in. */
export const alertSeverities = ["critical", "high", "medium", "low"] as const;
export type AlertSeverity = (typeof alertSeverities)[number];

/** Filed for unless the Floor says otherwise (FR-311). */
export const defaultAlertSeverities: readonly AlertSeverity[] = [
  "critical",
  "high",
];

/** The severities a Floor files issues for; none files nothing. */
export const alertSeveritiesSchema = z
  .array(
    z.enum(alertSeverities, {
      error: "A severity is critical, high, medium or low.",
    }),
  )
  .transform((chosen) =>
    alertSeverities.filter((severity) => chosen.includes(severity)),
  );

export const alertKinds = ["dependency", "code_scanning"] as const;
export type AlertKind = (typeof alertKinds)[number];

/** Each kind as the Owner reads it, and the permission it needs (FR-310). */
export const alertKindNames: Readonly<
  Record<AlertKind, { readonly name: string; readonly permission: string }>
> = {
  dependency: {
    name: "Dependency alerts",
    permission: "Dependabot alerts: Read-only",
  },
  code_scanning: {
    name: "Code scanning alerts",
    permission: "Code scanning alerts: Read-only",
  },
};

/**
 * How reading a kind of alert last went (FR-310): `working`; the App lacks
 * its permission; GitHub has it turned off; or it failed.
 */
export const alertReadStatuses = [
  "working",
  "not_permitted",
  "turned_off",
  "failed",
] as const;
export type AlertReadStatus = (typeof alertReadStatuses)[number];

/** The label on every issue filed for an alert; never `ai-office` (FR-315). */
export const securityAlertLabel = "security-alert";

export const severityLabel = (severity: AlertSeverity): string =>
  `severity:${severity}`;

/** The labels the issues need on a Floor's repository. */
export const securityAlertLabels = [
  {
    name: securityAlertLabel,
    color: "b60205",
    description: "Filed by AI Office for a security alert on GitHub",
  },
  ...(
    [
      ["critical", "b60205"],
      ["high", "d93f0b"],
      ["medium", "fbca04"],
      ["low", "c5def5"],
    ] as const
  ).map(([severity, color]) => ({
    name: severityLabel(severity),
    color,
    description: `A ${severity} security alert`,
  })),
];

/** One issue filed for alerts, as Floor Settings lists it. */
export const securityAlertIssueSchema = z.object({
  issue: z.number().int().positive(),
  url: z.string(),
  severity: z.enum(alertSeverities),
  /** The package, or the rule and file. */
  subject: z.string(),
  /** How many of its alerts are open on GitHub. */
  alerts: z.number().int().min(0),
  filedAt: z.iso.datetime(),
});
export type SecurityAlertIssue = z.infer<typeof securityAlertIssueSchema>;

/** `GET /api/floors/:floorId/security-alerts`. */
export const securityAlertOverviewSchema = z.object({
  reads: z.array(
    z.object({
      kind: z.enum(alertKinds),
      status: z.enum(alertReadStatuses),
      /** Why it failed; empty otherwise. */
      reason: z.string(),
      readAt: z.iso.datetime(),
    }),
  ),
  /** The issues with open alerts, most severe first (FR-314). */
  issues: z.array(securityAlertIssueSchema),
});
export type SecurityAlertOverview = z.infer<typeof securityAlertOverviewSchema>;
