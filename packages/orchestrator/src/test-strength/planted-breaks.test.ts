import type { PullRequestFile } from "@ai-office/github";
import type { PlantedBreakRule } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { changedFileKind } from "./paths.ts";
import {
  addedLines,
  beforePatch,
  breaksIn,
  plantBreaks,
  withBreak,
} from "./planted-breaks.ts";

// Planted Breaks (Test Strength PRD, FR-414 to FR-416): each rule and what
// it leaves alone, only the lines a pull request adds, and the same choice
// for the same head.

const every = (content: string): Set<number> =>
  new Set(content.split("\n").map((_, index) => index + 1));

/** What one rule makes of some code, every line of it new. */
const broken = (
  rule: PlantedBreakRule,
  code: string,
  path = "src/a.ts",
): string[] => {
  const read = breaksIn(path, code, every(code));
  if (read === undefined) {
    throw new Error(`Could not read: ${code}`);
  }
  return read.candidates
    .filter((candidate) => candidate.rule === rule)
    .map((candidate) => withBreak(code, candidate));
};

describe("the rules that make Planted Breaks", () => {
  it.each([
    ["if (a < b) go();", "if (a <= b) go();"],
    ["if (a <= b) go();", "if (a < b) go();"],
    ["if (a > b) go();", "if (a >= b) go();"],
    ["if (total /* > */ >= 50) go();", "if (total /* > */ > 50) go();"],
  ])("changes a comparison's boundary: %s", (code, expected) => {
    expect(broken("comparison_boundary", code)).toEqual([expected]);
  });

  it("has no boundary for an equality, a shift or a type's brackets", () => {
    expect(broken("comparison_boundary", "x = a === b;")).toEqual([]);
    expect(broken("comparison_boundary", "x = a << b;")).toEqual([]);
    expect(
      broken("comparison_boundary", "x = f<string>(a as Map<A, B>);"),
    ).toEqual([]);
  });

  it.each([
    ["x = a < b;", "x = a > b;"],
    ["x = a >= b;", "x = a <= b;"],
    ["x = a === b;", "x = a !== b;"],
    ["x = a !== b;", "x = a === b;"],
    ["x = a == b;", "x = a != b;"],
  ])("changes a comparison's direction: %s", (code, expected) => {
    expect(broken("comparison_direction", code)).toEqual([expected]);
  });

  it("leaves in and instanceof alone", () => {
    expect(
      broken("comparison_direction", "x = 'a' in b; y = c instanceof D;"),
    ).toEqual([]);
  });

  it.each([
    ["if (ready) go();", "if (!(ready)) go();"],
    ["while (a && b) go();", "while (!(a && b)) go();"],
    ["x = ready ? 1 : 2;", "x = !(ready) ? 1 : 2;"],
    ["for (; more; ) go();", "for (; !(more); ) go();"],
  ])("negates a condition: %s", (code, expected) => {
    expect(broken("condition_negated", code)).toEqual([expected]);
  });

  it("does not negate an equality, which its direction does already", () => {
    expect(broken("condition_negated", "if (a === b) go();")).toEqual([]);
    expect(broken("condition_negated", "for (;;) go();")).toEqual([]);
  });

  it("swaps && and ||, and leaves ?? alone", () => {
    expect(broken("logic_swapped", "x = a && b;")).toEqual(["x = a || b;"]);
    expect(broken("logic_swapped", "x = a || b;")).toEqual(["x = a && b;"]);
    expect(broken("logic_swapped", "x = a ?? b;")).toEqual([]);
  });

  it.each([
    ["x = a + b;", "x = a - b;"],
    ["x = a - b;", "x = a + b;"],
    ["x = a * b;", "x = a / b;"],
    ["x = a / b;", "x = a * b;"],
    ["x = a % b;", "x = a * b;"],
    ["x += b;", "x -= b;"],
  ])("swaps arithmetic: %s", (code, expected) => {
    expect(broken("arithmetic_swapped", code)).toEqual([expected]);
  });

  it("leaves joining text, ++ and a sign alone", () => {
    for (const code of [
      'x = "a" + b;',
      "x = a + `b` + c;",
      'x += "a";',
      "x++;",
      "x = -a;",
    ]) {
      expect(broken("arithmetic_swapped", code)).toEqual([]);
    }
  });

  it.each([
    ["return true;", "return false;"],
    ["return 0;", "return 1;"],
    ["return 12;", "return 0;"],
    ['return "a";', 'return "";'],
    ['return "";', 'return "broken";'],
    ["return [a];", "return [];"],
    ["return total(a);", "return undefined as never;"],
  ])("replaces a returned value: %s", (code, expected) => {
    expect(broken("return_replaced", code)).toEqual([expected]);
  });

  it("replaces what an arrow function returns, and an element", () => {
    expect(
      broken("return_replaced", "const f = (a) => ({ a });", "a.js"),
    ).toEqual(["const f = (a) => (undefined);"]);
    expect(
      broken("return_replaced", "const F = () => <p>Hi</p>;", "a.tsx"),
    ).toEqual(["const F = () => null;"]);
  });

  it("leaves an empty return, null, undefined and a returned function alone", () => {
    for (const code of [
      "return;",
      "return null;",
      "return undefined;",
      "return () => { go(); };",
    ]) {
      expect(broken("return_replaced", code)).toEqual([]);
    }
  });

  it.each([
    ["save(order);", "void 0;"],
    ["await cart.save();", "void 0;"],
    ["cart?.save();", "void 0;"],
    ["if (a) save(order)", "if (a) void 0;"],
  ])("removes a call whose result is unused: %s", (code, expected) => {
    expect(broken("call_removed", code)).toEqual([expected]);
  });

  it("leaves a used call, console, super and an assignment alone", () => {
    for (const code of [
      "x = save(order);",
      "console.log(order);",
      "console.table.call(order);",
      "class A extends B { constructor() { super(); } }",
      "x = 1;",
    ]) {
      expect(broken("call_removed", code)).toEqual([]);
    }
  });

  it("never touches a type, a comment or a string", () => {
    const code = [
      "// if (a < b) return a + b;",
      'const text = "a < b && c";',
      "type Pick<A> = A extends string ? true : false;",
      "interface Cart { total(a: 1 | 2): boolean }",
      "declare function f(a: number): void;",
      "let x: Map<string, 1 | 2> | undefined;",
    ].join("\n");
    expect(breaksIn("a.ts", code, every(code))?.candidates).toEqual([]);
  });

  it("shows the code around an operator, on one line", () => {
    const code = "x =\n  total >=\n  threshold;";
    const [found] =
      breaksIn("a.ts", code, every(code))?.candidates.filter(
        ({ rule }) => rule === "comparison_boundary",
      ) ?? [];
    expect(found).toMatchObject({
      line: 2,
      before: "total >= threshold",
      after: "total > threshold",
    });
  });
});

