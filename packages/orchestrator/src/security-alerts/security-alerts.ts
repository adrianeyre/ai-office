import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import type {
  GitHubApp,
  Issue,
  RepositoryClient,
  SecurityAlert,
} from "@ai-office/github";
import {
  alertKinds,
  createRedactor,
  intakeLabel,
  isPipelineStage,
  securityAlertLabel,
  securityAlertLabels,
  severityLabel,
  type AlertKind,
  type Redactor,
  type SecurityAlertOverview,
} from "@ai-office/shared";

import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { Notices } from "../notices/notices.ts";
import { createRounds } from "../rounds.ts";
import {
  addedComment,
  alertIssueBody,
  alertIssueTitle,
  alertMarker,
  bySeverity,
  groupAlerts,
  worse,
  type AlertGroup,
} from "./group.ts";
import type {
  AlertIssueRecord,
  AlertRecord,
  SecurityAlertStore,
} from "./store.ts";

// Security Alerts (Security alerts PRD, FR-342 to FR-351): once an hour,
// each Floor in use has GitHub's open alerts on its repository read, and an
// issue filed for each package, or each code-scanning rule in a file, most
// severe first.
//
// - **They wait for the Owner.** An issue is labelled `security-alert` and
//   its severity, never `ai-office`, so intake does not take it until the
//   Owner labels it, as with a Sweep's.
// - **No alert has two issues.** An issue and its alerts are kept before it
//   is filed, and its text carries the issue's own id. One interrupted
//   between the two is found again by it, and not filed again.
// - **What cannot be read closes nothing.** Only a reading that worked says
//   which alerts are no longer open.

/** The most issues one reading files (FR-347). */
export const maxFiledPerReading = 20;

const hourMs = 60 * 60 * 1000;

export interface SecurityAlertsOptions {
  readonly store: SecurityAlertStore;
  readonly floors: FloorStore;
  readonly github: GitHubApp;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise">;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly intervalMs?: number;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface SecurityAlerts {
  /** Reads one Floor's alerts now, and files, adds to and closes issues. */
  read(floor: FloorRecord): Promise<void>;
  /** What Floor Settings shows (FR-343, FR-347). */
  overview(floorId: string): Promise<SecurityAlertOverview>;
  /** Reads every Floor now, then every hour, until stopped. */
  start(): void;
  stop(): Promise<void>;
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 500) || "GitHub gave no reason";

/** Whether the Owner has handed it over: its label, or a Stage's, is on it. */
export const handedOver = (issue: Issue): boolean =>
  issue.labels.some(
    (label) => label.toLowerCase() === intakeLabel || isPipelineStage(label),
  );

const same = (
  a: Pick<AlertRecord, "kind" | "number">,
  b: Pick<AlertRecord, "kind" | "number">,
): boolean => a.kind === b.kind && a.number === b.number;

