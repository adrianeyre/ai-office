import {
  noTokens,
  type IssueSize,
  type PipelineStage,
  type ScorecardOutcome,
  type TokenUsageRow,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { memoryScorecardStore } from "../scorecard/store.ts";
import type { WorkTime } from "../work/store.ts";
import { createEstimates, levelOf } from "./estimates.ts";

// What an issue of each Size usually takes (Capacity and forecasts PRD,
// FR-230): from the Floor's finished issues, else the Office's, else none.

const now = new Date("2026-12-26T12:00:00Z");
const minute = 60_000;
const daysAgo = (days: number) =>
  new Date(now.getTime() - days * 24 * 60 * minute);

interface Past {
  readonly floorId?: string;
  readonly size?: IssueSize;
  readonly outcome?: ScorecardOutcome;
  readonly endedAt?: Date;
  readonly tokens?: number;
  readonly minutes?: number;
}

/** Estimates over these past issues, each coded and then reviewed. */
async function over(past: readonly Past[]) {
  const scorecards = memoryScorecardStore();
  const rows: TokenUsageRow[] = [];
  const times: WorkTime[] = [];
  const asked: [Date, Date][] = [];
  for (const [index, each] of past.entries()) {
    const issue = index + 1;
    const floorId = each.floorId ?? "web-shop";
    const endedAt = each.endedAt ?? daysAgo(1);
    const base = {
      floorId,
      issue,
      contractor: false,
      model: "claude-sonnet-5-5",
      size: each.size ?? "small",
      outcome: each.outcome ?? "merged",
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
    } as const;
    await scorecards.record(floorId, issue, [
      {
        ...base,
        agentId: "ada",
        agentName: "Ada",
        role: "coder",
        stage: "work",
      },
      {
        ...base,
        agentId: "rex",
        agentName: "Rex",
        role: "reviewer",
        stage: "review",
      },
    ]);
    const tokens = each.tokens ?? 1000;
    const usage = (agentId: string, used: number): TokenUsageRow => ({
      floorId,
      agentId,
      issue,
      ownerTool: null,
      totals: {
        ...noTokens,
        requests: 1,
        tokens: used,
        // Read from cache, which no Token Cap counts.
        cacheReadTokens: 1_000_000,
      },
    });
    rows.push(usage("ada", tokens * 0.75), usage("rex", tokens * 0.25));
    const time = (stage: PipelineStage, minutes: number): WorkTime => ({
      floorId,
      issue,
      stage,
      agentId: null,
      status: "finished",
      firstStartedAt: daysAgo(120),
      finishedAt: endedAt,
      workedMs: minutes * minute,
    });
    const minutes = each.minutes ?? 10;
    times.push(
      time("needs-work", minutes * 0.8),
      time("needs-review", minutes * 0.2),
      // Asking GitHub to merge is no Agent's work.
      time("ready-to-merge", 500),
    );
  }
  const estimates = createEstimates({
    scorecards,
    work: {
      workTimes: (issues) =>
        Promise.resolve(
          times.filter((time) =>
            issues.some(
              ({ floorId, issue }) =>
                floorId === time.floorId && issue === time.issue,
            ),
          ),
        ),
    },
    usage: (from, to) => {
      asked.push([from, to]);
      return Promise.resolve(rows);
    },
    now: () => now,
  });
  return { estimates, asked };
}

const ten = (each: Past = {}): Past[] =>
  Array.from({ length: 10 }, (_, index) => ({
    tokens: (index + 1) * 1000,
    minutes: (index + 1) * 10,
    ...each,
  }));

describe("levelOf", () => {
  it("is the value that share of them stayed within", () => {
    expect(levelOf([5, 1, 4, 2, 3], 0.5)).toBe(3);
    expect(levelOf([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.8)).toBe(80);
    expect(levelOf([], 0.8)).toBe(0);
  });
});

describe("estimates by Size", () => {
  it("gives the middle and 80% levels of the Floor's finished issues", async () => {
    const { estimates } = await over(ten());
    expect(await estimates.forSize("web-shop", "small")).toEqual({
      from: "floor",
      issues: 10,
      tokens: { middle: 5000, high: 8000 },
      workMs: { middle: 50 * minute, high: 80 * minute },
      stages: {
        work: {
          tokenShare: 0.75,
          timeShare: expect.closeTo(0.8) as number,
          runs: 1,
          agentTokens: 6000,
        },
        review: {
          tokenShare: 0.25,
          timeShare: expect.closeTo(0.2) as number,
          runs: 1,
          agentTokens: 2000,
        },
        qa: { tokenShare: 0, timeShare: 0, runs: 1, agentTokens: 0 },
        docs: { tokenShare: 0, timeShare: 0, runs: 1, agentTokens: 0 },
      },
    });
  });

  it("uses the Office's when the Floor has fewer than 10, and none when it has too", async () => {
    const nine = ten().slice(1);
    const { estimates } = await over([
      ...nine,
      { floorId: "api", tokens: 50_000, minutes: 500 },
    ]);
    expect(await estimates.forSize("web-shop", "small")).toMatchObject({
      from: "office",
      issues: 10,
      tokens: { high: 9000 },
    });
    expect(await estimates.forSize("web-shop", "large")).toBeUndefined();

    const few = await over(nine);
    expect(await few.estimates.forSize("web-shop", "small")).toBeUndefined();
  });

  it("prefers the Floor's own to the Office's", async () => {
    const { estimates } = await over([
      ...ten(),
      ...ten({ floorId: "api", tokens: 1 }),
    ]);
    expect(await estimates.forSize("web-shop", "small")).toMatchObject({
      from: "floor",
      issues: 10,
    });
  });

  it("leaves out issues handed to the Owner, closed, older than 90 days, or with nothing recorded", async () => {
    for (const each of [
      { outcome: "handed_to_owner" },
      { outcome: "closed" },
      { endedAt: daysAgo(91) },
      { tokens: 0 },
      { minutes: 0 },
    ] satisfies Past[]) {
      const { estimates } = await over([...ten().slice(1), each]);
      expect(await estimates.forSize("web-shop", "small")).toBeUndefined();
    }
  });

  it("counts an issue's tokens from when it began, and reads the past once in a while", async () => {
    const { estimates, asked } = await over(ten());
    await estimates.forSize("web-shop", "small");
    await estimates.forSize("web-shop", "large");
    expect(asked).toEqual([[daysAgo(120), now]]);
  });
});
