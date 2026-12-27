import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  bottleneckReportErrorCodes,
  verdictText,
  type BottleneckReport,
  type IssueSize,
  type ScorecardOutcome,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createAgents, type Agents } from "../agents/agents.ts";
import { createFloors, type Floors } from "../floors/floors.ts";
import { createNotices } from "../notices/notices.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  createBottleneckReports,
  type BottleneckReportsService,
} from "./bottleneck-reports.ts";

// The Bottleneck Report (its own PRD, §5 and §7), over events published as
// AI Office's flows publish them: the five scenarios, a restart on a
// Monday, and what applying and putting back do.

const repository = "adrianeyre/web-shop";
const floorId = "web-shop";
const hour = 60 * 60_000;
const day = 24 * hour;
/** A Monday, 00:00 in the Office's time zone (UTC here). */
const monday = Date.parse("2026-10-05T00:00:00Z");
const week = (number: number): number => monday + number * 7 * day;

interface Issue {
  /** When it was picked up. */
  readonly at: number;
  /** Hours waited for each before it was worked for `workHours`. */
  readonly work?: number;
  readonly qa?: number;
  readonly owner?: number;
  readonly workHours?: number;
  readonly size?: IssueSize;
  readonly outcome?: ScorecardOutcome;
  /** QA sends it back this many times. */
  readonly sentBack?: number;
}

interface Setup {
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly floors: Floors;
  readonly agents: Agents;
  readonly reports: BottleneckReportsService;
  readonly clock: { now: number };
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  /** Another over the same stores, as after a restart. */
  again(): BottleneckReportsService;
  works(issue: Issue): Promise<number>;
  /** Moves on to a time, and writes what is due. */
  runAt(time: number): Promise<BottleneckReport[]>;
  list(): Promise<BottleneckReport[]>;
}

async function setUp(
  stores: OfficeStores = memoryStores(),
  eventStore = memoryEventStore() as Parameters<
    typeof createEventBus
  >[0]["store"],
): Promise<Setup> {
  const clock = { now: monday - 60 * day };
  const now = () => new Date(clock.now);
  const bus = createEventBus({ store: eventStore, now });
  const github = createFakeGitHub({ now });
  github.installRepository(repository);
  github.pushCommit(repository, "main", { files: { "README.md": "Shop\n" } });
  const floors = createFloors({
    store: stores.floors,
    github,
    events: bus,
    agents: stores.agents,
    now,
  });
  await floors.add(repository);
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events: bus,
    roles: stores.roles,
    now,
  });
  const team = await stores.agents.list(floorId);
  const at = (stage: string) => {
    const found = team.find((agent) => agent.stage === stage);
    if (found === undefined) {
      throw new Error(`A new Floor has an Agent at ${stage}.`);
    }
    return found;
  };
  const people = {
    "needs-work": at("work"),
    "needs-review": at("review"),
    "needs-qa": at("qa"),
  };
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const errors: unknown[] = [];
  const service = () =>
    createBottleneckReports({
      store: stores.bottleneckReports,
      floors: stores.floors,
      agents: stores.agents,
      roles: stores.roles,
      scorecards: stores.scorecards,
      events: bus,
      notices: createNotices({ store: stores.notices, events: bus, now }),
      // A thousand tokens an hour, at a cent.
      usage: (_floor, _issue, from, to) => {
        const hours = (to.getTime() - from.getTime()) / hour;
        return Promise.resolve({
          tokens: Math.round(hours * 1000),
          estimatedCostUsd: hours / 100,
        });
      },
      timeZone: () => Promise.resolve("UTC"),
      settings: { floors, agents },
      now,
      onError: (error) => errors.push(error),
    });
  const reports = service();
  let nextIssue = 100;
  const list = async () => (await reports.list(floorId)).reports;
  return {
    stores,
    bus,
    floors,
    agents,
    reports,
    clock,
    published,
    errors,
    again: service,
    list,
    async runAt(time) {
      clock.now = time;
      await reports.runDue();
      expect(errors).toEqual([]);
      return list();
    },
    async works(issue) {
      const number = nextIssue++;
      const back = clock.now;
      const base = { version: 1, floorId, issue: number } as const;
      const url = `https://github.com/${repository}/issues/${String(number)}`;
      clock.now = issue.at;
      const move = (from: string | null, to: string | null, agentId?: string) =>
        bus.publish({
          type: "issue.label_changed",
          ...base,
          from,
          to,
          ...(agentId === undefined ? {} : { agentId }),
        });
      const stage = async (
        label: keyof typeof people,
        waited: number,
        next: string,
      ) => {
        clock.now += waited * hour;
        await move(null, "in-progress", people[label].id);
        clock.now += (issue.workHours ?? 1) * hour;
        await move(label, next, people[label].id);
        await move("in-progress", null, people[label].id);
      };
      await bus.publish({ type: "issue.picked_up", ...base, title: "It", url });
      await move(null, "needs-work");
      for (let round = 0; round <= (issue.sentBack ?? 0); round += 1) {
        await stage("needs-work", issue.work ?? 0, "needs-review");
        await stage("needs-review", 0, "needs-qa");
        await bus.publish({
          type: "qa.reported",
          ...base,
          agentId: people["needs-qa"].id,
          pullRequest: number + 1000,
          round: round + 1,
          result: "pass",
          url,
        });
        await stage(
          "needs-qa",
          issue.qa ?? 0,
          round < (issue.sentBack ?? 0) ? "needs-work" : "ready-to-merge",
        );
      }
      await bus.publish({
        type: "notice.raised",
        version: 1,
        noticeId: `approve-${String(number)}`,
        kind: "action",
        title: "Awaiting your approval",
        floorId,
        issue: number,
      });
      clock.now += (issue.owner ?? 0) * hour;
      const endedAt = new Date(clock.now);
      await stores.scorecards.record(
        floorId,
        number,
        Object.values(people).map((agent) => ({
          floorId,
          issue: number,
          agentId: agent.id,
          agentName: agent.name,
          role: agent.role,
          stage: agent.stage ?? "work",
          contractor: false,
          model: "claude-opus-5-6",
          size: issue.size ?? "small",
          outcome: issue.outcome ?? "merged",
          roundsToApproval: 1,
          qaRoundsFailed: 0,
          stalls: 0,
          failures: 0,
          roundsReviewed: 0,
          blockingComments: 0,
          unprovenComments: 0,
          proofsHeld: 0,
          planFindingsRaised: 0,
          planFindingsAccepted: 0,
          premiseRounds: 0,
          premiseRoundsResolved: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          endedAt,
        })),
      );
      clock.now = Math.max(back, clock.now);
      return number;
    },
  };
}

