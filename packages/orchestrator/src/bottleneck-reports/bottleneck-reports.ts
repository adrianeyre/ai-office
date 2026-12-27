import type { EventBus, OfficeEvent, StoredEvent } from "@ai-office/events";
import {
  addDays,
  bottleneckReportErrorCodes,
  dayIn,
  floorErrorCodes,
  giveUpAfterWeeks,
  judgeAfterWeeks,
  minJudgedIssues,
  suggestionText,
  waitingPlaceText,
  waitText,
  wallClockInstant,
  waitingPlaces,
  weekdayOf,
  type BottleneckReport,
  type BottleneckReportErrorCode,
  type BottleneckReports,
  type BottleneckSuggestion,
  type BottleneckVerdict,
  type IssueSize,
  type ReportStage,
} from "@ai-office/shared";

import type { Agents } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import { FloorError } from "../floors/errors.ts";
import type { Floors } from "../floors/floors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { Notices } from "../notices/notices.ts";
import type { RoleStore } from "../roles/store.ts";
import type { ScorecardEntry, ScorecardStore } from "../scorecard/store.ts";
import { courseOf, courseTypes, type Course } from "./course.ts";
import { compareWaits } from "./judge.ts";
import type { BottleneckReportStore, ReportRecord } from "./store.ts";
import { suggest } from "./suggest.ts";
import {
  figuresOf,
  reworkSpans,
  tooFewIssues,
  waitedIn,
  type FinishedIssue,
} from "./week.ts";

// The Bottleneck Report (its own PRD, FR-616 to FR-626): once a week, for
// each Floor in use, where the issues finished in the week before waited
// and what their rework cost. Every figure is a sum over recorded events
// and Gateway requests, and no Model is asked (`course.ts`, `week.ts`).
//
// - **It suggests at most one change** (`suggest.ts`), none while an applied
//   one waits to be judged. The Owner applies it, through the same services
//   as the settings' own pages, so it is checked and recorded as any change
//   is and Put back as one. An added Agent, which is no setting, is put back
//   from the report, by removing it.
// - **A later report judges it** (`judge.ts`): once two full weeks have
//   passed with enough finished issues, or that it cannot tell.
// - **It is due from the start of Monday** in the Office's time zone. When
//   AI Office was not running then, it is written as soon as it is; the
//   database keeps one for each week.

/** How often a due report is looked for. */
export const bottleneckReportPollMs = 60_000;

const weekMs = 7 * 24 * 60 * 60 * 1000;
/** Events read at once. */
const eventsAtOnce = 500;

export class BottleneckReportError extends Error {
  readonly code: BottleneckReportErrorCode;

  constructor(code: BottleneckReportErrorCode, message: string) {
    super(message);
    this.name = "BottleneckReportError";
    this.code = code;
  }
}

/** What requests naming an issue used in a stretch of time. */
export type IssueUsageBetween = (
  floorId: string,
  issue: number,
  from: Date,
  to: Date,
) => Promise<{ readonly tokens: number; readonly estimatedCostUsd: number }>;

export interface BottleneckReportsOptions {
  readonly store: BottleneckReportStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly roles: Pick<RoleStore, "get">;
  /** Which issues finished, and when. */
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly events: Pick<EventBus, "publish" | "history">;
  readonly notices: Pick<Notices, "raise">;
  /** The AI Gateway's request history. */
  readonly usage: IssueUsageBetween;
  /** The Office's time zone: the Owner's profile's. */
  readonly timeZone: () => Promise<string>;
  /** What applies a suggestion: the services behind the settings' pages. */
  readonly settings: {
    readonly floors: Pick<Floors, "updateSettings">;
    readonly agents: Pick<Agents, "update" | "setTeamSize" | "remove">;
  };
  readonly now?: () => Date;
  readonly pollMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface BottleneckReportsService {
  list(floorId: string): Promise<BottleneckReports>;
  /** The Owner applies the newest report's suggestion (FR-623). */
  apply(floorId: string, reportId: number): Promise<BottleneckReport>;
  /** Removes the Agent applying a suggestion added. */
  removeAdded(floorId: string, reportId: number): Promise<BottleneckReport>;
  /** Writes every Floor's report that is due, and resolves once done. */
  runDue(): Promise<void>;
  /** Looks for due reports now and every minute, until stopped. */
  start(): void;
  stop(): Promise<void>;
}

const sameSizes = (a: readonly IssueSize[], b: readonly IssueSize[]): boolean =>
  a.length === b.length && a.every((size) => b.includes(size));

/** The setting a suggestion changes, as `config.changed` events name it. */
const settingKeyOf = {
  concurrency_limit: "concurrencyLimit",
  round_cap: "roundCap",
  agent_sizes: "sizes",
} as const;

export function createBottleneckReports(
  options: BottleneckReportsOptions,
): BottleneckReportsService {
  const { store, events } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown) => options.onError?.(error);

