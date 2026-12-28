import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import {
  NoCopyError,
  type CopyRun,
  type ThrowawayCopies,
} from "../sandbox/throwaway.ts";
import { createTestStrengthMeter, didNotCompile } from "./measure.ts";

// Measuring Test Strength (its PRD, FR-413 to FR-421), with the copies'
// commands played by a function of the file's content.

const repository = "adrianeyre/web-shop";
const path = "src/price.ts";
const branch = "ai-office/1-price";

const passed: CopyRun = { status: "ran", exitCode: 0, output: "ok" };
const failed: CopyRun = { status: "ran", exitCode: 1, output: "not ok" };

/** What the tests do with a file, and how long they take. */
type Tests = (content: string) => { run: CopyRun; ms?: number };

function setUp(options: {
  readonly content?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly tests: Tests;
  readonly setup?: CopyRun;
  readonly open?: () => void;
}) {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const files = options.files ?? { [path]: options.content ?? "" };
  github.pushCommit(repository, branch, { files });
  let clock = 0;
  let open = 0;
  const commands: string[] = [];
  const copies: ThrowawayCopies = {
    open({ sha }) {
      options.open?.();
      open += 1;
      const client = github.repository(repository);
      const written = new Map<string, string>();
      return Promise.resolve({
        path: "/copy",
        async run(command, { timeoutMs }) {
          commands.push(command);
          if (command === "setup") {
            return options.setup ?? passed;
          }
          const content =
            written.get(path) ?? (await client.getFileContent(path, sha)) ?? "";
          const { run, ms = 1000 } = options.tests(content);
          clock += Math.min(ms, timeoutMs);
          return ms > timeoutMs ? { status: "timed_out", output: "" } : run;
        },
        write(file, content) {
          written.set(file, content);
          return Promise.resolve();
        },
        close() {
          open -= 1;
          return Promise.resolve();
        },
      });
    },
  };
  const meter = createTestStrengthMeter({
    github,
    copies,
    now: () => clock,
  });
  const client = github.repository(repository);
  const work = async (minutes = 15) => {
    const [
      pullRequest = await client.createPullRequest({
        title: "Price",
        body: "",
        head: branch,
        base: "main",
      }),
    ] = await client.listPullRequests({ head: branch });
    return {
      floor: {
        id: "web-shop",
        repository,
        setupCommand: "setup",
        testCommand: "test",
        testStrengthMinutes: minutes,
      },
      pullRequest,
      branch,
      headSha: pullRequest.head.sha,
      signal: new AbortController().signal,
    };
  };
  return {
    github,
    meter,
    work,
    commands,
    open: () => open,
    clock: () => clock,
  };
}

const code = "export const cheap = (price) => price < 10;";

describe("measuring", () => {
  it("counts a break noticed when the tests fail, and lists the rest", async () => {
    const { meter, work, commands, open } = setUp({
      content: code,
      // Tests that check 5 and 20, and never 10.
      tests: (content) => ({
        run:
          content.includes("price > 10") || content.includes("undefined")
            ? failed
            : passed,
      }),
    });
    const { result, unnoticed } = await meter.measure(await work());
    expect(result).toMatchObject({
      outcome: "measured",
      noticed: 2,
      tried: 3,
      notTried: 0,
      notCompiled: 0,
      gaps: [
        {
          path,
          line: 1,
          rule: "comparison_boundary",
          before: "price < 10",
          after: "price <= 10",
          state: "unnoticed",
        },
      ],
    });
    expect(unnoticed.map(({ id }) => id)).toEqual(
      result.gaps.map(({ id }) => id),
    );
    // The setup once, the tests as they are, then once for each break.
    expect(commands).toEqual(["setup", "test", "test", "test", "test"]);
    expect(open()).toBe(0);
  });

  it("notices a break that makes the tests hang, and leaves out one that does not compile", async () => {
    const { meter, work } = setUp({
      content: code,
      tests: (content) =>
        content.includes("price > 10")
          ? { run: passed, ms: 60 * 60_000 }
          : content.includes("<=")
            ? {
                run: {
                  status: "ran",
                  exitCode: 2,
                  output: "src/price.ts(1,3): error TS2365: no",
                },
              }
            : { run: passed },
    });
    expect((await meter.measure(await work())).result).toMatchObject({
      outcome: "measured",
      noticed: 1,
      tried: 2,
      notCompiled: 1,
      notTried: 0,
    });
  });

  it("measures nothing when the tests already fail, or the setup command does", async () => {
    const failing = setUp({ content: code, tests: () => ({ run: failed }) });
    expect((await failing.meter.measure(await failing.work())).result).toEqual(
      expect.objectContaining({
        outcome: "not_measured",
        reason: "the tests already fail without any break",
        tried: 0,
      }),
    );
    expect(failing.commands).toEqual(["setup", "test"]);
    expect(failing.open()).toBe(0);
    const setup = setUp({
      content: code,
      setup: failed,
      tests: () => ({ run: passed }),
    });
    expect((await setup.meter.measure(await setup.work())).result.reason).toBe(
      "the setup command fails in a copy",
    );
  });

  it("stops at the Floor's time limit, and says how many it did not try", async () => {
    const lines = Array.from(
      { length: 10 },
      (_, index) => `export const x${String(index)} = a && b;`,
    ).join("\n");
    const { meter, work, clock } = setUp({
      content: lines,
      tests: () => ({ run: passed, ms: 60_000 }),
    });
    // The tests as they are take one minute of the five.
    expect((await meter.measure(await work(5))).result).toMatchObject({
      outcome: "measured",
      tried: 4,
      notTried: 6,
    });
    expect(clock()).toBe(5 * 60_000);
  });

  it("never counts a break the limit stopped", async () => {
    const { meter, work } = setUp({
      content: "export const x = a && b;",
      tests: (content) => ({
        run: passed,
        ms: content.includes("||") ? 10 * 60_000 : 2.5 * 60_000,
      }),
    });
    expect((await meter.measure(await work(5))).result).toMatchObject({
      outcome: "not_measured",
      reason: "no break could be tried in the 5 minutes allowed",
      notTried: 1,
    });
  });

  it("says so when the tests alone take longer than the limit, or no copy can be made", async () => {
    const slow = setUp({
      content: code,
      tests: () => ({ run: passed, ms: 60 * 60_000 }),
    });
    expect((await slow.meter.measure(await slow.work(5))).result).toMatchObject(
      {
        outcome: "not_measured",
        reason:
          "the tests ran out of time: they took longer than the 5 minutes allowed",
      },
    );
    const none = setUp({
      content: code,
      tests: () => ({ run: passed }),
      open: () => {
        throw new NoCopyError(new Error("no space left"));
      },
    });
    expect((await none.meter.measure(await none.work())).result).toMatchObject({
      outcome: "not_measured",
      reason: "No copy could be made: no space left",
    });
  });

  it("runs nothing when there is nothing to break, or another language changed", async () => {
    const docs = setUp({
      files: { "README.md": "Hi" },
      tests: () => ({ run: passed }),
    });
    expect((await docs.meter.measure(await docs.work())).result.outcome).toBe(
      "nothing_to_measure",
    );
    expect(docs.commands).toEqual([]);
    const python = setUp({
      files: { "app/price.py": "x = a < b" },
      tests: () => ({ run: passed }),
    });
    expect((await python.meter.measure(await python.work())).result).toEqual(
      expect.objectContaining({
        outcome: "not_measured",
        reason: "Python",
        languages: ["Python"],
      }),
    );
    expect(python.commands).toEqual([]);
  });

  it("stops when AI Office does", async () => {
    const { meter, work } = setUp({
      content: code,
      tests: () => ({ run: passed }),
    });
    const stop = new AbortController();
    stop.abort(new Error("stopping"));
    // A copy that cannot open once stopped.
    await expect(
      createTestStrengthMeter({
        github: createFakeGitHub(),
        copies: { open: () => Promise.reject(new Error("unused")) },
      }).measure({ ...(await work()), signal: stop.signal }),
    ).rejects.toThrow("stopping");
    expect(meter).toBeDefined();
  });
});

