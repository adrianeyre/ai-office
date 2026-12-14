import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  type ReviewVerdict,
  type VerdictComment,
} from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkProofs,
  citationHolds,
  createSandboxProofRunner,
  proofBudget,
  proofOutcomeOf,
  proofOutput,
  proofsCouldNotRun,
  provenVerdict,
  type ProofRunner,
} from "./proofs.ts";

// Proofs (Proofs, Plan Checks and Sweeps PRD, FR-152 to FR-159; ADR 0021).

const exec = promisify(execFile);

const blocking = (
  body: string,
  proof?: VerdictComment["proof"],
): VerdictComment => ({
  severity: "blocking",
  path: "src/basket.ts",
  line: 3,
  body,
  ...(proof === undefined ? {} : { proof }),
});

const verdictOf = (...comments: VerdictComment[]): ReviewVerdict => ({
  verdict: comments.some(({ severity }) => severity === "blocking")
    ? "changes_requested"
    : "approve",
  summary: "Two problems.",
  comments,
});

describe("what a Command or Test Proof showed", () => {
  it("holds when its output contains the expected text, whatever the exit code", () => {
    expect(
      proofOutcomeOf(
        { status: "ran", exitCode: 1, output: "FAIL Expected 2, received 3" },
        "Expected 2, received 3",
      ),
    ).toEqual({ outcome: "held" });
    expect(
      proofOutcomeOf(
        { status: "ran", exitCode: 0, output: "it printed 3" },
        "  3",
      ).outcome,
    ).toBe("held");
  });

  it("is Unproven when it ran and the output lacks the expected text", () => {
    expect(
      proofOutcomeOf(
        { status: "ran", exitCode: 0, output: "All tests passed" },
        "Expected 2",
      ),
    ).toEqual({ outcome: "did_not_hold" });
  });

  it("couldn't run on a timeout or a command not found", () => {
    expect(
      proofOutcomeOf(
        { status: "could_not_run", reason: "timed_out", output: "" },
        "x",
      ),
    ).toEqual({ outcome: "could_not_run", reason: "timed_out" });
    expect(
      proofOutcomeOf(
        { status: "ran", exitCode: 127, output: "sh: vitset: not found" },
        "Expected 2",
      ),
    ).toEqual({ outcome: "could_not_run", reason: "command_not_found" });
    expect(
      proofOutcomeOf(
        {
          status: "ran",
          exitCode: 1,
          output: "bash: pnpx: command not found",
        },
        "Expected 2",
      ),
    ).toEqual({ outcome: "could_not_run", reason: "command_not_found" });
  });

  it("keeps its output masked of secrets and cut to 4,000 characters", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const output = proofOutput(`token ${secret}\n${"x".repeat(5000)}`);
    expect(output).not.toContain(secret);
    expect(output).toHaveLength(4000);
    expect(output.endsWith("…")).toBe(true);
    const registered = createRedactor({ secrets: ["hunter2-hunter2"] });
    expect(proofOutput("pw hunter2-hunter2", registered)).not.toContain(
      "hunter2-hunter2",
    );
  });
});

describe("a Citation", () => {
  const given = {
    guidelines: [
      {
        name: "tech",
        content:
          "---\ninclusion: always\n---\n\n- Money is kept in pence, as integers.\n",
      },
    ],
    criteria: ["R2.1 WHEN a shopper adds a sku THEN the basket SHALL show it"],
  };

  it("holds when it names a Guideline the review was given and quotes it", () => {
    expect(
      citationHolds(
        {
          kind: "citation",
          guideline: "tech",
          quote: "Money is kept in pence,  as integers.",
          diff: "+ const total = 1.5;",
        },
        given,
      ).held,
    ).toBe(true);
  });

  it("holds when it names one of the issue's Acceptance Criteria and quotes it", () => {
    expect(
      citationHolds(
        {
          kind: "citation",
          criterion: "r2.1",
          quote: "the basket SHALL show it",
          diff: "- show(sku)",
        },
        given,
      ).held,
    ).toBe(true);
  });

  it("does not hold for a Guideline the review was not given, a criterion the issue lacks, or a quote it does not say", () => {
    for (const proof of [
      {
        kind: "citation" as const,
        guideline: "security",
        quote: "Money is kept in pence",
        diff: "x",
      },
      {
        kind: "citation" as const,
        criterion: "R9.9",
        quote: "the basket SHALL show it",
        diff: "x",
      },
      {
        kind: "citation" as const,
        guideline: "tech",
        quote: "Money is kept in pounds",
        diff: "x",
      },
    ]) {
      expect(citationHolds(proof, given).held).toBe(false);
    }
  });
});

