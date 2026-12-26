import {
  securityAlertIssues,
  securityAlertReads,
  securityAlerts,
  type Database,
} from "@ai-office/db";
import {
  alertKinds,
  alertReadStatuses,
  alertSeverities,
  type AlertKind,
  type AlertReadStatus,
  type AlertSeverity,
} from "@ai-office/shared";
import { and, asc, eq } from "drizzle-orm";

// Which issue each Security Alert was filed in, and how reading them last
// went (Security alerts PRD, FR-310, FR-312): the `security_alert_issues`,
// `security_alerts` and `security_alert_reads` tables, or memory for tests.

/** An issue for the alerts of one package, or of one rule in one file. */
export interface AlertIssueRecord {
  /** Its own id, which the issue's text carries. */
  readonly id: string;
  readonly floorId: string;
  /** What its alerts share. */
  readonly key: string;
  readonly severity: AlertSeverity;
  readonly subject: string;
  /** Its number on GitHub; null until it has been filed. */
  readonly issue: number | null;
  readonly url: string | null;
  readonly createdAt: Date;
  /** When it was closed, or told that none of its alerts is open. */
  readonly settledAt: Date | null;
  readonly alerts: readonly AlertRecord[];
}

export interface AlertRecord {
  readonly kind: AlertKind;
  readonly number: number;
  /** Whether GitHub had it open when last read. */
  readonly open: boolean;
}

export interface AlertReadRecord {
  readonly kind: AlertKind;
  readonly status: AlertReadStatus;
  readonly reason: string;
  readonly readAt: Date;
}

export type AlertRef = Pick<AlertRecord, "kind" | "number">;

export interface SecurityAlertStore {
  /** The Floor's issues with their alerts, oldest first. */
  issues(floorId: string): Promise<AlertIssueRecord[]>;
  /** Keeps an issue about to be filed, and its alerts, all or none. */
  add(
    issue: Omit<AlertIssueRecord, "issue" | "url" | "settledAt" | "alerts">,
    alerts: readonly AlertRef[],
  ): Promise<void>;
  /** Forgets one that was never filed, and its alerts with it. */
  remove(id: string): Promise<void>;
  /** Puts more alerts, all open, in an issue. */
  addAlerts(
    floorId: string,
    id: string,
    alerts: readonly AlertRef[],
  ): Promise<void>;
  update(
    id: string,
    changes: Partial<
      Pick<AlertIssueRecord, "severity" | "issue" | "url" | "settledAt">
    >,
  ): Promise<void>;
  setOpen(floorId: string, alert: AlertRef, open: boolean): Promise<void>;
  reads(floorId: string): Promise<AlertReadRecord[]>;
  setRead(floorId: string, read: AlertReadRecord): Promise<void>;
}

/** Keeps them in memory: for tests. */
export function memorySecurityAlertStore(): SecurityAlertStore {
  let issues: AlertIssueRecord[] = [];
  const reads = new Map<string, AlertReadRecord>();
  const change = (
    matches: (issue: AlertIssueRecord) => boolean,
    changes: (issue: AlertIssueRecord) => Partial<AlertIssueRecord>,
  ): Promise<void> => {
    issues = issues.map((issue) =>
      matches(issue) ? { ...issue, ...changes(issue) } : issue,
    );
    return Promise.resolve();
  };
  return {
    issues: (floorId) =>
      Promise.resolve(issues.filter((issue) => issue.floorId === floorId)),
    add(issue, alerts) {
      const kept = issues
        .filter(({ floorId }) => floorId === issue.floorId)
        .flatMap((each) => each.alerts);
      if (
        alerts.some(({ kind, number }) =>
          kept.some((each) => each.kind === kind && each.number === number),
        )
      ) {
        return Promise.reject(new Error("An alert is in an issue already."));
      }
      issues.push({
        ...issue,
        issue: null,
        url: null,
        settledAt: null,
        alerts: alerts.map((alert) => ({ ...alert, open: true })),
      });
      return Promise.resolve();
    },
    remove(id) {
      issues = issues.filter((issue) => issue.id !== id);
      return Promise.resolve();
    },
    addAlerts: (_floorId, id, alerts) =>
      change(
        (issue) => issue.id === id,
        (issue) => ({
          alerts: [
            ...issue.alerts,
            ...alerts.map((alert) => ({ ...alert, open: true })),
          ],
        }),
      ),
    update: (id, changes) =>
      change(
        (issue) => issue.id === id,
        () => changes,
      ),
    setOpen: (floorId, { kind, number }, open) =>
      change(
        (issue) => issue.floorId === floorId,
        (issue) => ({
          alerts: issue.alerts.map((alert) =>
            alert.kind === kind && alert.number === number
              ? { ...alert, open }
              : alert,
          ),
        }),
      ),
    reads: (floorId) =>
      Promise.resolve(
        alertKinds.flatMap((kind) => {
          const read = reads.get(`${floorId}\n${kind}`);
          return read === undefined ? [] : [read];
        }),
      ),
    setRead(floorId, read) {
      reads.set(`${floorId}\n${read.kind}`, read);
      return Promise.resolve();
    },
  };
}