  const refused = (message: string) =>
    new BottleneckReportError(bottleneckReportErrorCodes.cannotApply, message);

  const floorOf = async (
    floorId: string,
    inUse = false,
  ): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (inUse && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };

  /** Every event of these types, oldest first. */
  const allEvents = async (
    filter: {
      readonly floorId: string;
      readonly issue?: number;
      readonly types: readonly OfficeEvent["type"][];
    },
    range: { readonly from?: Date; readonly to?: Date } = {},
  ): Promise<StoredEvent[]> => {
    const pages: StoredEvent[] = [];
    let beforeId: number | undefined;
    for (;;) {
      const page = await events.history({
        filter,
        ...range,
        ...(beforeId === undefined ? {} : { beforeId }),
        limit: eventsAtOnce,
      });
      pages.push(...page);
      beforeId = page.at(-1)?.id;
      if (page.length < eventsAtOnce || beforeId === undefined) {
        return pages.reverse();
      }
    }
  };

  /** The Floor's issues that finished in [`from`, `to`), with their courses. */
  const finishedIn = async (
    floorId: string,
    from: Date,
    to: Date,
  ): Promise<Omit<FinishedIssue, "reworkTokens" | "reworkCostUsd">[]> => {
    const rows = new Map<number, ScorecardEntry[]>();
    for (const entry of await options.scorecards.list(from, to)) {
      // One handed to the Owner is not finished: it may yet be merged.
      if (entry.floorId === floorId && entry.outcome !== "handed_to_owner") {
        rows.set(entry.issue, [...(rows.get(entry.issue) ?? []), entry]);
      }
    }
    const finished: Omit<FinishedIssue, "reworkTokens" | "reworkCostUsd">[] =
      [];
    for (const [issue, entries] of rows) {
      const [entry] = entries;
      if (entry === undefined) {
        continue;
      }
      const course = courseOf(
        await allEvents({ floorId, issue, types: courseTypes }),
        entry.endedAt,
      );
      // Its events are gone, or it was never worked here.
      if (course.stretches.length === 0) {
        continue;
      }
      const roles: Partial<Record<ReportStage, string>> = {};
      for (const { stage, role, contractor } of entries) {
        if (!contractor) {
          roles[stage] ??= role;
        }
      }
      finished.push({ issue, size: entry.size, roles, course });
    }
    return finished;
  };

  const withUsage = async (
    floorId: string,
    issue: Omit<FinishedIssue, "reworkTokens" | "reworkCostUsd">,
  ): Promise<FinishedIssue> => {
    let reworkTokens = 0;
    let reworkCostUsd = 0;
    for (const { from, to } of reworkSpans(issue.course)) {
      const used = await options.usage(
        floorId,
        issue.issue,
        new Date(from),
        new Date(to),
      );
      reworkTokens += used.tokens;
      reworkCostUsd += used.estimatedCostUsd;
    }
    return { ...issue, reworkTokens, reworkCostUsd };
  };

  /** What every issue worked in [`from`, `to`) went through then. */
  const coursesIn = async (
    floorId: string,
    from: Date,
    to: Date,
  ): Promise<Course[]> => {
    const byIssue = new Map<number, StoredEvent[]>();
    for (const stored of await allEvents(
      { floorId, types: ["issue.label_changed"] },
      { from, to },
    )) {
      if (stored.event.type === "issue.label_changed") {
        const { issue } = stored.event;
        byIssue.set(issue, [...(byIssue.get(issue) ?? []), stored]);
      }
    }
    return [...byIssue.values()].map((each) => courseOf(each, to));
  };

  /** The events that changed the setting again, after it was applied. */
  const changedAgain = async (
    floorId: string,
    suggestion: Exclude<BottleneckSuggestion, { kind: "add_agent" }>,
    eventId: number,
    since: Date,
  ): Promise<boolean> => {
    const key = settingKeyOf[suggestion.kind];
    const agentId =
      suggestion.kind === "agent_sizes" ? suggestion.agentId : undefined;
    const changes = await allEvents(
      { floorId, types: ["config.changed"] },
      { from: since },
    );
    return changes.some(
      ({ id, event }) =>
        id > eventId &&
        event.type === "config.changed" &&
        event.agentId === agentId &&
        event.keys.includes(key),
    );
  };

