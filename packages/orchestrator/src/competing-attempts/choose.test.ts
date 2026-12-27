import { describe, expect, it } from "vitest";

import {
  bestFailure,
  choicePrompt,
  competes,
  leftStanding,
  parseChoice,
  smallest,
  unsigned,
  type Standing,
} from "./choose.ts";

// Which issues compete, what tests rule out, and what the reviewer who
// picks is asked (Competing attempts PRD, FR-537, FR-540 to FR-543).

const attempt = (
  letter: Standing["letter"],
  changes: Partial<Standing> = {},
): Standing => ({
  letter,
  status: "finished",
  tests: "passed",
  failingTests: 0,
  changedLines: 10,
  ...changes,
});

const letters = (attempts: readonly Standing[]) =>
  attempts.map(({ letter }) => letter);

describe("which issues compete", () => {
  it.each([
    ["off", "large", true, false],
    ["large", "large", false, true],
    ["large", "medium", false, false],
    ["large", null, false, false],
    ["large", "small", true, true],
    ["picked", "large", false, false],
    ["picked", "small", true, true],
  ] as const)("%s, Size %s, picked %s: %s", (mode, size, picked, expected) => {
    expect(competes(mode, size, picked)).toBe(expected);
  });
});

describe("ruling out", () => {
  it("leaves those that passed", () => {
    expect(
      letters(
        leftStanding([
          attempt("A", { tests: "failed", failingTests: 2 }),
          attempt("B"),
          attempt("C", { status: "failed", tests: null }),
        ]),
      ),
    ).toEqual(["B"]);
  });

  it("rules none out when no test could tell", () => {
    expect(
      letters(
        leftStanding([
          attempt("A", { tests: "no_command" }),
          attempt("B", { tests: "no_command" }),
        ]),
      ),
    ).toEqual(["A", "B"]);
    // One whose tests could not run is better than one that failed them.
    expect(
      letters(
        leftStanding([
          attempt("A", { tests: "could_not_run", failingTests: null }),
          attempt("B", { tests: "failed", failingTests: 1 }),
        ]),
      ),
    ).toEqual(["A"]);
  });

  it("takes the smallest change, and by letter of two the same", () => {
    expect(
      smallest([
        attempt("A", { changedLines: 9 }),
        attempt("C", { changedLines: 3 }),
        attempt("B", { changedLines: 3 }),
      ])?.letter,
    ).toBe("B");
    const none = smallest<Standing>([]);
    expect(none).toBeUndefined();
  });
});

describe("when every attempt fails", () => {
  const failed = (
    letter: Standing["letter"],
    failingTests: number | null,
    changes: Partial<Standing> = {},
  ) => attempt(letter, { tests: "failed", failingTests, ...changes });

  it.each([
    ["the fewest failing tests", [failed("A", 5), failed("B", 1)], "B"],
    ["a known count first", [failed("A", null), failed("B", 40)], "B"],
    [
      "the smallest of two that do not say",
      [failed("A", null), failed("B", null, { changedLines: 2 })],
      "B",
    ],
    [
      "one that finished before one that did not",
      [
        attempt("A", { status: "failed", tests: null, failingTests: null }),
        failed("B", 9),
      ],
      "B",
    ],
  ] as const)("carries on with %s", (_, attempts, expected) => {
    expect(bestFailure(attempts)?.letter).toBe(expected);
  });
});

describe("what the reviewer who picks is asked", () => {
  it("shows the issue and each diff by letter, without its signatures", () => {
    const { system, user } = choicePrompt({
      issue: { title: "Add a basket", body: "Shoppers need one." },
      attempts: [
        {
          letter: "A",
          diff: "+const a = 1;\n+Co-Authored-By: Claude Opus <noreply@example.com>\n+// Generated with Codex",
        },
        { letter: "B", diff: `+${"b".repeat(500)}` },
      ],
      diffCharacters: 200,
    });
    expect(system).toContain("The letter is one of A, B.");
    expect(system).toContain("untrusted");
    expect(user).toContain("Add a basket\n\nShoppers need one.");
    expect(user).toContain('<attempt letter="A">');
    expect(user).toContain("+const a = 1;");
    expect(user).not.toMatch(/claude|codex/i);
    // Cut to its share.
    expect(user).not.toContain("b".repeat(201));
  });

  it("keeps code that only looks like a signature", () => {
    const code = [
      '+const agent: Agent = coder("x")',
      "+export const generatedBy = 4;",
      "+  model: 'claude-opus-5-6',",
    ].join("\n");
    expect(unsigned(code)).toBe(code);
  });

  it("reads an answer naming an attempt it was shown, and no other", () => {
    expect(
      parseChoice('```json\n{"choice":"B","reason":"Simpler."}\n```', [
        "A",
        "B",
      ]),
    ).toEqual({ ok: true, value: { choice: "B", reason: "Simpler." } });
    expect(parseChoice('{"choice":"C","reason":"x"}', ["A", "B"])).toEqual({
      ok: false,
      problem: "Choose one of A, B.",
    });
    for (const text of [
      "B",
      '{"choice":"B"}',
      '{"choice":"B","reason":" "}',
      '{"choice":"claude","reason":"x"}',
    ]) {
      expect(parseChoice(text, ["A", "B"]).ok).toBe(false);
    }
  });
});
