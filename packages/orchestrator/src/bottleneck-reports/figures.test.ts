import type { OfficeEvent, StoredEvent } from "@ai-office/events";
import type { BottleneckSuggestion } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { courseOf, type Course, type Stretch } from "./course.ts";
import { compareWaits } from "./judge.ts";
import { suggest, type SuggestInput } from "./suggest.ts";
import { figuresOf, reworkSpans, type FinishedIssue } from "./week.ts";

// What a Bottleneck Report is worked out from (its own PRD, §7): time in
// each Stage from a list of events, every kind of suggestion, and every way
// a change is judged.

const minute = 60_000;
type Told = readonly [minutes: number, event: OfficeEvent];

const label = (
  from: string | null,
  to: string | null,
  agentId?: string,
): OfficeEvent => ({
  type: "issue.label_changed",
  version: 1,
  floorId: "web-shop",
  issue: 1,
  from,
  to,
  ...(agentId === undefined ? {} : { agentId }),
});
const held = (agentId: string) => label(null, "in-progress", agentId);
const released = label("in-progress", null);
const pickedUp: OfficeEvent = {
  type: "issue.picked_up",
  version: 1,
  floorId: "web-shop",
  issue: 1,
  title: "It",
  url: "https://github.com/x/y/issues/1",
};
const asked: OfficeEvent = {
  type: "notice.raised",
  version: 1,
  noticeId: "n",
  kind: "action",
  title: "Blocked",
  floorId: "web-shop",
  issue: 1,
};
const triaged = (outcome: "clear" | "unclear"): OfficeEvent => ({
  type: "issue.triaged",
  version: 1,
  floorId: "web-shop",
  issue: 1,
  agentId: "max",
  outcome,
  priority: "normal",
  judgedBy: "model",
});

const course = (told: readonly Told[], end: number): Course =>
  courseOf(
    told.map(([minutes, event], index): StoredEvent => ({
      id: index + 1,
      occurredAt: new Date(minutes * minute),
      event,
    })),
    new Date(end * minute),
  );
/** Each stretch as "place working|waiting minutes", and "rework". */
const lines = ({ stretches }: Course): string[] =>
  stretches.map(
    ({ place, working, from, to, rework }) =>
      `${place ?? "unknown"} ${working ? "working" : "waiting"} ${String((to - from) / minute)}${rework ? " rework" : ""}`,
  );

describe("an issue's course", () => {
  it("is where it was, worked while an Agent holds it", () => {
    expect(
      lines(
        course(
          [
            [0, pickedUp],
            [2, label(null, "needs-work")],
            [10, held("ada")],
            [40, label("needs-work", "needs-review")],
            [40, released],
            [45, held("rex")],
            [50, label("needs-review", "ready-to-merge")],
            [50, released],
            [51, asked],
          ],
          60,
        ),
      ),
    ).toEqual([
      "unknown waiting 2",
      "work waiting 8",
      "work working 30",
      "review waiting 5",
      "review working 5",
      "merge waiting 1",
      "owner waiting 9",
    ]);
  });

  it("counts a send-back as rework until it goes on past where it was", () => {
    const sentBack = course(
      [
        [0, label(null, "needs-work")],
        [0, held("ada")],
        [10, label("needs-work", "needs-review")],
        [10, held("rex")],
        [15, label("needs-review", "needs-work")],
        [17, held("ada")],
        [20, label("needs-work", "needs-review")],
        [20, held("rex")],
        [25, label("needs-review", "needs-qa")],
        [25, held("quinn")],
      ],
      30,
    );
    expect(lines(sentBack)).toEqual([
      "work working 10",
      "review working 5",
      "work waiting 2 rework",
      "work working 3 rework",
      "review working 5 rework",
      "qa working 5",
    ]);
    expect(reworkSpans(sentBack)).toEqual([
      { from: 15 * minute, to: 25 * minute },
    ]);
  });

  it("waits for the Owner while they are asked, wherever its label is", () => {
    expect(
      lines(
        course(
          [
            [0, pickedUp],
            [1, triaged("unclear")],
            [31, triaged("clear")],
            [31, label(null, "needs-work")],
            [32, held("ada")],
            [40, released],
            [40, asked],
            [70, held("ada")],
          ],
          71,
        ),
      ),
    ).toEqual([
      "unknown waiting 1",
      "owner waiting 30",
      "work waiting 1",
      "work working 8",
      "owner waiting 30",
      "work working 1",
    ]);
  });

  it("says unknown for time no event explains, and learns where it was", () => {
    // The Owner moved it back on GitHub, which no event records.
    const moved = course(
      [
        [0, label("needs-review", "needs-human")],
        [20, held("ada")],
        [30, label("needs-work", "needs-review")],
        // Then on to QA and out of it, untold.
        [50, label("needs-docs", "ready-to-merge")],
      ],
      50,
    );
    expect(lines(moved)).toEqual([
      "owner waiting 20",
      "work working 10",
      "unknown waiting 20",
    ]);
    expect(figuresOf([issueOf(moved)]).unknownMs).toBe(20 * minute);
  });

  it("is nothing without events", () => {
    expect(course([], 10).stretches).toEqual([]);
  });
});

