import { describe, expect, it } from "vitest";

import { roundsSoFar } from "../qa/caps.ts";
import {
  countedQaReports,
  countedRound,
  countedVerdicts,
} from "./owner-rounds.ts";
import type { QaReportRecord, VerdictRecord } from "./store.ts";

// The Owner's rounds count toward no Round Cap (Steering work in flight
// PRD, FR-185): not the Review Loop's, not QA's, not the overall cap.

const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 9, minute));

const verdict = (round: number, minute: number): VerdictRecord => ({
  floorId: "web-shop",
  issue: 14,
  pullRequest: 20,
  round,
  agentId: "reviewer",
  headSha: `sha-${String(round)}`,
  verdict: { verdict: "approve", summary: "Looks right.", comments: [] },
  reviewUrl: `https://github.com/acme/web-shop/pull/20#review-${String(round)}`,
  createdAt: at(minute),
});

const report = (round: number, minute: number): QaReportRecord => ({
  floorId: "web-shop",
  issue: 14,
  pullRequest: 20,
  round,
  agentId: "qa",
  headSha: `qa-${String(round)}`,
  result: "fail",
  summary: "The empty basket shows no message.",
  steps: "Open the basket with nothing in it.",
  commentUrl: `https://github.com/acme/web-shop/pull/20#qa-${String(round)}`,
  createdAt: at(minute),
});

describe("the rounds that count toward the caps", () => {
  // Review round 1, QA 1; review round 2 (the Owner's), QA 2; review round
  // 3, QA 3.
  const verdicts = [verdict(1, 1), verdict(2, 10), verdict(3, 20)];
  const reports = [report(1, 5), report(2, 15), report(3, 25)];

  it("counts every round of QA when the Owner sent nothing back", () => {
    expect(countedQaReports(reports, verdicts, [])).toEqual(reports);
  });

  it("leaves out the round of QA that followed the Owner's round of review", () => {
    expect(
      countedQaReports(reports, verdicts, [2]).map(({ round }) => round),
    ).toEqual([1, 3]);
  });

  it("leaves the Owner's rounds out of the overall cap on review and QA", () => {
    expect(roundsSoFar(verdicts, reports)).toBe(6);
    expect(
      roundsSoFar(
        countedVerdicts(verdicts, [2]),
        countedQaReports(reports, verdicts, [2]),
      ),
    ).toBe(4);
  });

  it("counts a round of QA with no review before it", () => {
    expect(countedQaReports([report(1, 0)], verdicts, [2])).toHaveLength(1);
  });

  it("numbers a round as it counts, the Owner's left out", () => {
    expect(countedRound(3, [2])).toBe(2);
    expect(countedRound(1, [2])).toBe(1);
  });
});
