import type {
  BundleMeasure,
  PageMeasure,
  PageViolation,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import {
  compareAccessibility,
  compareBundles,
  compareSpeed,
  median,
  withoutHash,
} from "./compare.ts";

// The Regression Budgets' rules (their PRD, FR-549 to FR-553, §7): each
// limit at, below and above it.

const bundle = (files: Record<string, number>): BundleMeasure => ({
  found: true,
  files: Object.entries(files).map(([path, bytes]) => ({ path, bytes })),
});
const limits = { percent: 5, kb: 10 };

describe("bundle size (FR-549, FR-550)", () => {
  it.each([
    // [before, after, verdict]: past 5% is over 210,000, past 10 kB as well.
    [200_000, 210_000, "within"],
    [200_000, 210_001, "blocked"],
    // Past 10 kB, and exactly 5%.
    [400_000, 420_000, "within"],
    [400_000, 420_001, "blocked"],
    // Past 5% by far, but 10 kB exactly.
    [20_000, 30_000, "within"],
    [20_000, 30_001, "blocked"],
    [0, 10_000, "within"],
    [0, 10_001, "blocked"],
    [200_000, 100_000, "within"],
    [200_000, 200_000, "within"],
  ])("from %i to %i bytes is %s", (before, after, verdict) => {
    expect(
      compareBundles(
        bundle(before === 0 ? {} : { "a.js": before }),
        bundle({ "a.js": after }),
        limits,
      ).verdict,
    ).toBe(verdict);
  });

  it("says how much it grew, and names the files that did, most first", () => {
    expect(
      compareBundles(
        bundle({
          "assets/index-B3kd9_Ls.js": 170_000,
          "assets/index-DiwrgTda.css": 10_000,
        }),
        bundle({
          "assets/index-Ck2f0aZ1.js": 200_000,
          "assets/index-DiwrgTda.css": 9_000,
          "assets/date-Zz81kQpe.js": 5_000,
        }),
        limits,
      ),
    ).toEqual({
      kind: "bundle",
      verdict: "blocked",
      text: "Bundle size grew by 34 kB (18.9%), past 5% and 10 kB: from 180 kB to 214 kB gzipped.",
      causes: [
        "`assets/index.js` grew by 30 kB, from 170 kB to 200 kB.",
        "`assets/date.js` is new: 5 kB.",
      ],
    });
  });

  it("takes the Floor's own limits", () => {
    const grown = (percent: number, kb: number) =>
      compareBundles(bundle({ "a.js": 100_000 }), bundle({ "a.js": 130_000 }), {
        percent,
        kb,
      }).verdict;
    expect(grown(30, 10)).toBe("within");
    expect(grown(29.9, 10)).toBe("blocked");
    expect(grown(0, 30)).toBe("within");
    expect(grown(0, 29)).toBe("blocked");
  });

  it("finds a file under any hash, and takes no word for one", () => {
    expect(
      [
        "assets/index-B3kd9_Ls.js",
        "assets/index-DiwrgTda.js",
        "main.8f3ab21c.js",
        "main.8f3ab21c9d0e4f56.chunk.css",
        "chunk-3f9a8b7c.mjs",
        "settings.js",
        "user-settings.js",
        "date-fns.js",
        "module.wasm",
      ].map(withoutHash),
    ).toEqual([
      "assets/index.js",
      "assets/index.js",
      "main.js",
      "main.chunk.css",
      "chunk.mjs",
      "settings.js",
      "user-settings.js",
      "date-fns.js",
      "module.wasm",
    ]);
  });
});

const violation = (
  rule: string,
  elements: readonly (readonly [string, string])[],
): PageViolation => ({
  rule,
  impact: "critical",
  help: "Buttons must have discernible text",
  elements: elements.map(([target, html]) => ({ target, html })),
});
const page = (changes: Partial<PageMeasure> = {}): PageMeasure => ({
  path: "/",
  status: 200,
  violations: [],
  loads: [100, 100, 100, 100, 100],
  ...changes,
});

describe("accessibility (FR-551)", () => {
  const icon = ["button.icon", '<button class="icon">'] as const;
  const other = ["#pay", '<button id="pay">'] as const;

  it("blocks a new violation, naming the page, the rule and the element", () => {
    const finding = compareAccessibility(
      [page({ violations: [violation("button-name", [other])] })],
      [page({ violations: [violation("button-name", [other, icon])] })],
    );
    expect(finding).toEqual({
      kind: "accessibility",
      verdict: "blocked",
      text: "Accessibility: 1 new serious or critical violation on 1 page. The 1 the default branch already has is not counted.",
      causes: [
        "`/`: `button-name` (critical), Buttons must have discernible text, at `button.icon`.",
      ],
    });
  });

  it("does not count one the default branch has, moved or changed", () => {
    const had = [page({ violations: [violation("button-name", [icon])] })];
    for (const element of [
      icon,
      // It moved.
      ["main > button.icon", icon[1]],
      // It changed where it is.
      [icon[0], '<button class="icon big">'],
    ] as const) {
      expect(
        compareAccessibility(had, [
          page({ violations: [violation("button-name", [element])] }),
        ]).verdict,
      ).toBe("within");
    }
  });

  it("counts a second like one it has, and the same element under another rule", () => {
    const had = [page({ violations: [violation("button-name", [icon])] })];
    expect(
      compareAccessibility(had, [
        page({ violations: [violation("button-name", [icon, icon])] }),
      ]).verdict,
    ).toBe("blocked");
    expect(
      compareAccessibility(had, [
        page({ violations: [violation("color-contrast", [icon])] }),
      ]).verdict,
    ).toBe("blocked");
  });

  it("starts a page the default branch does not have with none", () => {
    const now = [page({ violations: [violation("button-name", [icon])] })];
    expect(
      compareAccessibility(
        [page({ status: 404, violations: now[0]?.violations ?? [] })],
        now,
      ).verdict,
    ).toBe("blocked");
  });

  it("never blocks on a page either side could not show, and says so", () => {
    const now = [page({ violations: [violation("button-name", [icon])] })];
    expect(compareAccessibility([page({ status: 500 })], now)).toEqual({
      kind: "accessibility",
      verdict: "not_measured",
      text: "Accessibility was not measured: `/` answered 500 on the default branch.",
      causes: [],
    });
    expect(
      compareAccessibility(
        [page(), page({ path: "/basket" })],
        [page(), page({ path: "/basket", status: null })],
      ),
    ).toMatchObject({
      verdict: "within",
      text: "Accessibility: no new serious or critical violation on 1 page. Not checked: `/basket` did not load.",
    });
  });
});

describe("page speed (FR-552, FR-553)", () => {
  const speed = (was: number, is: number, blocks = false) =>
    compareSpeed(
      [page({ loads: [was, was, was, was, was] })],
      [page({ loads: [is, is, is, is, is] })],
      blocks,
    ).finding;

  it.each([
    // 20% of 1,000 ms, which is 200 ms as well.
    [1000, 1200, "within"],
    [1000, 1201, "warning"],
    // Past 20%, by 200 ms exactly.
    [100, 300, "within"],
    [100, 301, "warning"],
    // Past 200 ms, by 20% exactly.
    [2000, 2400, "within"],
    [2000, 2401, "warning"],
    [1000, 200, "within"],
  ])("from %i to %i ms is %s", (was, is, verdict) => {
    expect(speed(was, is).verdict).toBe(verdict);
  });

  it("only warns until the Owner lets it block", () => {
    expect(speed(240, 640)).toEqual({
      kind: "speed",
      verdict: "warning",
      text: "Page speed: 1 page is slower by more than 20% and 200 ms, which only warns.",
      causes: ["`/` loads 400 ms (166.7%) slower: 640 ms, from 240 ms."],
    });
    expect(speed(240, 640, true).verdict).toBe("blocked");
  });

  it("compares medians, so one slow load decides nothing", () => {
    expect(median([100, 9000, 110, 105, 100])).toBe(105);
    expect(median([100, 200])).toBe(150);
    expect(median([])).toBeUndefined();
    expect(
      compareSpeed(
        [page()],
        [page({ loads: [100, 9000, 100, 9000, 100] })],
        true,
      ).finding.verdict,
    ).toBe("within");
  });

  it("measures nothing of a page only one side has", () => {
    expect(
      compareSpeed([page({ status: 404, loads: [] })], [page()], false),
    ).toEqual({
      finding: {
        kind: "speed",
        verdict: "not_measured",
        text: "Page speed was not measured: no page loaded on both sides.",
        causes: [],
      },
      measured: false,
    });
  });
});