const issueOf = (
  itsCourse: Course,
  changes: Partial<FinishedIssue> = {},
): FinishedIssue => ({
  issue: 1,
  size: "small",
  roles: { work: "coder", qa: "qa" },
  course: itsCourse,
  reworkTokens: 0,
  reworkCostUsd: 0,
  ...changes,
});

const stretch = (
  place: Stretch["place"],
  from: number,
  to: number,
  changes: Partial<Stretch> = {},
): Stretch => ({
  place,
  working: false,
  agentId: null,
  from: from * minute,
  to: to * minute,
  rework: false,
  sentFrom: null,
  ...changes,
});
const working = (
  place: Stretch["place"],
  agentId: string,
  from: number,
  to: number,
) => stretch(place, from, to, { working: true, agentId });

type Agent = SuggestInput["agents"][number];
const agent = (
  id: string,
  stage: Agent["stage"],
  role: string,
  changes: Partial<Agent> = {},
): Agent => ({
  id,
  name: id,
  role,
  stage,
  enabled: true,
  leavingAt: null,
  contractor: null,
  sizes: ["small", "medium", "large"],
  ...changes,
});
const team = [
  agent("Max", null, "manager"),
  agent("Ada", "work", "coder"),
  agent("Rex", "review", "reviewer"),
  agent("Quinn", "qa", "qa"),
];

function suggested(
  stretches: readonly Stretch[],
  changes: {
    readonly floor?: Partial<SuggestInput["floor"]>;
    readonly agents?: readonly Agent[];
    readonly issue?: Partial<FinishedIssue>;
    readonly reviewRounds?: number;
    readonly others?: readonly Stretch[];
    readonly count?: number;
  } = {},
): BottleneckSuggestion | string {
  const its: Course = {
    stretches,
    rounds: { review: changes.reviewRounds ?? 1, qa: 1, design: 0 },
  };
  const issues = Array.from({ length: changes.count ?? 5 }, () =>
    issueOf(its, changes.issue),
  );
  const result = suggest({
    floor: {
      roundCap: 10,
      concurrencyLimit: null,
      mostAgents: null,
      ...changes.floor,
    },
    agents: changes.agents ?? team,
    roleName: (role) => role.toUpperCase(),
    issues,
    figures: figuresOf(issues),
    courses: [its, { ...its, stretches: changes.others ?? [] }],
    week: { from: new Date(0), to: new Date(1000 * minute) },
  });
  return "none" in result ? result.none : result.suggestion;
}