const oneOf = <Value extends string>(
  values: readonly Value[],
  value: string,
): Value => {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`Unknown value "${value}" for a Security Alert.`);
  }
  return found;
};

/** Keeps them in the database. */
export function databaseSecurityAlertStore(db: Database): SecurityAlertStore {
  return {
    async issues(floorId) {
      const [rows, alerts] = await Promise.all([
        db
          .select()
          .from(securityAlertIssues)
          .where(eq(securityAlertIssues.floorId, floorId))
          .orderBy(asc(securityAlertIssues.createdAt)),
        db
          .select()
          .from(securityAlerts)
          .where(eq(securityAlerts.floorId, floorId))
          .orderBy(asc(securityAlerts.number)),
      ]);
      return rows.map((row) => ({
        ...row,
        severity: oneOf(alertSeverities, row.severity),
        alerts: alerts
          .filter(({ issueId }) => issueId === row.id)
          .map(({ kind, number, open }) => ({
            kind: oneOf(alertKinds, kind),
            number,
            open,
          })),
      }));
    },
    async add(issue, alerts) {
      await db.transaction(async (tx) => {
        await tx.insert(securityAlertIssues).values(issue);
        await tx.insert(securityAlerts).values(
          alerts.map(({ kind, number }) => ({
            floorId: issue.floorId,
            kind,
            number,
            issueId: issue.id,
            open: true,
          })),
        );
      });
    },
    async remove(id) {
      await db
        .delete(securityAlertIssues)
        .where(eq(securityAlertIssues.id, id));
    },
    async addAlerts(floorId, id, alerts) {
      if (alerts.length > 0) {
        await db.insert(securityAlerts).values(
          alerts.map(({ kind, number }) => ({
            floorId,
            kind,
            number,
            issueId: id,
            open: true,
          })),
        );
      }
    },
    async update(id, changes) {
      await db
        .update(securityAlertIssues)
        .set(changes)
        .where(eq(securityAlertIssues.id, id));
    },
    async setOpen(floorId, { kind, number }, open) {
      await db
        .update(securityAlerts)
        .set({ open })
        .where(
          and(
            eq(securityAlerts.floorId, floorId),
            eq(securityAlerts.kind, kind),
            eq(securityAlerts.number, number),
          ),
        );
    },
    async reads(floorId) {
      const rows = await db
        .select()
        .from(securityAlertReads)
        .where(eq(securityAlertReads.floorId, floorId));
      return alertKinds.flatMap((kind) => {
        const row = rows.find((each) => each.kind === kind);
        return row === undefined
          ? []
          : [
              {
                kind,
                status: oneOf(alertReadStatuses, row.status),
                reason: row.reason,
                readAt: row.readAt,
              },
            ];
      });
    },
    async setRead(floorId, { kind, ...read }) {
      await db
        .insert(securityAlertReads)
        .values({ floorId, kind, ...read })
        .onConflictDoUpdate({
          target: [securityAlertReads.floorId, securityAlertReads.kind],
          set: read,
        });
    },
  };
}
