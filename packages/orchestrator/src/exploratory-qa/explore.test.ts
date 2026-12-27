import { maxExploratoryFindings, maxExploratorySteps } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { explore, ExploreError, type ExploreOptions } from "./explore.ts";
import {
  brokenShop,
  finish,
  minusOne,
  standInBrowser,
  type StandInApp,
} from "./fake-explorer.ts";
import { faultKey, stepText } from "./steps.ts";
import type { NewFinding } from "./store.ts";

// The loop of Exploratory QA (its PRD, FR-525 to FR-529, §7): each limit,
// each kind of fault, a fault seen once, and an answer outside the list.

async function exploring(
  app: StandInApp,
  answers: readonly (string | Error)[],
  options: Partial<ExploreOptions> = {},
) {
  const browser = standInBrowser(app);
  const findings: NewFinding[] = [];
  const prompts: string[] = [];
  const left = [...answers];
  const outcome = await explore({
    browser,
    ask: (prompt) => {
      prompts.push(prompt);
      const text = left.shift() ?? finish;
      return text instanceof Error
        ? Promise.reject(text)
        : Promise.resolve({ text, tokens: 100 });
    },
    signal: new AbortController().signal,
    tokenLimit: 200_000,
    halt: () => Promise.resolve(undefined),
    onFinding: (finding) => {
      findings.push(finding);
      return Promise.resolve();
    },
    ...options,
  });
  return { outcome, findings, prompts, sessions: browser.sessions };
}

const click = '{"action": "click", "element": 2}';

describe("what is a finding (FR-527, FR-528)", () => {
  it("is what broke twice more, each time in a new session, with its steps and screenshots (scenario 1)", async () => {
    const { outcome, findings, sessions } = await exploring(
      brokenShop,
      minusOne,
    );
    expect(outcome).toEqual({ outcome: "finished", reason: "", tokens: 300 });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      title: "The server failed: 500 POST /cart",
      observed: "The app answered with a server error: 500 POST /cart",
      steps: [
        "Open /",
        "Type “-1” in the number field “Quantity”",
        "Click the button “Add”",
      ],
    });
    // A screenshot after each step of the second repeat.
    expect(findings[0]?.recording).toHaveLength(3);
    // Exploring, two repeats of the same steps, and exploring on.
    expect(sessions).toHaveLength(4);
    expect(sessions[1]).toEqual(sessions[0]);
    expect(sessions[2]).toEqual(sessions[0]);
  });

  it.each([1, 2])(
    "is not what broke %s time only (scenario 2)",
    async (times) => {
      const { findings, sessions } = await exploring(
        (steps, session) =>
          session <= times ? brokenShop(steps, session) : {},
        minusOne,
      );
      expect(findings).toEqual([]);
      // Given up at the first repeat that did not break.
      expect(sessions).toHaveLength(times + 2);
    },
  );

  it.each([
    [
      { kind: "page_error", detail: "x is undefined" },
      "An error in the page: x is undefined",
    ],
    [
      { kind: "server_error", detail: "503 GET /" },
      "The server failed: 503 GET /",
    ],
    [{ kind: "crash", detail: "at /cart" }, "The page crashed: at /cart"],
    [
      { kind: "no_answer", detail: "the page at / hung" },
      "The app stopped answering: the page at / hung",
    ],
    [{ kind: "blank", detail: "at /" }, "The page was left blank: at /"],
  ] as const)("counts %o", async (fault, title) => {
    const { findings } = await exploring(
      (steps) =>
        steps.length === 2
          ? { faults: [fault], spent: fault.kind === "crash" }
          : {},
      [click],
    );
    expect(findings.map((finding) => finding.title)).toEqual([title]);
  });

  it("is reported once, however often it is met and whatever its numbers", async () => {
    let id = 100;
    const { findings } = await exploring(
      () => ({
        faults: [{ kind: "page_error", detail: `No item ${String(id++)}` }],
      }),
      [click, click],
    );
    expect(findings).toHaveLength(1);
    expect(faultKey({ kind: "server_error", detail: "500 GET /a/1" })).not.toBe(
      faultKey({ kind: "server_error", detail: "503 GET /a/1" }),
    );
  });

  it("stops at the most it reports, and gives up on an app that is always broken", async () => {
    const many = await exploring(
      () => ({
        faults: Array.from({ length: 12 }, (_each, at) => ({
          kind: "page_error" as const,
          detail: "x".repeat(at + 1),
        })),
      }),
      [],
    );
    expect(many.findings).toHaveLength(maxExploratoryFindings);
    expect(many.outcome.outcome).toBe("finished");
    expect(many.prompts).toEqual([]);

    const dead = await exploring(
      () => ({
        spent: true,
        faults: [{ kind: "no_answer", detail: "the page at / hung" }],
      }),
      [],
    );
    expect(dead.findings).toHaveLength(1);
    expect(dead.outcome.reason).toBe("The app could not be used any further.");
  });
});