describe("the one suggestion", () => {
  const waitsForWork = [stretch("work", 0, 60), working("work", "Ada", 60, 90)];

  it("is an Agent more in the Role that issues waited for", () => {
    expect(suggested(waitsForWork)).toMatchObject({
      kind: "add_agent",
      aimsAt: "work",
      role: "coder",
      from: 1,
      to: 2,
      why: "Issues waited longest to be worked on: 60 minutes for the middle one, and 67% of all their time. The CODER Role has 1 Agent at work.",
    });
  });

  it("is nothing under five issues, or a quarter of their time", () => {
    expect(suggested(waitsForWork, { count: 4 })).toBe(
      "There was too little work to compare.",
    );
    const over = (waited: number) =>
      suggested([
        stretch("qa", 0, waited),
        working("qa", "Quinn", waited, 100),
      ]);
    expect(over(24)).toBe("No one wait held issues up much.");
    expect(over(25)).toMatchObject({ kind: "add_agent", role: "qa" });
  });

  it("is never past the Floor's Most Agents", () => {
    expect(suggested(waitsForWork, { floor: { mostAgents: 3 } })).toContain(
      "Most Agents",
    );
    expect(suggested(waitsForWork, { floor: { mostAgents: 4 } })).toMatchObject(
      { kind: "add_agent" },
    );
  });

  it("is a higher concurrency limit while the Floor was at it", () => {
    const busy = [working("qa", "Quinn", 0, 60)];
    expect(
      suggested(waitsForWork, {
        floor: { concurrencyLimit: 1 },
        others: busy,
      }),
    ).toMatchObject({ kind: "concurrency_limit", from: 1, to: 2 });
    // At it for under half of the wait: an Agent is what is missing.
    expect(
      suggested(waitsForWork, {
        floor: { concurrencyLimit: 1 },
        others: [working("qa", "Quinn", 0, 29)],
      }),
    ).toMatchObject({ kind: "add_agent" });
    // A review is not counted by the limit.
    expect(
      suggested(waitsForWork, {
        floor: { concurrencyLimit: 1 },
        others: [working("review", "Rex", 0, 60)],
      }),
    ).toMatchObject({ kind: "add_agent" });
  });

  it("is another Size for an idle Agent that does not take it", () => {
    const agents = [
      ...team,
      agent("Bo", "work", "coder", { sizes: ["large"] }),
    ];
    expect(suggested(waitsForWork, { agents })).toMatchObject({
      kind: "agent_sizes",
      agentId: "Bo",
      from: ["large"],
      to: ["small", "large"],
    });
    // Busy for over half the week, it has no room.
    expect(
      suggested(waitsForWork, {
        agents,
        others: [working("work", "Bo", 0, 600)],
      }),
    ).toMatchObject({ kind: "add_agent" });
    expect(
      suggested(waitsForWork, { agents, issue: { size: null } }),
    ).toMatchObject({ kind: "add_agent" });
  });

  it("is a higher Round Cap when issues waited for the Owner at it", () => {
    const toOwner = [
      working("review", "Rex", 0, 10),
      stretch("owner", 10, 100, { sentFrom: "review" }),
    ];
    expect(suggested(toOwner, { reviewRounds: 10 })).toMatchObject({
      kind: "round_cap",
      aimsAt: "owner",
      from: 10,
      to: 12,
    });
    expect(suggested(toOwner, { reviewRounds: 9 })).toContain(
      "No setting would change that.",
    );
    expect(
      suggested(toOwner, { reviewRounds: 100, floor: { roundCap: 100 } }),
    ).toContain("No setting would change that.");
  });

  it("is nothing for a wait no setting shortens", () => {
    for (const place of ["review", "merge", "owner"] as const) {
      expect(suggested([stretch(place, 0, 60)])).toContain(
        "No setting would change that.",
      );
    }
  });
});

describe("judging a change", () => {
  const ten = (value: number) => Array.from({ length: 10 }, () => value);

  it("helped from a fifth less, was worse from a fifth more, and otherwise made no clear difference", () => {
    for (const [after, outcome] of [
      [80, "helped"],
      [81, "no_difference"],
      [119, "no_difference"],
      [120, "worse"],
    ] as const) {
      expect(compareWaits(ten(100), ten(after))).toEqual({
        outcome,
        beforeMs: 100,
        afterMs: after,
      });
    }
  });

  it("needs ten issues on each side, and some wait before", () => {
    expect(compareWaits(ten(100).slice(1), ten(1))).toBeUndefined();
    expect(compareWaits(ten(100), ten(1).slice(1))).toBeUndefined();
    expect(compareWaits(ten(0), ten(1))).toBeUndefined();
  });

  it("goes by the mean when most did not wait there", () => {
    expect(
      compareWaits([...ten(0).slice(4), 50, 50, 50, 50], ten(0)),
    ).toMatchObject({ outcome: "helped", beforeMs: 20, afterMs: 0 });
  });
});
