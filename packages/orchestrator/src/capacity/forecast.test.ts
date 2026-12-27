import type { OfficeEvent, StoredEvent } from "@ai-office/events";
import type { PipelineStage, Stage } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import type { WorkTime } from "../work/store.ts";
import type { UsualWork } from "./estimates.ts";
import { pathOf, stagesLeft, unionMs } from "./forecast.ts";

const minute = 60_000;

/** An hour: 30 minutes of work (in two runs), then 10 at each Stage. */
const usual: UsualWork = {
  from: "floor",
  issues: 10,
  tokens: { middle: 1000, high: 2000 },
  workMs: { middle: 60 * minute, high: 120 * minute },
  stages: {
    work: { tokenShare: 0.5, timeShare: 0.5, runs: 2, agentTokens: 0 },
    review: { tokenShare: 0.2, timeShare: 1 / 6, runs: 2, agentTokens: 0 },
    qa: { tokenShare: 0.2, timeShare: 1 / 6, runs: 1, agentTokens: 0 },
    docs: { tokenShare: 0.1, timeShare: 1 / 6, runs: 1, agentTokens: 0 },
  },
};
const stageMs = (stage: Stage) =>
  usual.workMs.middle * usual.stages[stage].timeShare;

const ran = (stage: PipelineStage, minutes: number): WorkTime => ({
  floorId: "web-shop",
  issue: 1,
  stage,
  agentId: "ada",
  status: "finished",
  firstStartedAt: new Date(0),
  finishedAt: null,
  workedMs: minutes * minute,
});

/** The minutes left at the middle level. */
const minutesLeft = (
  label: PipelineStage | null,
  times: readonly WorkTime[],
): number =>
  Math.round(
    [...stagesLeft(label, times, usual, stageMs)].reduce(
      (total, [stage, share]) => total + share * stageMs(stage),
      0,
    ) / minute,
  );

describe("what is left of an issue", () => {
  it("shrinks as it moves on, and grows again when a round fails", () => {
    const work = ran("needs-work", 20);
    const review = ran("needs-review", 5);
    expect(minutesLeft(null, [])).toBe(60);
    expect(minutesLeft("needs-work", [])).toBe(60);
    // Twenty of its thirty minutes of work done.
    expect(minutesLeft("needs-work", [work])).toBe(40);
    expect(minutesLeft("needs-review", [work])).toBe(30);
    expect(minutesLeft("needs-review", [work, review])).toBe(25);
    // Sent back: another run of work, and every Stage after it.
    expect(minutesLeft("needs-work", [work, review])).toBe(45);
    // At review again, only this round's time counts.
    expect(minutesLeft("needs-review", [work, review, work])).toBe(30);
    expect(minutesLeft("needs-docs", [work, review, work, review])).toBe(10);
    expect(minutesLeft("ready-to-merge", [work, review])).toBe(0);
  });

  it("leaves something of a Stage that runs longer than usual", () => {
    expect(minutesLeft("needs-docs", [ran("needs-docs", 100)])).toBe(1);
  });

  it("carries on from where it was once the Owner has answered", () => {
    expect(
      minutesLeft("needs-human", [ran("needs-work", 30), ran("needs-qa", 0)]),
    ).toBe(20);
  });
});

describe("where a Batch's time went", () => {
  const events = (
    list: readonly [minutes: number, event: OfficeEvent][],
  ): StoredEvent[] =>
    list
      .map(([minutes, event], id) => ({
        id,
        occurredAt: new Date(minutes * minute),
        event,
      }))
      .reverse();
  const moved = (to: PipelineStage | null): OfficeEvent => ({
    type: "issue.label_changed",
    version: 1,
    floorId: "web-shop",
    issue: 1,
    from: null,
    to,
  });
  const notice: OfficeEvent = {
    type: "notice.raised",
    version: 1,
    noticeId: "n1",
    kind: "action",
    title: "PR #11 awaiting your approval",
    floorId: "web-shop",
    issue: 1,
  };

  it("counts time at Agents' Stages apart from time waiting for the Owner", () => {
    const path = pathOf(
      events([
        [5, moved("needs-work")],
        [30, moved("needs-human")],
        [90, moved("needs-work")],
        [100, moved("ready-to-merge")],
        // CI ran for ten minutes: neither.
        [110, notice],
        [
          150,
          {
            type: "pull_request.merged",
            version: 1,
            floorId: "web-shop",
            issue: 1,
            pullRequest: 11,
            url: "https://github.com/adrianeyre/web-shop/pull/11",
            sha: "a".repeat(40),
            by: "owner",
          },
        ],
      ]),
      [10 * minute, 200 * minute],
    );
    // Only from the Batch's own start.
    expect(unionMs(path.work)).toBe((20 + 10) * minute);
    expect(unionMs(path.owner)).toBe((60 + 40) * minute);
    expect(path).toMatchObject({ merged: true, waiting: false });
  });

  it("knows an issue that waits for approval now", () => {
    expect(
      pathOf(
        events([
          [1, moved("ready-to-merge")],
          [2, notice],
        ]),
        [0, 9 * minute],
      ),
    ).toMatchObject({ at: "ready-to-merge", merged: false, waiting: true });
  });

  it("adds up time that overlaps once", () => {
    expect(
      unionMs([
        [0, 10],
        [20, 30],
        [5, 15],
        [21, 22],
      ]),
    ).toBe(25);
  });
});