/** `count` issues picked up through a week, half a day apart. */
const during = async (
  s: Setup,
  from: number,
  count: number,
  issue: Omit<Issue, "at">,
): Promise<void> => {
  for (let index = 0; index < count; index += 1) {
    await s.works({ ...issue, at: from + index * 12 * hour });
  }
};

const suggestQa = async (s: Setup): Promise<BottleneckReport> => {
  await during(s, week(-1), 10, { qa: 9 });
  const [report] = await s.runAt(week(0) + hour);
  if (report === undefined) {
    throw new Error("A report is written.");
  }
  return report;
};

const applyOne = async (s: Setup): Promise<BottleneckReport> => {
  const report = await suggestQa(s);
  return s.reports.apply(floorId, report.id);
};

const waitingForQa = async (s: Setup): Promise<void> => {
  const report = await suggestQa(s);
  expect(report).toMatchObject({
    week: "2026-09-28",
    tooFew: false,
    canApply: true,
    suggestion: { kind: "add_agent", aimsAt: "qa", role: "qa", from: 1, to: 2 },
    figures: {
      issues: 10,
      totalMs: 10 * 12 * hour,
      waiting: { qa: { medianMs: 9 * hour, totalMs: 90 * hour } },
      working: {
        work: { medianMs: hour, totalMs: 10 * hour },
        review: { medianMs: hour },
        qa: { medianMs: hour },
      },
      unknownMs: 0,
      rework: { issues: 0, tokens: 0 },
    },
  });
  expect(report.suggestion?.why).toContain("9 hours");

  const applied = await s.reports.apply(floorId, report.id);
  expect(applied).toMatchObject({
    canApply: false,
    applied: { eventId: null, standing: true, judged: false },
  });
  const qa = (await s.stores.agents.list(floorId)).filter(
    ({ role }) => role === "qa",
  );
  expect(qa).toHaveLength(2);
  expect(s.published).toContainEqual(
    expect.objectContaining({ type: "bottleneck_report.applied" }),
  );
  await expect(s.reports.apply(floorId, report.id)).rejects.toMatchObject({
    code: bottleneckReportErrorCodes.cannotApply,
  });

  // Put back: the Agent goes, and the others stay.
  const back = await s.reports.removeAdded(floorId, report.id);
  expect(back.applied?.standing).toBe(false);
  expect(
    (await s.stores.agents.list(floorId)).filter(({ role }) => role === "qa"),
  ).toHaveLength(1);
};