describe("which changed files have code to break", () => {
  it.each([
    "src/cart.test.ts",
    "tests/cart.ts",
    "src/__tests__/cart.js",
    "e2e/cart.ts",
    "vite.config.ts",
    ".eslintrc.cjs",
    ".github/scripts/run.js",
    "src/types.d.ts",
    "src/generated/api.ts",
    "src/api.gen.ts",
    "pnpm-lock.yaml",
    "README.md",
    "package.json",
    "src/style.css",
  ])("leaves %s out", (path) => {
    expect(changedFileKind(path)).toEqual({ kind: "left_out" });
  });

  it("leaves out what the repository marks generated", () => {
    expect(changedFileKind("src/api.ts", () => true)).toEqual({
      kind: "left_out",
    });
  });

  it("breaks TypeScript and JavaScript, and names any other language", () => {
    for (const path of ["src/a.ts", "a.tsx", "a.mjs", "lib/a.jsx", "a.cts"]) {
      expect(changedFileKind(path)).toEqual({ kind: "breakable" });
    }
    expect(changedFileKind("app/a.py")).toEqual({
      kind: "other",
      language: "Python",
    });
    expect(changedFileKind("src/constructor")).toEqual({ kind: "left_out" });
  });
});

describe("a patch", () => {
  const patch = [
    "@@ -1,4 +1,4 @@",
    " one",
    "-two",
    "+TWO",
    "+and a half",
    " three",
    "-four",
    "@@ -9 +9,2 @@ function f()",
    " nine",
    "+ten",
    "\\ No newline at end of file",
  ].join("\n");
  const content = "one\nTWO\nand a half\nthree\n5\n6\n7\n8\nnine\nten";

  it("gives the lines it adds", () => {
    expect([...addedLines(patch)]).toEqual([2, 3, 10]);
  });

  it("is undone, with the lines it removed", () => {
    const before = beforePatch(content, patch);
    expect(before.content).toBe("one\ntwo\nthree\nfour\n5\n6\n7\n8\nnine");
    expect([...before.removed]).toEqual([2, 4]);
  });

  it("that only removes lines is undone where they were", () => {
    expect(beforePatch("a\nd", "@@ -2,2 +1,0 @@\n-b\n-c").content).toBe(
      "a\nb\nc\nd",
    );
  });
});