describe("an Unproven comment", () => {
  it("is kept as a nit, saying why, and a reviewer with only Unproven blocking comments approves", () => {
    const verdict = verdictOf(
      blocking("No Proof."),
      blocking("Wrong total.", {
        kind: "command",
        command: "pnpm test",
        expected: "Expected 2",
      }),
    );
    const kept = provenVerdict(verdict, [
      {
        index: 1,
        proof: {
          kind: "command",
          command: "pnpm test",
          expected: "Expected 2",
        },
        result: { outcome: "did_not_hold", output: "All passed" },
      },
    ]);
    expect(kept.verdict).toBe("approve");
    expect(kept.comments).toEqual([
      expect.objectContaining({ severity: "nit", unproven: "missing" }),
      expect.objectContaining({
        severity: "nit",
        unproven: "did_not_hold",
        proofResult: { outcome: "did_not_hold", output: "All passed" },
      }),
    ]);
  });

  it("is not made of a blocking comment whose Proof held", () => {
    const proof = {
      kind: "command" as const,
      command: "pnpm test",
      expected: "Expected 2",
    };
    const kept = provenVerdict(verdictOf(blocking("Wrong total.", proof)), [
      { index: 0, proof, result: { outcome: "held", output: "Expected 2" } },
    ]);
    expect(kept.verdict).toBe("changes_requested");
    expect(kept.comments[0]).toMatchObject({
      severity: "blocking",
      proofResult: { outcome: "held" },
    });
    expect(kept.comments[0]?.unproven).toBeUndefined();
  });
});

describe("a round whose Proofs couldn't run", () => {
  const ran = (outcome: "held" | "did_not_hold" | "could_not_run") => ({
    ...blocking("x", { kind: "command", command: "x", expected: "x" }),
    proofResult: { outcome, output: "" },
  });
  const cited = {
    ...blocking("x", {
      kind: "citation",
      guideline: "tech",
      quote: "x",
      diff: "x",
    }),
    proofResult: { outcome: "could_not_run" as const, output: "" },
  };

  it("is one where every Command and Test Proof couldn't run", () => {
    expect(
      proofsCouldNotRun([
        { verdict: verdictOf(ran("could_not_run")) },
        { verdict: verdictOf(ran("could_not_run"), cited) },
      ]),
    ).toBe(true);
    expect(
      proofsCouldNotRun([
        { verdict: verdictOf(ran("could_not_run"), ran("held")) },
      ]),
    ).toBe(false);
  });

  it("is never one of Citations only, or of no Proofs", () => {
    expect(proofsCouldNotRun([{ verdict: verdictOf(cited) }])).toBe(false);
    expect(proofsCouldNotRun([{ verdict: verdictOf(blocking("x")) }])).toBe(
      false,
    );
  });
});

describe("the time Proofs have", () => {
  it("is at most 5 minutes each and 15 minutes a round", async () => {
    let at = 0;
    const budget = proofBudget(() => at);
    expect(budget.left()).toBe(5 * 60 * 1000);
    at = 12 * 60 * 1000;
    expect(budget.left()).toBe(3 * 60 * 1000);
    at = 16 * 60 * 1000;
    expect(budget.left()).toBe(0);

    // A spent round runs no more Proofs: they couldn't run.
    const asked: number[] = [];
    const runner: ProofRunner = {
      run: ({ timeoutMs }) => {
        asked.push(timeoutMs);
        return Promise.resolve({ status: "ran", exitCode: 0, output: "" });
      },
    };
    const checked = await checkProofs({
      verdict: verdictOf(
        blocking("x", { kind: "command", command: "x", expected: "y" }),
      ),
      runner,
      floor: { id: "web-shop", repository: "adrianeyre/web-shop" },
      pullRequest: { number: 2, branch: "b", headSha: "abc" },
      given: { guidelines: [], criteria: [] },
      budget,
      redactor: createRedactor(),
      signal: new AbortController().signal,
    });
    expect(asked).toEqual([]);
    expect(checked[0]).toMatchObject({
      result: { outcome: "could_not_run" },
      reason: "timed_out",
    });
  });
});