describe("checking the tests QA added", () => {
  const gap = async (
    files: Readonly<Record<string, string>>,
    noticesAfter: Tests,
  ) => {
    const tests = { current: ((): Tests => () => ({ run: passed }))() };
    const setup = setUp({
      content: code,
      tests: (content) => tests.current(content),
    });
    const work = await setup.work();
    const { unnoticed } = await setup.meter.measure(work);
    const checkedSha = setup.github.pushCommit(repository, branch, { files });
    tests.current = noticesAfter;
    return {
      unnoticed,
      filled: await setup.meter.check({
        ...work,
        checkedSha,
        breaks: unnoticed,
      }),
    };
  };
  const boundaryOnly: Tests = (content) => ({
    run: content.includes("<= 10") ? failed : passed,
  });
  const test = { "src/price.test.ts": "check(10);" };

  it("fills a gap only when they pass on the real code and fail on the break", async () => {
    const { unnoticed, filled } = await gap(test, boundaryOnly);
    expect(unnoticed).toHaveLength(3);
    expect(
      unnoticed.filter(({ id }) => filled.has(id)).map(({ rule }) => rule),
    ).toEqual(["comparison_boundary"]);
  });

  it("fills none when they fail on the real code too", async () => {
    expect((await gap(test, () => ({ run: failed }))).filled.size).toBe(0);
  });

  it("fills none when QA changed the code under test, or added nothing", async () => {
    expect(
      (
        await gap(
          { ...test, [path]: `${code}\n// Easier to test.` },
          boundaryOnly,
        )
      ).filled.size,
    ).toBe(0);
    const setup = setUp({ content: code, tests: () => ({ run: passed }) });
    const work = await setup.work();
    const { unnoticed } = await setup.meter.measure(work);
    const before = setup.commands.length;
    expect(
      (
        await setup.meter.check({
          ...work,
          checkedSha: work.headSha,
          breaks: unnoticed,
        })
      ).size,
    ).toBe(0);
    expect(setup.commands).toHaveLength(before);
  });
});

it("tells not compiling from failing by what was printed", () => {
  const run = (output: string): CopyRun => ({
    status: "ran",
    exitCode: 1,
    output,
  });
  expect(didNotCompile(run("a.ts(1,1): error TS2322: x"), "")).toBe(true);
  expect(didNotCompile(run("✖ 2 problems (2 errors, 0 warnings)"), "")).toBe(
    true,
  );
  expect(didNotCompile(run("Expected 2, received 3"), "")).toBe(false);
  expect(
    didNotCompile(run("SyntaxError: Unexpected end of JSON input"), ""),
  ).toBe(false);
  // Something the passing tests print too.
  expect(didNotCompile(run("error TS1: x"), "error TS1: x")).toBe(false);
});
