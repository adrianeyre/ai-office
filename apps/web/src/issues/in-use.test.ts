import type { IssueList, IssueRow, WorkState } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { holdRow, movesInWords } from "./in-use.ts";
import { issueRow } from "./test-support.ts";

const groups = (
  shown: Partial<Record<WorkState, readonly IssueRow[]>>,
): IssueList["groups"] =>
  (["working", "needs_you", "waiting"] as const).map((state) => ({
    state,
    count: shown[state]?.length ?? 0,
    issues: [...(shown[state] ?? [])],
  }));

const row = (issue: number, state: WorkState = "waiting") =>
  issueRow({ issue, state });
const numbers = (list: IssueList["groups"]) =>
  Object.fromEntries(
    list.map(({ state, issues }) => [state, issues.map(({ issue }) => issue)]),
  );

describe("the row in use", () => {
  const before = groups({ waiting: [row(1), row(2), row(3)] });

  it("keeps its group and place as the list changes, and reads as it is now", () => {
    const after = groups({
      working: [row(2, "working")],
      waiting: [row(3), row(4), row(1)],
    });
    const held = holdRow(before, after, "web-shop:2");
    expect(numbers(held)).toEqual({
      working: [],
      needs_you: [],
      waiting: [3, 2, 4, 1],
    });
    expect(held[2]?.issues[1]?.state).toBe("working");
  });

  it("stays when it is no longer found", () => {
    const held = holdRow(before, groups({ waiting: [row(1)] }), "web-shop:2");
    expect(numbers(held)["waiting"]).toEqual([1, 2]);
  });

  it("holds nothing when no row is in use, or another Floor's has its number", () => {
    const after = groups({ waiting: [row(3)] });
    expect(holdRow(before, after, undefined)).toBe(after);
    expect(holdRow(before, after, "blog:2")).toBe(after);
  });
});

describe("what a screen reader is told of", () => {
  it("each issue that changes group", () => {
    expect(
      movesInWords(
        groups({ working: [row(1, "working")], waiting: [row(2)] }),
        groups({ working: [row(2, "working")], needs_you: [row(1)] }),
      ),
    ).toBe(
      "#1 moved from Working now to Needs you. #2 moved from Waiting to Working now.",
    );
  });

  it("work that ends or starts out of sight", () => {
    expect(
      movesInWords(
        groups({ working: [row(1, "working")] }),
        groups({ working: [row(9, "working")] }),
      ),
    ).toBe("#1 left Working now. #9 is now in Working now.");
  });

  it("how many, when several do at once, and nothing when none does", () => {
    const four = [1, 2, 3, 4].map((issue) => row(issue));
    expect(
      movesInWords(groups({ waiting: four }), groups({ needs_you: four })),
    ).toBe("4 issues changed group.");
    expect(
      movesInWords(groups({ waiting: four }), groups({ waiting: four })),
    ).toBe("");
  });
});