export function createSecurityAlerts(
  options: SecurityAlertsOptions,
): SecurityAlerts {
  const { store, floors, github, events, notices } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** Reads each kind; only those that worked are answered. */
  const readAlerts = async (
    floor: FloorRecord,
    repository: RepositoryClient,
  ): Promise<Map<AlertKind, readonly SecurityAlert[]>> => {
    const before = await store.reads(floor.id);
    const alerts = new Map<AlertKind, readonly SecurityAlert[]>();
    for (const kind of alertKinds) {
      try {
        const read = await repository.securityAlerts(kind);
        if (read.status === "read") {
          alerts.set(kind, read.alerts);
        }
        await store.setRead(floor.id, {
          kind,
          status: read.status === "read" ? "working" : read.status,
          reason: "",
          readAt: now(),
        });
      } catch (error) {
        const reason = redactor.redactText(reasonOf(error));
        await store.setRead(floor.id, {
          kind,
          status: "failed",
          reason,
          readAt: now(),
        });
        // Once, not every hour it goes on failing.
        if (before.find((each) => each.kind === kind)?.status !== "failed") {
          await events.publish({
            type: "security_alert.read_failed",
            version: 1,
            floorId: floor.id,
            kind,
            reason,
          });
        }
      }
    }
    return alerts;
  };

  const file = async (
    floor: FloorRecord,
    repository: RepositoryClient,
    id: string,
    group: AlertGroup,
  ): Promise<void> => {
    for (const label of securityAlertLabels) {
      await repository.ensureLabel(label);
    }
    const issue = await repository.createIssue({
      title: alertIssueTitle(group),
      body: alertIssueBody(redactor, id, group),
      labels: [securityAlertLabel, severityLabel(group.severity)],
    });
    await filed(floor, id, group, issue);
  };

  const filed = async (
    floor: FloorRecord,
    id: string,
    group: Pick<AlertGroup, "severity" | "subject" | "alerts">,
    issue: Issue,
  ): Promise<void> => {
    await store.update(id, { issue: issue.number, url: issue.htmlUrl });
    await events.publish({
      type: "security_alert.filed",
      version: 1,
      floorId: floor.id,
      issue: issue.number,
      url: issue.htmlUrl,
      severity: group.severity,
      subject: group.subject,
      alerts: group.alerts.length,
    });
  };

  /** Finishes what a restart, or GitHub, stopped being filed. */
  const finishFiling = async (
    floor: FloorRecord,
    repository: RepositoryClient,
    record: AlertIssueRecord,
    open: ReadonlyMap<AlertKind, readonly SecurityAlert[]>,
  ): Promise<void> => {
    const marker = alertMarker(record.id);
    const found = (
      await repository.listIssues({
        labels: [securityAlertLabel],
        state: "all",
      })
    ).find(({ byApp, body }) => byApp === true && body.includes(marker));
    const alerts = [...open.values()]
      .flat()
      .filter((alert) => record.alerts.some((each) => same(each, alert)));
    if (found !== undefined) {
      await filed(floor, record.id, { ...record, alerts }, found);
      return;
    }
    // What closed meanwhile needs no issue; what is open is grouped again,
    // as it is now. An unreadable kind leaves the record for next time.
    if (record.alerts.every(({ kind }) => open.has(kind))) {
      await store.remove(record.id);
    }
  };

  /** Adds a group to the issue it has already (FR-346). */
  const addTo = async (
    floor: FloorRecord,
    repository: RepositoryClient,
    record: AlertIssueRecord,
    issue: Issue,
    group: AlertGroup,
  ): Promise<void> => {
    await repository.createComment(
      issue.number,
      addedComment(redactor, group.alerts),
    );
    await store.addAlerts(floor.id, record.id, group.alerts);
    const severity = worse(record.severity, group.severity);
    if (severity !== record.severity) {
      for (const label of securityAlertLabels) {
        await repository.ensureLabel(label);
      }
      await repository.addLabels(issue.number, [severityLabel(severity)]);
      await repository.removeLabel(
        issue.number,
        severityLabel(record.severity),
      );
    }
    await store.update(record.id, { severity, settledAt: null });
    await events.publish({
      type: "security_alert.added",
      version: 1,
      floorId: floor.id,
      issue: issue.number,
      url: issue.htmlUrl,
      severity,
      subject: record.subject,
      alerts: group.alerts.length,
    });
  };

  /** Notes which filed alerts closed or reopened since the last reading. */
  const followFiled = async (
    floor: FloorRecord,
    repository: RepositoryClient,
    open: ReadonlyMap<AlertKind, readonly SecurityAlert[]>,
  ): Promise<void> => {
    for (const record of await store.issues(floor.id)) {
      const isOpen = (alert: AlertRecord): boolean =>
        open.get(alert.kind)?.some((each) => each.number === alert.number) ??
        alert.open;
      const reopened = record.alerts.filter(
        (alert) => !alert.open && isOpen(alert),
      );
      for (const alert of record.alerts) {
        if (alert.open !== isOpen(alert)) {
          await store.setOpen(floor.id, alert, isOpen(alert));
        }
      }
      if (record.issue === null || record.url === null) {
        continue;
      }
      if (reopened.length > 0) {
        const what =
          reopened.length === 1
            ? "A security alert has"
            : `${String(reopened.length)} security alerts have`;
        await repository.createComment(
          record.issue,
          `${what} opened again on GitHub: ${reopened.map(({ number }) => `alert ${String(number)}`).join(", ")}.`,
        );
        await store.update(record.id, { settledAt: null });
        await notices.raise({
          kind: "info",
          title: `${what} opened again: ${record.subject}`,
          floorId: floor.id,
          issue: { number: record.issue, url: record.url },
        });
        continue;
      }
      if (record.settledAt !== null || record.alerts.some(isOpen)) {
        continue;
      }
      const issue = await repository.getIssue(record.issue);
      const closing = issue.state === "open" && !handedOver(issue);
      if (issue.state === "open") {
        await repository.createComment(
          issue.number,
          `None of this issue's security alerts is open on GitHub any more: each was fixed or dismissed.${closing ? " Work had not started, so AI Office is closing this issue." : " Work has started, so AI Office leaves this issue open."}`,
        );
      }
      if (closing) {
        await repository.closeIssue(issue.number);
      }
      await store.update(record.id, { settledAt: now() });
      await events.publish({
        type: "security_alert.settled",
        version: 1,
        floorId: floor.id,
        issue: issue.number,
        url: issue.htmlUrl,
        subject: record.subject,
        closed: closing,
      });
    }
  };

  const readFloor = async (floor: FloorRecord): Promise<void> => {
    const repository = github.repository(floor.repository);
    const open = await readAlerts(floor, repository);
    if (open.size === 0) {
      return;
    }
    for (const record of await store.issues(floor.id)) {
      if (record.issue === null) {
        await finishFiling(floor, repository, record, open);
      }
    }
    await followFiled(floor, repository, open);

    const records = await store.issues(floor.id);
    const kept = records.flatMap(({ alerts }) => alerts);
    const unfiled = [...open.values()]
      .flat()
      .filter(
        (alert) =>
          floor.alertSeverities.includes(alert.severity) &&
          !kept.some((each) => same(each, alert)),
      );
    let filedNow = 0;
    for (const group of groupAlerts(unfiled, redactor)) {
      const record = records.findLast(
        ({ key, issue }) => key === group.key && issue !== null,
      );
      if (record?.issue !== null && record?.issue !== undefined) {
        const issue = await repository.getIssue(record.issue);
        if (issue.state === "open") {
          await addTo(floor, repository, record, issue, group);
          continue;
        }
      }
      if (filedNow === maxFiledPerReading) {
        continue;
      }
      filedNow += 1;
      const id = randomUUID();
      await store.add(
        {
          id,
          floorId: floor.id,
          key: group.key,
          severity: group.severity,
          subject: group.subject,
          createdAt: now(),
        },
        group.alerts,
      );
      await file(floor, repository, id, group);
    }
  };

  // One reading of a Floor at a time, so none files what another is filing.
  const reading = new Map<string, Promise<void>>();
  const read = (floor: FloorRecord): Promise<void> => {
    const before = reading.get(floor.id) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(() => readFloor(floor));
    reading.set(floor.id, next);
    return next;
  };

  const rounds = createRounds({
    async run() {
      try {
        // Archived Floors are not listed.
        for (const floor of await floors.list()) {
          await read(floor).catch((error: unknown) => {
            options.onError?.(error, floor.id);
          });
        }
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? hourMs),
  });

  return {
    read,
    async overview(floorId) {
      const [reads, issues] = await Promise.all([
        store.reads(floorId),
        store.issues(floorId),
      ]);
      return {
        reads: reads.map(({ readAt, ...each }) => ({
          ...each,
          readAt: readAt.toISOString(),
        })),
        issues: issues
          .flatMap((record) => {
            const alerts = record.alerts.filter(({ open }) => open).length;
            return record.issue === null || record.url === null || alerts === 0
              ? []
              : [
                  {
                    issue: record.issue,
                    url: record.url,
                    severity: record.severity,
                    subject: record.subject,
                    alerts,
                    filedAt: record.createdAt.toISOString(),
                  },
                ];
          })
          .sort((a, b) => bySeverity(a, b) || a.issue - b.issue),
      };
    },
    start() {
      rounds.start({ now: true });
    },
    stop: () => rounds.stop(),
  };
}