  /** Whether an applied suggestion is still as it was applied. */
  const stands = async (record: ReportRecord): Promise<boolean> => {
    const { floorId, suggestion } = record;
    const floor = await options.floors.get(floorId);
    if (suggestion === null || floor === undefined) {
      return false;
    }
    const team = await options.agents.list(floorId);
    const same = ((): boolean => {
      switch (suggestion.kind) {
        case "concurrency_limit":
          return floor.concurrencyLimit === suggestion.to;
        case "round_cap":
          return floor.roundCap === suggestion.to;
        case "agent_sizes":
          return team.some(
            ({ id, leavingAt, sizes }) =>
              id === suggestion.agentId &&
              leavingAt === null &&
              sameSizes(sizes, suggestion.to),
          );
        case "add_agent":
          return team.some(
            ({ id, leavingAt }) =>
              id === record.appliedAgentId && leavingAt === null,
          );
      }
    })();
    return (
      same &&
      (suggestion.kind === "add_agent" ||
        record.appliedEventId === null ||
        !(await changedAgain(
          floorId,
          suggestion,
          record.appliedEventId,
          new Date((record.appliedAt?.getTime() ?? 0) - 60_000),
        )))
    );
  };

  /** The applied suggestion that no report has judged yet. */
  const awaiting = (
    reports: readonly ReportRecord[],
  ): ReportRecord | undefined =>
    reports.find(
      ({ appliedAt, judgedAt }) => appliedAt !== null && judgedAt === null,
    );

  /** What the report on the week ending at `weekEnd` says of it, if anything. */
  const verdictOn = async (
    record: ReportRecord,
    weekEnd: Date,
  ): Promise<BottleneckVerdict | null> => {
    const { appliedAt, suggestion, floorId } = record;
    if (appliedAt === null || suggestion === null) {
      return null;
    }
    const cannotTell = (
      reason: string,
      issuesBefore = 0,
      issuesAfter = 0,
    ): BottleneckVerdict => ({
      reportId: record.id,
      suggestion,
      outcome: "cannot_tell",
      beforeMs: null,
      afterMs: null,
      issuesBefore,
      issuesAfter,
      reason,
    });
    if (!(await stands(record))) {
      return cannotTell("It was put back or changed again since.");
    }
    // Full weeks alone count: not the one it was applied in.
    const fullWeeks = Math.floor(
      (weekEnd.getTime() - appliedAt.getTime()) / weekMs,
    );
    if (fullWeeks < judgeAfterWeeks) {
      return null;
    }
    const waitsOf = (issues: readonly { readonly course: Course }[]) =>
      issues.map(({ course }) => waitedIn(course, suggestion.aimsAt));
    // As far back as it needs to go to find enough, up to six weeks.
    let before: Awaited<ReturnType<typeof finishedIn>> = [];
    for (
      let weeks = judgeAfterWeeks;
      weeks <= giveUpAfterWeeks && before.length < minJudgedIssues;
      weeks += 1
    ) {
      before = await finishedIn(
        floorId,
        new Date(appliedAt.getTime() - weeks * weekMs),
        appliedAt,
      );
    }
    // Of those after, only ones that began after it: another waited, in
    // part, as things were before.
    const after = (await finishedIn(floorId, appliedAt, weekEnd)).filter(
      ({ course }) => (course.stretches[0]?.from ?? 0) >= appliedAt.getTime(),
    );
    const compared = compareWaits(waitsOf(before), waitsOf(after));
    if (compared !== undefined) {
      return {
        reportId: record.id,
        suggestion,
        ...compared,
        issuesBefore: before.length,
        issuesAfter: after.length,
        reason: "",
      };
    }
    return fullWeeks < giveUpAfterWeeks
      ? null
      : cannotTell(
          `Six weeks on, too few issues have finished: ${String(before.length)} before and ${String(after.length)} after, and it takes ${String(minJudgedIssues)} of each.`,
          before.length,
          after.length,
        );
  };

  const roleNames = async (
    roles: readonly string[],
  ): Promise<(role: string) => string> => {
    const names = new Map(
      await Promise.all(
        [...new Set(roles)].map(
          async (role) =>
            [role, (await options.roles.get(role))?.name ?? role] as const,
        ),
      ),
    );
    return (role) => names.get(role) ?? role;
  };

