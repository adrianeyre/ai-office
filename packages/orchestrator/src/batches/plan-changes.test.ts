import type { PlanDraft } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import type { ParsedAnswer } from "../review/verdict.ts";
import {
  changedLeftOut,
  readPlanChanges,
  renumbered,
  splitIssues,
  stillFiled,
  type ChangedIssue,
} from "./plan-changes.ts";
import type { EditedIssue } from "./plan.ts";
import type { PlanContent } from "./store.ts";

// A replan against the Owner's request for changes that splits, drops or
// adds issues (Steering work in flight PRD, FR-188, §5 scenario 6), as
// plain code checks it before anything is filed.

const batch: ChangedIssue[] = [
  { number: 3, title: "Add a wish list", body: "Saved items.", annotation: "" },
  {
    number: 4,
    title: "Pay at checkout",
    body: "Card and receipt.",
    annotation: "Both halves matter.",
  },
  { number: 5, title: "Tidy the footer", body: "", annotation: "" },
];

/** Completes a draft as `requestedFromDraft` would: here, its order only. */
const complete = (
  draft: PlanDraft,
  issues: readonly EditedIssue[],
): ParsedAnswer<PlanContent> => {
  const missing = issues.filter(
    ({ number }) => !draft.issues.some(({ issue }) => issue === number),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      problem: `#${String(missing[0]?.number)} is missing.`,
    };
  }
  return {
    ok: true,
    value: {
      draftedBy: "model",
      summary: draft.summary,
      items: draft.issues.map(({ issue, dependsOn }) => ({
        issue,
        title: issues.find(({ number }) => number === issue)?.title ?? "",
        dependsOn,
        files: [],
        agentId: null,
        note: "",
      })),
      overlaps: [],
      parallel: [draft.issues.map(({ issue }) => issue)],
      leftOut: [],
    },
  };
};

const planned = (
  issue: number | string,
  dependsOn: (number | string)[] = [],
) => ({
  issue,
  dependsOn,
  files: [],
  agent: null,
  note: "",
});

const part = (id: string, replaces: number | null, title = `Part ${id}`) => ({
  id,
  replaces,
  title,
  body: "What to build.",
  acceptanceCriteria: ["It works"],
});

const read = (
  answer: unknown,
  note = "split #4, it's two changes",
  room = 10,
) =>
  readPlanChanges(
    JSON.stringify(answer),
    batch,
    note,
    room,
    (text) => text.replaceAll("sk-secret", "[REDACTED]"),
    complete,
  );