describe("the steps (FR-525)", () => {
  it.each([
    ["another address", '{"action": "open", "path": "https://example.com/"}'],
    ["one without its scheme", '{"action": "open", "path": "//example.com"}'],
    ["one with a backslash", '{"action": "open", "path": "/\\\\example.com"}'],
    ["a command", '{"action": "run", "command": "env"}'],
    ["a script", '{"action": "open", "path": "javascript:alert(1)"}'],
    ["a key outside the list", '{"action": "press", "key": "Control+L"}'],
    ["an element that is not there", '{"action": "click", "element": 9}'],
    ["no JSON", "I would click Add."],
  ])("never include %s", async (_name, answer) => {
    const { outcome, sessions, prompts } = await exploring(
      () => ({}),
      [answer],
    );
    // Only the first page was opened; it was told, and asked again.
    expect(sessions).toEqual([[{ do: "open", path: "/" }]]);
    expect(prompts[1]).toMatch(/^Your last answer/);
    expect(outcome.outcome).toBe("finished");
  });

  it("end after five answers in a row that name none", async () => {
    const { outcome } = await exploring(
      () => ({}),
      Array.from({ length: 9 }, () => "No."),
    );
    expect(outcome).toEqual({
      outcome: "failed",
      reason: "Its Model kept answering with no step it can take.",
      tokens: 500,
    });
  });

  it("start again after the most one finding may have", async () => {
    const { sessions } = await exploring(
      () => ({}),
      Array.from({ length: maxExploratorySteps + 3 }, () => click),
    );
    expect(sessions.map((steps) => steps.length)).toEqual([
      maxExploratorySteps,
      5,
    ]);
  });

  it("are all it can do, in words", () => {
    const target = { role: "button", name: "Add", nth: 1 };
    expect(
      (
        [
          { do: "double_click", target },
          { do: "type", target: { ...target, nth: 0 }, text: "" },
          { do: "press", key: "Enter" },
          { do: "back" },
          { do: "reload" },
        ] as const
      ).map(stepText),
    ).toEqual([
      "Double-click the button “Add” (number 2 with that name)",
      "Empty the button “Add”",
      "Press Enter",
      "Go back",
      "Reload the page",
    ]);
  });
});

describe("the limits (FR-526)", () => {
  it("stops before a call that could pass its tokens, keeping what it found", async () => {
    const { outcome, findings } = await exploring(
      brokenShop,
      [...minusOne, ...Array.from({ length: 50 }, () => click)],
      { tokenLimit: 2500 },
    );
    expect(outcome.outcome).toBe("token_limit");
    expect(outcome.tokens).toBeLessThanOrEqual(2500);
    expect(findings).toHaveLength(1);
  });

  it("stops at its time, keeping what it found (scenario 3)", async () => {
    const time = new AbortController();
    let asked = 0;
    const { outcome, findings } = await exploring(brokenShop, [], {
      signal: time.signal,
      ask: () => {
        asked += 1;
        if (asked === 3) {
          time.abort();
        }
        return Promise.resolve({ text: minusOne[asked - 1] ?? "", tokens: 7 });
      },
    });
    expect(outcome).toEqual({ outcome: "time_limit", reason: "", tokens: 21 });
    expect(findings).toHaveLength(1);
  });

  it("stops when its Agent is paused at a Token Cap, before a call or by one refused", async () => {
    const paused = {
      outcome: "token_limit",
      reason: "Its Agent is paused at a Token Cap.",
    } as const;
    const before = await exploring(() => ({}), [], {
      halt: () => Promise.resolve(paused),
    });
    expect(before.outcome).toEqual({ ...paused, tokens: 0 });
    expect(before.prompts).toEqual([]);

    let calls = 0;
    const refused = await exploring(() => ({}), [new Error("403")], {
      halt: () => Promise.resolve(calls++ === 0 ? undefined : paused),
    });
    expect(refused.outcome).toEqual({ ...paused, tokens: 0 });
  });

  it("says what it used when it cannot go on", async () => {
    await expect(
      exploring(() => ({}), [click, new Error("The Gateway is down")]),
    ).rejects.toEqual(
      expect.objectContaining<Partial<ExploreError>>({
        name: "ExploreError",
        message: "The Gateway is down",
        tokens: 100,
      }),
    );
  });
});