const helped = async (s: Setup): Promise<void> => {
  await applyOne(s);
  await during(s, week(0) + day, 5, { qa: 2 });
  // One week on: too soon, and nothing new is suggested meanwhile.
  const [first] = await s.runAt(week(1));
  expect(first).toMatchObject({ verdict: null, suggestion: null });
  expect(first?.noSuggestion).toContain("still to be judged");
  await during(s, week(1), 7, { qa: 2 });
  // The second Monday is not two full weeks after it was applied at 01:00.
  expect((await s.runAt(week(2)))[0]?.verdict).toBeNull();
  const [judged, , , before] = await s.runAt(week(3));
  expect(judged?.verdict).toMatchObject({
    outcome: "helped",
    beforeMs: 9 * hour,
    afterMs: 2 * hour,
    issuesBefore: 10,
    issuesAfter: 12,
  });
  if (judged?.verdict) {
    expect(verdictText(judged.verdict)).toContain(
      "it helped. Waiting for QA went from 9 hours to 2 hours, over 10 issues before and 12 after.",
    );
  }
  expect(before?.applied?.judged).toBe(true);
};

describe("the scenarios, in memory", () => {
  it("says where issues waited, suggests one Agent more, and puts it back (scenario 1)", async () => {
    await waitingForQa(await setUp());
  });
  it("later says that it helped (scenario 2)", async () => {
    await helped(await setUp());
  });
});

describe("the scenarios, in Postgres", () => {
  const over = (db: Parameters<typeof databaseStores>[0]) =>
    setUp(databaseStores(db), databaseEventStore(db));
  postgresTest("scenario 1", async ({ database }) => {
    await waitingForQa(await over(database.db));
  });
  postgresTest("scenario 2", async ({ database }) => {
    await helped(await over(database.db));
  });
});

it("cannot tell after six weeks with too few issues (scenario 3)", async () => {
  const s = await setUp();
  await applyOne(s);
  await during(s, week(1), 6, { qa: 2 });
  for (let at = 1; at <= 6; at += 1) {
    expect((await s.runAt(week(at)))[0]?.verdict).toBeNull();
  }
  const [last] = await s.runAt(week(7));
  expect(last?.verdict).toMatchObject({
    outcome: "cannot_tell",
    issuesBefore: 10,
    issuesAfter: 6,
  });
  // It is judged once, and suggestions may be made again.
  expect((await s.runAt(week(8)))[0]).toMatchObject({
    verdict: null,
    noSuggestion: "There was too little work to compare.",
  });
});

it("says that a quiet week had too little work (scenario 4)", async () => {
  const s = await setUp();
  await during(s, week(-1), 2, { qa: 40 });
  // Handed to the Owner is not finished.
  await s.works({ at: week(-1), outcome: "handed_to_owner" });
  const [report] = await s.runAt(week(0));
  expect(report).toMatchObject({
    tooFew: true,
    figures: { issues: 2 },
    suggestion: null,
    noSuggestion: "There was too little work to compare.",
  });
  expect(s.published).toContainEqual(
    expect.objectContaining({
      type: "notice.raised",
      kind: "info",
      title:
        "web-shop's Bottleneck Report: too little work last week to compare",
    }),
  );
});

it("suggests nothing when issues waited for the Owner (scenario 5)", async () => {
  const s = await setUp();
  await during(s, week(-1), 8, { owner: 20, qa: 1 });
  const [report] = await s.runAt(week(0));
  expect(report).toMatchObject({
    suggestion: null,
    figures: { waiting: { owner: { medianMs: 20 * hour } } },
  });
  expect(report?.noSuggestion).toBe(
    "Issues waited longest for the Owner: 20 hours for the middle one, and 83% of all their time. No setting would change that.",
  );
});