  /** Writes the report on the week that began on `week`. */
  const write = async (
    floor: FloorRecord,
    week: string,
    timeZone: string,
  ): Promise<void> => {
    const from = wallClockInstant(week, "00:00", timeZone);
    const to = wallClockInstant(addDays(week, 7), "00:00", timeZone);
    const issues: FinishedIssue[] = [];
    for (const each of await finishedIn(floor.id, from, to)) {
      issues.push(await withUsage(floor.id, each));
    }
    const figures = figuresOf(issues);
    const waiting = awaiting(await store.list(floor.id));
    const verdict = waiting === undefined ? null : await verdictOn(waiting, to);

    let suggestion: BottleneckSuggestion | null = null;
    let noSuggestion = "";
    if (waiting !== undefined && verdict === null) {
      noSuggestion =
        "The last change you applied is still to be judged, so nothing new is suggested.";
    } else {
      const agents = await options.agents.list(floor.id);
      // Back to when the first of them began: their waits may reach there.
      const began = Math.min(
        from.getTime(),
        ...issues.map(({ course }) => course.stretches[0]?.from ?? Infinity),
      );
      const suggested = suggest({
        floor,
        agents,
        roleName: await roleNames(agents.map(({ role }) => role)),
        issues,
        figures,
        courses: tooFewIssues(figures)
          ? []
          : await coursesIn(floor.id, new Date(began), to),
        week: { from, to },
      });
      if ("none" in suggested) {
        noSuggestion = suggested.none;
      } else {
        suggestion = suggested.suggestion;
      }
    }

    const written = await store.write({
      floorId: floor.id,
      week,
      writtenAt: now(),
      figures,
      suggestion,
      noSuggestion,
      verdict,
    });
    if (written === undefined) {
      return;
    }
    await events.publish({
      type: "bottleneck_report.written",
      version: 1,
      floorId: floor.id,
      reportId: written.id,
      week,
      issues: figures.issues,
      suggestion: suggestion?.kind ?? null,
      judged: verdict?.outcome ?? null,
    });
    const [longest] = waitingPlaces.toSorted(
      (a, b) => figures.waiting[b].totalMs - figures.waiting[a].totalMs,
    );
    await options.notices.raise({
      kind: "info",
      title: `${floor.name}'s Bottleneck Report: ${
        tooFewIssues(figures) || longest === undefined
          ? "too little work last week to compare"
          : `issues waited longest ${waitingPlaceText(longest)}, ${waitText(figures.waiting[longest].medianMs)} for the middle one`
      }${suggestion === null ? "" : ". It suggests one change"}`.slice(0, 200),
      floorId: floor.id,
    });
  };

  const runDue = async (): Promise<void> => {
    const [floors, timeZone] = await Promise.all([
      options.floors.list(),
      options.timeZone(),
    ]);
    const today = dayIn(now(), timeZone);
    // The Monday this week began on, and the one before.
    const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
    const week = addDays(monday, -7);
    const weekEnd = wallClockInstant(monday, "00:00", timeZone);
    for (const floor of floors) {
      try {
        if (floor.createdAt < weekEnd && !(await store.has(floor.id, week))) {
          await write(floor, week, timeZone);
        }
      } catch (error) {
        report(error);
      }
    }
  };

  const shown = async (
    record: ReportRecord,
    reports: readonly ReportRecord[],
  ): Promise<BottleneckReport> => ({
    id: record.id,
    week: record.week,
    writtenAt: record.writtenAt.toISOString(),
    figures: record.figures,
    tooFew: tooFewIssues(record.figures),
    suggestion: record.suggestion,
    noSuggestion: record.noSuggestion,
    canApply:
      record.suggestion !== null &&
      record.appliedAt === null &&
      reports[0]?.id === record.id,
    applied:
      record.appliedAt === null
        ? null
        : {
            at: record.appliedAt.toISOString(),
            eventId: record.appliedEventId,
            standing: await stands(record),
            judged: record.judgedAt !== null,
          },
    verdict: record.verdict,
  });

  const find = (
    reports: readonly ReportRecord[],
    reportId: number,
  ): ReportRecord => {
    const record = reports.find(({ id }) => id === reportId);
    if (record === undefined) {
      throw new BottleneckReportError(
        bottleneckReportErrorCodes.notFound,
        "There is no such report.",
      );
    }
    return record;
  };

