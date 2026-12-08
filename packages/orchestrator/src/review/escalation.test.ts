import { describe, expect, it } from "vitest";

import {
  reviewRoundCount,
  reviewRoundLinks,
  shownRoundsNote,
} from "./escalation.ts";
import type { VerdictRecord } from "./store.ts";

// What an escalation's Notice links (PRD FR-28): the latest ten rounds of
// review, oldest first, and, after more than ten, how many it shows.

const verdict = (
  round: number,
  agentId: string,
  kind: "approve" | "changes_requested",
): VerdictRecord => ({
  floorId: "web-shop",
  issue: 1,
  pullRequest: 2,
  round,
  agentId,
  headSha: "a".repeat(40),
  verdict: { verdict: kind, summary: "S.", comments: [] },
  reviewUrl: `https://github.com/r/pull/2#review-${agentId}-${String(round)}`,
  createdAt: new Date("2026-10-09T09:00:00.000Z"),
});

/** `count` rounds, each with Grace approving and Quinta asking for changes. */
const history = (count: number): VerdictRecord[] =>
  Array.from({ length: count }, (_, index) => [
    verdict(index + 1, "grace", "approve"),
    verdict(index + 1, "quinta", "changes_requested"),
  ]).flat();

describe("an escalation's round links", () => {
  it("link every round, oldest first, when there were ten or fewer, saying nothing more", () => {
    const links = reviewRoundLinks(history(3), "https://github.com/r/pull/2");
    expect(links).toEqual([
      { label: "Round 1", url: "https://github.com/r/pull/2#review-quinta-1" },
      { label: "Round 2", url: "https://github.com/r/pull/2#review-quinta-2" },
      { label: "Round 3", url: "https://github.com/r/pull/2#review-quinta-3" },
    ]);
    expect(reviewRoundCount(history(3))).toBe(3);
    expect(shownRoundsNote(3)).toBe("");
    expect(shownRoundsNote(10)).toBe("");
  });

  it("link the latest ten, oldest first, and say so, after more than ten", () => {
    const links = reviewRoundLinks(history(47), "https://github.com/r/pull/2");
    expect(links.map(({ label }) => label)).toEqual(
      Array.from({ length: 10 }, (_, index) => `Round ${String(index + 38)}`),
    );
    expect(reviewRoundCount(history(47))).toBe(47);
    expect(shownRoundsNote(47)).toBe(" Showing the latest 10 of 47 rounds.");
    expect(shownRoundsNote(11)).toBe(" Showing the latest 10 of 11 rounds.");
  });
});
