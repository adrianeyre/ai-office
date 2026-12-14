import { describe, expect, it, vi } from "vitest";

import {
  decidedFindings,
  needsPlanCheck,
  parsePlanCheck,
  parsePlanRevision,
  planCheckLines,
  planCheckTimeoutMs,
  sizeFromLabels,
  within,
  type RaisedFinding,
} from "./plan-check.ts";

// A Plan Check's rules (Proofs, Plan Checks and Sweeps PRD, FR-164 to
// FR-169): when one is needed, how a reviewer's findings are read, and
// how the Manager's decisions are kept.

describe("needsPlanCheck", () => {
  it("is needed for three or more issues, or one large issue", () => {
    expect(needsPlanCheck([{ size: "small" }, { size: "medium" }])).toBe(false);
    expect(needsPlanCheck([{ size: null }, { size: null }])).toBe(false);
    expect(
      needsPlanCheck([{ size: "small" }, { size: "small" }, { size: null }]),
    ).toBe(true);
    expect(needsPlanCheck([{ size: "large" }])).toBe(true);
  });

  it("reads an issue's Size from its size: label", () => {
    expect(sizeFromLabels(["ai-office", "size:large"])).toBe("large");
    expect(sizeFromLabels(["size:small"])).toBe("small");
    expect(sizeFromLabels(["ai-office"])).toBeNull();
  });
});

describe("parsePlanCheck", () => {
  it("keeps at most five findings, leaving out malformed ones", () => {
    const finding = (kind: string, text: string) => ({ kind, text });
    const parsed = parsePlanCheck(
      JSON.stringify({
        findings: [
          finding("order", "#13 builds on #11 but is planned before it."),
          finding("wider", "Add a loyalty scheme."),
          { kind: "gap" },
          finding("gap", "Nothing covers the refund email #12 asks for."),
          finding("dependency", "#14 needs #10's table."),
          finding("assignment", "Ada does not take large issues."),
          finding("smaller", "#10 and #11 could be one issue."),
          finding("order", "A sixth valid one."),
        ],
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: [
        finding("order", "#13 builds on #11 but is planned before it."),
        finding("gap", "Nothing covers the refund email #12 asks for."),
        finding("dependency", "#14 needs #10's table."),
        finding("assignment", "Ada does not take large issues."),
        finding("smaller", "#10 and #11 could be one issue."),
      ],
    });
  });

  it("reads none, and refuses an answer that is not the JSON object", () => {
    expect(parsePlanCheck('{"findings": []}')).toEqual({ ok: true, value: [] });
    expect(parsePlanCheck("Looks fine to me.").ok).toBe(false);
  });
});

const raised: RaisedFinding[] = [
  {
    agentId: "grace",
    reviewer: "Grace",
    kind: "order",
    text: "#13 builds on #11.",
  },
  {
    agentId: "quinta",
    reviewer: "Quinta",
    kind: "smaller",
    text: "#14 could go.",
  },
];

const plan = {
  summary: "The Plan.",
  issues: [{ issue: 1, dependsOn: [], files: [], agent: null, note: "" }],
};

describe("the Manager's revision", () => {
  it("needs a decision on every finding", () => {
    expect(
      parsePlanRevision(
        JSON.stringify({
          ...plan,
          decisions: [{ finding: 1, accepted: true, reason: "Reordered." }],
        }),
        2,
      ),
    ).toEqual({
      ok: false,
      problem: "Give a decision for every finding: none for 2.",
    });
    expect(
      parsePlanRevision(
        JSON.stringify({
          ...plan,
          decisions: [
            { finding: 1, accepted: true, reason: "Reordered." },
            { finding: 2, accepted: false, reason: "Still needed." },
          ],
        }),
        2,
      ).ok,
    ).toBe(true);
  });

  it("keeps each finding with its decision and reason; one without is declined, saying why", () => {
    expect(
      decidedFindings(
        raised,
        [{ finding: 1, accepted: true, reason: "Reordered." }],
        "Grace gave no decision on it.",
      ),
    ).toEqual([
      { ...raised[0], accepted: true, reason: "Reordered." },
      {
        ...raised[1],
        accepted: false,
        reason: "Grace gave no decision on it.",
      },
    ]);
  });
});

describe("planCheckLines", () => {
  it("lists the findings and what the Manager did; says when the Plan is unchecked", () => {
    expect(planCheckLines(null)).toEqual([]);
    expect(
      planCheckLines({
        reviewers: [
          { agentId: "grace", name: "Grace", answered: false },
          { agentId: "quinta", name: "Quinta", answered: false },
        ],
        findings: [],
        unchecked: true,
      }),
    ).toEqual([
      "Plan Check: none of Grace, Quinta answered, so the Plan is unchecked.",
      "",
    ]);
    expect(
      planCheckLines({
        reviewers: [{ agentId: "grace", name: "Grace", answered: true }],
        findings: decidedFindings(
          raised.slice(0, 1),
          [{ finding: 1, accepted: false, reason: "#11 is already merged." }],
          "",
        ),
        unchecked: false,
      }),
    ).toEqual([
      "Plan Check findings:",
      "- Grace (Order): #13 builds on #11. Declined: #11 is already merged.",
      "",
    ]);
  });
});

describe("within", () => {
  it("leaves out a reviewer that takes longer than two minutes", async () => {
    vi.useFakeTimers();
    try {
      expect(planCheckTimeoutMs).toBe(120_000);
      const late = within(new Promise(() => undefined), planCheckTimeoutMs);
      const failed = expect(late).rejects.toThrow("longer than two minutes");
      await vi.advanceTimersByTimeAsync(planCheckTimeoutMs);
      await failed;
      await expect(
        within(Promise.resolve("in time"), planCheckTimeoutMs),
      ).resolves.toBe("in time");
    } finally {
      vi.useRealTimers();
    }
  });
});
