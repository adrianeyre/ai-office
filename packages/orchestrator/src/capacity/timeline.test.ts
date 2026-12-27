import { nextOpening, type WorkHours } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import {
  playOut,
  type CapLeft,
  type IssueLeft,
  type TimelineSetting,
} from "./timeline.ts";

const hour = 60 * 60_000;
const at = new Date("2026-12-26T12:00:00.000Z");

const issue = (
  number: number,
  hours: number,
  given: Partial<IssueLeft> & { tokens?: number } = {},
): IssueLeft => ({
  issue: number,
  dependsOn: [],
  agents: ["ada", "ben"],
  stages: [
    {
      ms: hours * hour,
      tokens: [{ agentId: "worker", tokens: given.tokens ?? 0 }],
    },
  ],
  underWay: false,
  running: false,
  anyway: false,
  ...given,
});

const setting = (given: Partial<TimelineSetting> = {}): TimelineSetting => ({
  at,
  sandboxes: 5,
  opening: () => undefined,
  caps: new Map(),
  capsOf: () => [],
  ...given,
});

const hoursOf = (
  issues: readonly IssueLeft[],
  given: Partial<TimelineSetting> = {},
): number | undefined => {
  const timeline = playOut(issues, setting(given));
  return timeline === undefined ? undefined : timeline.ms / hour;
};

/** One daily (or monthly) cap, for every Agent's work. */
const capped = (cap: CapLeft): Partial<TimelineSetting> => ({
  caps: new Map([["cap", cap]]),
  capsOf: () => ["cap"],
});

const overnight: WorkHours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
  day,
  from: "19:00",
  to: "07:00",
}));

describe("how long issues take", () => {
  it("is the longer one's time for two independent issues with two free Agents", () => {
    expect(
      hoursOf([
        issue(1, 2, { agents: ["ada", "ben"] }),
        issue(2, 3, { agents: ["ben", "ada"] }),
      ]),
    ).toBe(3);
  });

  it("is their sum with one Agent", () => {
    const agents = ["ada"];
    expect(hoursOf([issue(1, 2, { agents }), issue(2, 3, { agents })])).toBe(5);
  });

  it("is their sum with no Agent known yet", () => {
    expect(
      hoursOf([issue(1, 2, { agents: [] }), issue(2, 3, { agents: [] })]),
    ).toBe(5);
  });

  it("gives an issue whose Agent is busy to one that is free", () => {
    expect(hoursOf([issue(1, 2), issue(2, 3)])).toBe(3);
  });

  it("is their sum when one depends on the other", () => {
    expect(hoursOf([issue(1, 2), issue(2, 3, { dependsOn: [1] })])).toBe(5);
  });

  it("does not wait for an issue that is done, or not in the list", () => {
    expect(
      hoursOf([
        issue(1, 2, { stages: [] }),
        issue(2, 3, { dependsOn: [1, 9] }),
      ]),
    ).toBe(3);
  });

  it("is their sum with one sandbox", () => {
    expect(hoursOf([issue(1, 2), issue(2, 3)], { sandboxes: 1 })).toBe(5);
  });

  it("runs only what has begun first when the sandboxes are full", () => {
    expect(
      hoursOf([issue(1, 1), issue(2, 3, { underWay: true, running: true })], {
        sandboxes: 1,
      }),
    ).toBe(4);
  });

  it("is lengthened by Work Hours: a Stage that runs finishes, and the next waits", () => {
    const opening = (from: Date) =>
      nextOpening(overnight, from, "Europe/London");
    const stages = [
      { ms: 12.5 * hour, tokens: [] },
      { ms: hour, tokens: [] },
    ];
    // Noon to 19:00, twelve and a half hours to 07:30, on to 19:00, and
    // an hour.
    const timeline = playOut([issue(1, 0, { stages })], setting({ opening }));
    expect(timeline).toEqual({ ms: 32 * hour, delays: ["work_hours"] });
    // The Owner started it anyway.
    expect(
      playOut([issue(1, 0, { stages, anyway: true })], setting({ opening })),
    ).toEqual({ ms: 13.5 * hour, delays: [] });
    // A Stage running now is not stopped.
    expect(
      hoursOf(
        [
          issue(1, 0, {
            stages: [{ ms: 2 * hour, tokens: [] }],
            underWay: true,
            running: true,
          }),
        ],
        { opening },
      ),
    ).toBe(2);
  });

  it("is lengthened by a Token Cap that runs out, until it resets", () => {
    // 100 tokens an hour, 200 left: two hours, on to midnight UTC, and one.
    const daily = capped({ period: "daily", cap: 1000, used: 800 });
    expect(playOut([issue(1, 3, { tokens: 300 })], setting(daily))).toEqual({
      ms: 13 * hour,
      delays: ["token_cap"],
    });
    // Enough left: no longer than the work.
    expect(
      playOut(
        [issue(1, 3, { tokens: 300 })],
        setting(capped({ period: "daily", cap: 1000, used: 600 })),
      ),
    ).toEqual({ ms: 3 * hour, delays: [] });
    // A monthly one resets on the first.
    expect(
      hoursOf(
        [issue(1, 3, { tokens: 300 })],
        capped({ period: "monthly", cap: 1000, used: 1000 }),
      ),
    ).toBe(5 * 24 + 12 + 3);
  });

  it("counts issues that run at once against the same cap", () => {
    // 200 tokens an hour between them, 200 left.
    expect(
      hoursOf(
        [issue(1, 3, { tokens: 300 }), issue(2, 3, { tokens: 300 })],
        capped({ period: "daily", cap: 1000, used: 800 }),
      ),
    ).toBe(14);
  });

  it("has no end when a cap is far too small", () => {
    expect(
      hoursOf(
        [issue(1, 3, { tokens: 1_000_000 })],
        capped({ period: "daily", cap: 10, used: 0 }),
      ),
    ).toBeUndefined();
  });

  it("has no end when issues wait for each other", () => {
    expect(
      hoursOf([
        issue(1, 1, { dependsOn: [2] }),
        issue(2, 1, { dependsOn: [1] }),
      ]),
    ).toBeUndefined();
  });

  it("is nothing with nothing left", () => {
    expect(hoursOf([])).toBe(0);
  });
});