const file = (
  path: string,
  content: string,
  changes: Partial<PullRequestFile> = {},
): PullRequestFile & { readonly content: string } => ({
  path,
  status: "added",
  patch: [
    `@@ -0,0 +1,${String(content.split("\n").length)} @@`,
    ...content.split("\n").map((line) => `+${line}`),
  ].join("\n"),
  content,
  ...changes,
});

const planted = (
  files: readonly (PullRequestFile & { readonly content: string })[],
  headSha = "a1b2c3",
) =>
  plantBreaks({
    headSha,
    files,
    contentOf: (path) =>
      Promise.resolve(files.find((each) => each.path === path)?.content),
  });

describe("the Planted Breaks of a pull request", () => {
  const comparisons = (many: number): string =>
    Array.from(
      { length: many },
      (_, index) => `export const x${String(index)} = a < b;`,
    ).join("\n");

  it("breaks only the lines it adds, never one it only passes", async () => {
    const content = "x = a < b;\ny = c < d;\nz = [\n  e < f,\n];";
    const result = await planted([
      file("src/a.ts", content, {
        status: "modified",
        patch: "@@ -1,2 +1,2 @@\n x = a < b;\n-y = c > d;\n+y = c < d;",
      }),
    ]);
    if (result.outcome !== "planted") {
      throw new Error("Expected breaks.");
    }
    expect(new Set(result.breaks.map(({ line }) => line))).toEqual(
      new Set([2]),
    );
    expect(result.breaks.map(({ after }) => after).sort()).toEqual([
      "c <= d",
      "c > d",
    ]);
  });

  it("makes at most 30, spread across the files, a new line first", async () => {
    const result = await planted([
      file("src/a.ts", comparisons(100)),
      file("src/b.ts", comparisons(40)),
      file("src/c.ts", comparisons(2)),
    ]);
    if (result.outcome !== "planted") {
      throw new Error("Expected breaks.");
    }
    expect(result.breaks).toHaveLength(30);
    expect(result.breaks.map(({ id }) => id).slice(0, 3)).toEqual([
      "B1",
      "B2",
      "B3",
    ]);
    const of = (path: string) =>
      result.breaks.filter((each) => each.path === path);
    expect(of("src/a.ts")).toHaveLength(13);
    expect(of("src/b.ts")).toHaveLength(13);
    expect(of("src/c.ts")).toHaveLength(4);
    expect(new Set(of("src/a.ts").map(({ line }) => line)).size).toBe(13);
  });

  it("gives the same breaks for the same head, and others for another", async () => {
    const files = [
      file("src/a.ts", comparisons(80)),
      file("src/b.ts", comparisons(80)),
    ];
    const first = await planted(files);
    expect(await planted([...files].reverse())).toEqual(first);
    expect(await planted(files, "d4e5f6")).not.toEqual(first);
  });

  it("names a language it cannot break, and makes none", async () => {
    expect(
      await planted([file("app/a.py", "x = a < b"), file("a.test.ts", "f();")]),
    ).toEqual({
      outcome: "not_measured",
      reason: "Python",
      languages: ["Python"],
    });
    expect(
      await planted([file("app/a.go", "x"), file("src/a.ts", "x = a < b;")]),
    ).toMatchObject({ outcome: "planted", languages: ["Go"] });
  });

  it("has nothing to measure when no code changed", async () => {
    expect(
      await planted([
        file("README.md", "Hello"),
        file("src/a.test.ts", "expect(a < b).toBe(true);"),
        file("src/types.ts", "// A cart.\nexport interface Cart { id: 1 }"),
        file("src/cart.ts", "// New words.\nf(a < b);", {
          status: "modified",
          patch: "@@ -1,2 +1,2 @@\n-// Old words.\n+// New words.\n f(a < b);",
        }),
        file("src/id.ts", "type Id = string;\nf();", {
          status: "modified",
          patch:
            "@@ -1,2 +1,2 @@\n-type Id = number;\n+type Id = string;\n f();",
        }),
      ]),
    ).toEqual({ outcome: "nothing_to_measure" });
  });

  it("is not measured when only code no rule breaks changed, never nothing", async () => {
    const notMeasured = {
      outcome: "not_measured",
      reason: "the rules can break none of the changed lines",
    };
    // A value.
    expect(
      await planted([file("a.ts", "export const limit = 5;")]),
    ).toMatchObject(notMeasured);
    // Text over several lines, which only its middle changed of.
    expect(
      await planted([
        file("a.ts", "const query = `\nSELECT 2\n`;", {
          status: "modified",
          patch: "@@ -1,3 +1,3 @@\n const query = `\n-SELECT 1\n+SELECT 2\n `;",
        }),
      ]),
    ).toMatchObject(notMeasured);
    // Only removed.
    expect(
      await planted([
        file("a.ts", "f();", {
          status: "modified",
          patch: "@@ -1,2 +1 @@\n-guard();\n f();",
        }),
      ]),
    ).toMatchObject(notMeasured);
    expect(
      await planted([
        file("a.ts", "", {
          status: "removed",
          patch: "@@ -1 +0,0 @@\n-guard();",
        }),
      ]),
    ).toMatchObject(notMeasured);
  });

  it("says when a file is too large to show, or cannot be read", async () => {
    expect(
      await planted([
        file("a.ts", "x = a < b;", { patch: null, additions: 9000 }),
        file("b.ts", "const = <<<<;"),
      ]),
    ).toEqual({
      outcome: "not_measured",
      reason: "code that could not be read, files too large for GitHub to show",
      languages: [
        "code that could not be read",
        "files too large for GitHub to show",
      ],
    });
    // Renamed, with nothing changed in it.
    expect(
      await planted([
        file("c.ts", "x = a < b;", {
          status: "renamed",
          patch: null,
          additions: 0,
          deletions: 0,
        }),
      ]),
    ).toEqual({ outcome: "nothing_to_measure" });
  });

  it("only makes breaks the code still parses with", async () => {
    const content = [
      "export async function total(items: Item[]) {",
      "  for (const item of items) await item.load();",
      "  if (items.length === 0 || !items.some((i) => i.price > 0)) return 0;",
      "  const sum = items.reduce((a, b) => a + b.price * b.many, 0);",
      "  if (sum >= 50 && sum < 100) return sum - sum / 10;",
      "  notify(sum)",
      "  return sum;",
      "}",
    ].join("\n");
    const result = await planted([file("src/total.ts", content)]);
    if (result.outcome !== "planted") {
      throw new Error("Expected breaks.");
    }
    expect(result.breaks.length).toBeGreaterThan(15);
    for (const each of result.breaks) {
      const after = withBreak(content, each);
      expect(after).not.toBe(content);
      expect(breaksIn("src/total.ts", after, new Set())).toBeDefined();
      expect(each.after).not.toBe(each.before);
    }
  });
});
