import { expect, it } from "vitest";

import { compareModels, scoreVerdict } from "./score.ts";

// A Reviewer Trial's scoring (Reviewer trials PRD, FR-342, FR-345).

const comment = (
  path: string,
  line: number,
  severity: "blocking" | "nit" = "blocking",
) => ({ severity, path, line, body: `${path}:${String(line)}` });
const verdict = (...comments: ReturnType<typeof comment>[]) => ({
  verdict: "changes_requested" as const,
  summary: "",
  comments,
});

it("catches a bug with a blocking comment on its file within ten lines", () => {
  const bug = { path: "a.ts", line: 20 };
  for (const [line, caught] of [
    [9, 0],
    [10, 1],
    [30, 1],
    [31, 0],
  ] as const) {
    const scored = scoreVerdict([bug], verdict(comment("a.ts", line)));
    expect([scored.caught, scored.wrongBlocks.length]).toEqual([
      caught,
      1 - caught,
    ]);
  }
  expect(scoreVerdict([bug], verdict(comment("b.ts", 20))).caught).toBe(0);
  expect(scoreVerdict([bug], verdict(comment("a.ts", 20, "nit")))).toEqual({
    caught: 0,
    wrongBlocks: [],
  });
});

it("counts one comment for every bug it is near, and a bug once", () => {
  const bugs = [
    { path: "a.ts", line: 20 },
    { path: "a.ts", line: 25 },
  ];
  expect(scoreVerdict(bugs, verdict(comment("a.ts", 22)))).toEqual({
    caught: 2,
    wrongBlocks: [],
  });
  expect(
    scoreVerdict(
      bugs.slice(0, 1),
      verdict(comment("a.ts", 19), comment("a.ts", 21)),
    ),
  ).toEqual({ caught: 1, wrongBlocks: [] });
});

it("marks fewer than ten bugs compared as too few, and no price as unknown", () => {
  const review = (model: string, bugs: number, cost: number | null) => ({
    pullRequest: bugs,
    model,
    readable: true,
    bugs,
    caught: 1,
    wrongBlocks: [],
    tokens: 10,
    cost,
  });
  const reviews = (second: number) => [
    review("a", 5, 0.1),
    review("b", 5, 0.1),
    review("a", second, 0.2),
    review("b", second, null),
  ];
  expect(compareModels(["a", "b"], reviews(4)).tooFew).toBe(true);
  const fair = compareModels(["a", "b"], reviews(6));
  expect(fair).toMatchObject({
    comparedBugs: 11,
    comparedPullRequests: 2,
    tooFew: false,
  });
  expect(fair.results.map(({ cost }) => cost)).toEqual([
    expect.closeTo(0.3),
    null,
  ]);
  expect(compareModels(["a", "b"], [])).toMatchObject({
    comparedBugs: 0,
    tooFew: true,
    results: [{ caught: 0, cost: 0 }, { caught: 0 }],
  });
});