  /** Makes the change; the Agent it added, when it is one. */
  const make = async (
    floor: FloorRecord,
    suggestion: BottleneckSuggestion,
  ): Promise<string | null> => {
    const changedSince = () =>
      refused(
        "That setting has changed since the report was written, so its suggestion no longer fits.",
      );
    const { floors, agents } = options.settings;
    const team = await options.agents.list(floor.id);
    switch (suggestion.kind) {
      case "concurrency_limit":
        if (floor.concurrencyLimit !== suggestion.from) {
          throw changedSince();
        }
        await floors.updateSettings(floor.id, {
          concurrencyLimit: suggestion.to,
        });
        return null;
      case "round_cap":
        if (floor.roundCap !== suggestion.from) {
          throw changedSince();
        }
        await floors.updateSettings(floor.id, { roundCap: suggestion.to });
        return null;
      case "agent_sizes": {
        const agent = team.find(({ id }) => id === suggestion.agentId);
        if (
          agent?.leavingAt !== null ||
          !sameSizes(agent.sizes, suggestion.from)
        ) {
          throw changedSince();
        }
        await agents.update(floor.id, agent.id, { sizes: suggestion.to });
        return null;
      }
      case "add_agent": {
        const staying = team.filter(
          ({ role, leavingAt }) =>
            role === suggestion.role && leavingAt === null,
        ).length;
        if (staying !== suggestion.from) {
          throw changedSince();
        }
        const { added } = await agents.setTeamSize(
          floor.id,
          suggestion.role,
          suggestion.to,
        );
        return added[0]?.id ?? null;
      }
    }
  };

  // One at a time, so a suggestion is never applied twice.
  let previous: Promise<unknown> = Promise.resolve();
  const inTurn = <Value>(act: () => Promise<Value>): Promise<Value> => {
    const answer = previous.then(act);
    previous = answer.catch(() => undefined);
    return answer;
  };

  let timer: NodeJS.Timeout | undefined;
  let polling: Promise<void> = Promise.resolve();
  const poll = (): void => {
    polling = polling.then(runDue).catch(report);
  };
  return {
    async list(floorId) {
      await floorOf(floorId);
      const reports = await store.list(floorId);
      return {
        reports: await Promise.all(
          reports.map((record) => shown(record, reports)),
        ),
      };
    },

    apply: (floorId, reportId) =>
      inTurn(async () => {
        const floor = await floorOf(floorId, true);
        const reports = await store.list(floorId);
        const record = find(reports, reportId);
        const { suggestion } = record;
        if (suggestion === null) {
          throw refused("That report suggests nothing.");
        }
        if (record.appliedAt !== null) {
          throw refused("That suggestion is applied already.");
        }
        if (reports[0]?.id !== record.id) {
          throw refused("A newer report has been written: apply its instead.");
        }
        const [newest] = await events.history({ limit: 1 });
        const appliedAgentId = await make(floor, suggestion);
        const change =
          suggestion.kind === "add_agent"
            ? undefined
            : (
                await events.history({
                  filter: { floorId, types: ["config.changed"] },
                  limit: 20,
                })
              ).find(
                ({ id, event }) =>
                  id > (newest?.id ?? 0) &&
                  event.type === "config.changed" &&
                  event.keys.includes(settingKeyOf[suggestion.kind]),
              );
        const applied = {
          appliedAt: now(),
          appliedEventId: change?.id ?? null,
          appliedAgentId,
        };
        await store.apply(record.id, applied);
        await events.publish({
          type: "bottleneck_report.applied",
          version: 1,
          floorId,
          reportId: record.id,
          change: suggestionText(suggestion),
        });
        return shown({ ...record, ...applied }, reports);
      }),

    removeAdded: (floorId, reportId) =>
      inTurn(async () => {
        await floorOf(floorId, true);
        const reports = await store.list(floorId);
        const record = find(reports, reportId);
        if (record.appliedAgentId === null) {
          throw refused("That report added no Agent.");
        }
        if (!(await stands(record))) {
          throw refused("The Agent it added has gone already.");
        }
        await options.settings.agents.remove(floorId, record.appliedAgentId);
        return shown(record, reports);
      }),

    runDue,
    start() {
      if (timer !== undefined) {
        return;
      }
      poll();
      timer = setInterval(poll, options.pollMs ?? bottleneckReportPollMs);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await polling;
    },
  };
}