describe("a replan that splits, drops or adds issues", () => {
  it("splits #4 into two new issues, planned in its place with placeholders, and drops #5", () => {
    const changes = read({
      summary: "Split #4; the footer can wait.",
      issues: [planned(3), planned("new-1"), planned("new-2", ["new-1"])],
      newIssues: [
        part("new-1", 4, "Take card payments"),
        { ...part("new-2", 4, "Email a receipt"), body: "Key sk-secret." },
      ],
      dropped: [5],
    });
    expect(changes.ok).toBe(true);
    if (!changes.ok) {
      return;
    }
    const [first, second] = changes.value.newIssues;
    expect(changes.value.dropped).toEqual([5]);
    expect(second?.body).toBe("Key [REDACTED].");
    expect(
      changes.value.issues.map(({ number, title }) => [number, title]),
    ).toEqual([
      [3, "Add a wish list"],
      [first?.placeholder, "Take card payments"],
      [second?.placeholder, "Email a receipt"],
    ]);
    expect(changes.value.plan.items[2]?.dependsOn).toEqual([
      first?.placeholder,
    ]);
    // Filed as #8 and #9, the Plan names them.
    const numbers = new Map([
      [first?.placeholder ?? 0, 8],
      [second?.placeholder ?? 0, 9],
    ]);
    const filedPlan = renumbered(changes.value.plan, numbers);
    expect(
      filedPlan.items.map(({ issue, dependsOn }) => [issue, dependsOn]),
    ).toEqual([
      [3, []],
      [8, []],
      [9, [8]],
    ]);
    expect(filedPlan.parallel).toEqual([[3, 8, 9]]);
  });

  it("reads a replan that only reorders, with no new issues", () => {
    const changes = read({
      summary: "The footer first.",
      issues: [planned(5), planned(4), planned(3)],
    });
    expect(changes.ok && changes.value.newIssues).toEqual([]);
  });

  it("says what is wrong, naming new issues as the answer did", () => {
    const problem = (answer: unknown, note?: string, room?: number) => {
      const changes = read(answer, note, room);
      return changes.ok ? "" : changes.problem;
    };
    // A split into one part is no split.
    expect(
      problem({
        summary: "Split.",
        issues: [planned(3), planned("new-1"), planned(5)],
        newIssues: [part("new-1", 4)],
      }),
    ).toContain("Split #4 into two or more new issues");
    // An issue split is not planned as well.
    expect(
      problem({
        summary: "Split.",
        issues: [
          planned(3),
          planned(4),
          planned("new-1"),
          planned("new-2"),
          planned(5),
        ],
        newIssues: [part("new-1", 4), part("new-2", 4)],
      }),
    ).toContain("#4 is split, so do not plan it");
    // A new issue planned but never written.
    expect(
      problem({
        summary: "Add.",
        issues: [planned(3), planned(4), planned(5), planned("new-3")],
      }),
    ).toContain("new-3 is planned but not in newIssues");
    // A dropped issue must be the Batch's.
    expect(
      problem({
        summary: "Drop.",
        issues: [planned(3), planned(4), planned(5)],
        dropped: [9],
      }),
    ).toContain("#9 is in dropped but not in the Batch");
    // A new issue the check finds missing is named as written.
    expect(
      problem({
        summary: "Add.",
        issues: [planned(3), planned(4), planned(5)],
        newIssues: [part("new-1", null)],
      }),
    ).toContain("new-1 is missing.");
    // No room for new issues in the Batch.
    expect(
      problem(
        {
          summary: "Add.",
          issues: [planned(3), planned(4), planned(5), planned("new-1")],
          newIssues: [part("new-1", null)],
        },
        "add a sitemap",
        0,
      ),
    ).toContain("The Batch has no room for new issues");
  });

  it("fences a new issue naming a file only the Owner may ask for, unless the Owner's words name it", () => {
    const answer = {
      summary: "Add CI.",
      issues: [planned(3), planned(4), planned(5), planned("new-1")],
      newIssues: [
        {
          ...part("new-1", null, "Run the tests on every push"),
          body: "Change .github/workflows/ci.yml to run them.",
        },
      ],
    };
    const fenced = read(answer, "add a test run");
    expect(fenced.ok ? "" : fenced.problem).toContain(
      "new-1 names .github/workflows/ci.yml",
    );
    expect(read(answer, "add a test run to .github/workflows/ci.yml").ok).toBe(
      true,
    );
  });
});

describe("what a version keeps of the issues filed for requests for changes", () => {
  it("keeps those still planned, and counts a part split again as split from the first issue", () => {
    const filed = stillFiled(
      [
        { issue: 8, replaces: 4 },
        { issue: 9, replaces: 4 },
        { issue: 10, replaces: null },
      ],
      [
        { issue: 11, replaces: 9 },
        { issue: 12, replaces: 9 },
        { issue: 13, replaces: 10 },
        { issue: 14, replaces: 10 },
      ],
      [8, 11, 12, 13, 14],
    );
    expect(filed).toEqual([
      { issue: 8, replaces: 4 },
      { issue: 11, replaces: 4 },
      { issue: 12, replaces: 4 },
      { issue: 13, replaces: null },
      { issue: 14, replaces: null },
    ]);
    expect(splitIssues(filed)).toEqual([4]);
  });

  it("leaves out the issues split and dropped, saying why", () => {
    expect(
      changedLeftOut(
        [{ issue: 6, reason: "it is closed" }],
        new Map([[4, [8, 9]]]),
        [5],
      ),
    ).toEqual([
      { issue: 6, reason: "it is closed" },
      { issue: 4, reason: "split into #8 and #9, as you asked" },
      { issue: 5, reason: "you asked for it to be dropped from the Plan" },
    ]);
  });
});