describe("the sandbox Proof runner", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  it("runs on a throwaway copy of the pull request's head, which it deletes, pushing nothing and changing no branch", async () => {
    root = await mkdtemp(join(tmpdir(), "ai-office-proofs-"));
    const remote = join(root, "web-shop.git");
    const seed = join(root, "seed");
    const git = (cwd: string, ...args: string[]) =>
      exec("git", args, { cwd }).then(({ stdout }) => stdout.trim());
    await exec("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
    await exec("git", ["init", "--quiet", "-b", "main", seed]);
    await git(seed, "config", "user.email", "test@example.com");
    await git(seed, "config", "user.name", "Test");
    await writeFile(join(seed, "basket.txt"), "total: 3\n");
    await git(seed, "add", "-A");
    await git(seed, "commit", "--quiet", "-m", "basket");
    await git(seed, "checkout", "--quiet", "-b", "ai-office/1-add-a-basket");
    await git(
      seed,
      "push",
      "--quiet",
      remote,
      "main",
      "ai-office/1-add-a-basket",
    );
    const head = await git(seed, "rev-parse", "HEAD");
    const branchesBefore = await git(remote, "branch", "--list");

    const github = createFakeGitHub();
    github.installRepository("adrianeyre/web-shop");
    const workDir = join(root, "proofs");
    const commands: string[] = [];
    const runner = createSandboxProofRunner({
      github,
      // A bind-mount provider in name only: the test's createSandbox runs
      // nothing in it.
      sandbox: () =>
        ({
          tag: "bind-mount",
          name: "host",
          env: {},
          create: () => Promise.reject(new Error("unused")),
        }) as never,
      workDir,
      cloneUrl: () => remote,
      // A sandbox that runs on the host, in the copy itself.
      createSandbox: (async (options: { cwd: string; branch: string }) => {
        await git(options.cwd, "checkout", "--quiet", "-b", options.branch);
        await git(options.cwd, "config", "user.email", "proof@example.com");
        await git(options.cwd, "config", "user.name", "Proof");
        return {
          branch: options.branch,
          worktreePath: options.cwd,
          exec: async (command: string) => {
            commands.push(command);
            const { stdout, stderr } = await exec("sh", ["-c", command], {
              cwd: options.cwd,
            }).catch((error: unknown) => {
              const failed = error as { stdout?: string; stderr?: string };
              return {
                stdout: failed.stdout ?? "",
                stderr: failed.stderr ?? "",
              };
            });
            return { stdout, stderr, exitCode: 0 };
          },
          close: () => Promise.resolve({}),
        };
      }) as never,
    });

    // A Test Proof that also tries to commit and push what it changed.
    const run = await runner.run({
      floor: { id: "web-shop", repository: "adrianeyre/web-shop" },
      pullRequest: {
        number: 2,
        branch: "ai-office/1-add-a-basket",
        headSha: head,
      },
      proof: {
        kind: "test",
        path: "test/total.proof.sh",
        content:
          "grep 'total: 3' basket.txt && echo 'Expected 2, received 3'\n",
        command:
          "sh test/total.proof.sh; git add -A; git commit --quiet -m proof; git push origin HEAD:ai-office/1-add-a-basket",
        expected: "Expected 2, received 3",
      },
      timeoutMs: 60_000,
      signal: new AbortController().signal,
    });

    expect(run.status).toBe("ran");
    expect(proofOutcomeOf(run, "Expected 2, received 3").outcome).toBe("held");
    expect(commands).toHaveLength(1);
    // Nothing reached the remote: the copy had no way back.
    expect(await git(remote, "rev-parse", "ai-office/1-add-a-basket")).toBe(
      head,
    );
    expect(await git(remote, "branch", "--list")).toBe(branchesBefore);
    // The copy is gone.
    expect(existsSync(workDir) ? await readdir(workDir) : []).toEqual([]);
  });

  it("couldn't run when no copy could be made", async () => {
    root = await mkdtemp(join(tmpdir(), "ai-office-proofs-"));
    const github = createFakeGitHub();
    github.installRepository("adrianeyre/web-shop");
    const run = await createSandboxProofRunner({
      github,
      sandbox: () => {
        throw new Error("unused");
      },
      workDir: join(root, "proofs"),
      cloneUrl: () => join(root ?? "", "missing.git"),
    }).run({
      floor: { id: "web-shop", repository: "adrianeyre/web-shop" },
      pullRequest: { number: 2, branch: "b", headSha: "abc" },
      proof: { kind: "command", command: "true", expected: "x" },
      timeoutMs: 1000,
      signal: new AbortController().signal,
    });
    expect(run).toMatchObject({ status: "could_not_run", reason: "no_copy" });
  });
});