it("writes a week's report once, across restarts, and later when it was not running on Monday", async () => {
  const s = await setUp();
  await during(s, week(-1), 6, { qa: 9 });
  s.clock.now = week(0);
  await Promise.all([s.reports.runDue(), s.again().runDue()]);
  await s.again().runDue();
  expect(await s.list()).toHaveLength(1);
  expect(
    s.published.filter(({ type }) => type === "bottleneck_report.written"),
  ).toHaveLength(1);
  // Started again on the Wednesday after next.
  const late = s.again();
  s.clock.now = week(1) + 2 * day;
  await late.runDue();
  expect((await s.list()).map(({ week: began }) => began)).toEqual([
    "2026-10-05",
    "2026-09-28",
  ]);
  expect(s.errors).toEqual([]);
});

it("counts a send-back as rework, with its rounds, tokens and cost", async () => {
  const s = await setUp();
  await during(s, week(-1), 5, { qa: 1, sentBack: 1 });
  const [report] = await s.runAt(week(0));
  // Sent back, it is worked, reviewed, waits for QA and is checked again.
  expect(report?.figures.rework).toEqual({
    issues: 5,
    reviewRounds: 0,
    qaRounds: 5,
    designRounds: 0,
    ms: 5 * 4 * hour,
    tokens: 20_000,
    costUsd: 0.2,
  });
});

describe("applying a setting", () => {
  const limited = async (): Promise<[Setup, BottleneckReport]> => {
    const s = await setUp();
    await s.floors.updateSettings(floorId, { concurrencyLimit: 1 });
    // While one is worked for ten hours, the others wait for a coder.
    for (let index = 0; index < 6; index += 1) {
      await s.works({ at: week(-1) + index * day, work: 10 });
      await s.works({ at: week(-1) + index * day, work: 10 });
      await s.works({ at: week(-1) + index * day, workHours: 10 });
    }
    const [report] = await s.runAt(week(0) + hour);
    if (report === undefined) {
      throw new Error("A report is written.");
    }
    return [s, report];
  };

  it("raises the concurrency limit by an event that puts it back", async () => {
    const [s, report] = await limited();
    expect(report.suggestion).toMatchObject({
      kind: "concurrency_limit",
      from: 1,
      to: 2,
    });
    const { applied } = await s.reports.apply(floorId, report.id);
    expect((await s.floors.get(floorId)).concurrencyLimit).toBe(2);
    const [event] = await s.bus.history({
      filter: { types: ["config.changed"] },
      limit: 1,
    });
    expect(applied).toMatchObject({ eventId: event?.id, standing: true });

    // Put back, so the next report cannot tell, and says why.
    s.clock.now += hour;
    await s.floors.updateSettings(floorId, { concurrencyLimit: 1 });
    const [next] = await s.runAt(week(1));
    expect(next?.verdict).toMatchObject({
      outcome: "cannot_tell",
      reason: "It was put back or changed again since.",
    });
  });

  it("cannot tell of one that was changed and changed back", async () => {
    const [s, report] = await limited();
    await s.reports.apply(floorId, report.id);
    s.clock.now += hour;
    await s.floors.updateSettings(floorId, { concurrencyLimit: 9 });
    await s.floors.updateSettings(floorId, { concurrencyLimit: 2 });
    expect((await s.runAt(week(1)))[0]?.verdict?.outcome).toBe("cannot_tell");
  });

  it("is refused when the setting has changed since, or a newer report is out", async () => {
    const [s, report] = await limited();
    await s.floors.updateSettings(floorId, { concurrencyLimit: 5 });
    await expect(s.reports.apply(floorId, report.id)).rejects.toMatchObject({
      message: expect.stringContaining("has changed since") as string,
    });
    expect((await s.floors.get(floorId)).concurrencyLimit).toBe(5);
    await s.floors.updateSettings(floorId, { concurrencyLimit: 1 });
    await s.runAt(week(1));
    await expect(s.reports.apply(floorId, report.id)).rejects.toMatchObject({
      message: expect.stringContaining("newer report") as string,
    });
    await expect(s.reports.apply(floorId, 999)).rejects.toMatchObject({
      code: bottleneckReportErrorCodes.notFound,
    });
  });
});
