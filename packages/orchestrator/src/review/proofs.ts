import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import type { GitHubApp, InstallationToken, Repository } from "@ai-office/github";
import {
  createRedactor,
  maxProofOutput,
  specCriterionId,
  type Guideline,
  type Proof,
  type ProofOutcome,
  type ProofResult,
  type Redactor,
  type ReviewVerdict,
  type UnprovenReason,
  type VerdictComment,
} from "@ai-office/shared";
import {
  createSandbox as sandcastleCreateSandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";

import { runGit } from "../git/command.ts";
import { cloneRepository } from "../sandbox/clone.ts";
import {
  allowListed,
  sandboxEnvironment,
  type SandboxEnvironment,
} from "../sandbox/environment.ts";

// Proofs (Proofs, Plan Checks and Sweeps PRD, FR-152 to FR-159; ADR 0021):
// on a Floor with "Proofs required" on, each blocking comment a reviewer
// gives carries one Proof, which AI Office checks before the comment
// counts.
//
// - **A Command Proof** is a shell command and the text its output must
//   contain to show the failure; **a Test Proof** adds a test file first,
//   then runs its command. Each runs in a sandbox on a throwaway copy of
//   the pull request's head, on a branch of its own: the copy is deleted
//   afterwards and nothing is pushed, so the pull request's branch never
//   changes. Each has 5 minutes, and a round's Proofs 15 minutes in all.
//   It holds when its output contains the expected text; it did not hold
//   when it ran and does not; it couldn't run on a timeout, a command not
//   found, or no copy made.
// - **A Citation** names a Guideline the review was given, or one of the
//   issue's Acceptance Criteria, with a quote from it and the part of the
//   diff it breaks. It holds when that Guideline or Criterion exists and
//   says what it quotes; plain code checks it, running nothing.
// - **An Unproven comment**, a blocking one whose Proof is missing or did
//   not hold or couldn't run, is posted and kept as a nit, marked
//   Unproven with why, so it blocks nothing: a reviewer whose blocking
//   comments are all Unproven counts as approving.
// - **Output** is masked of secrets and cut to 4,000 characters wherever
//   it is kept, posted or published.

/** How long one Proof may run: 5 minutes. */
export const proofTimeoutMs = 5 * 60 * 1000;
/** How long a round's Proofs may run in all: 15 minutes. */
export const roundProofsMs = 15 * 60 * 1000;

/** Why a Proof couldn't run. */
export type CouldNotRunReason = "timed_out" | "command_not_found" | "no_copy";

/** What running a Command or Test Proof gave. */
export type ProofRun =
  | {
      readonly status: "ran";
      readonly exitCode: number;
      readonly output: string;
    }
  | {
      readonly status: "could_not_run";
      readonly reason: CouldNotRunReason;
      readonly output: string;
    };

/** A Command or Test Proof to run. */
export type RunnableProof = Extract<Proof, { kind: "command" | "test" }>;

/** Runs Command and Test Proofs on a throwaway copy of a pull request's head. */
export interface ProofRunner {
  run(input: {
    readonly floor: { readonly id: string; readonly repository: string };
    readonly pullRequest: {
      readonly number: number;
      /** Its head branch. */
      readonly branch: string;
      /** Its head commit, which the copy is made at. */
      readonly headSha: string;
    };
    readonly proof: RunnableProof;
    /** How long it may run: at most 5 minutes, less near the round's end. */
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
  }): Promise<ProofRun>;
}

/** A Proof's output as it is kept and shown: masked, then cut to 4,000. */
export function proofOutput(
  text: string,
  redactor: Redactor = createRedactor(),
): string {
  const masked = redactor.redactText(text.replaceAll("\r\n", "\n"));
  return masked.length <= maxProofOutput
    ? masked
    : `${masked.slice(0, maxProofOutput - 1)}…`;
}

/** Whether output says its command was not found, as shells say it. */
const notFound = /(?:command not found|: not found$|No such file or directory$)/im;

/**
 * What a Command or Test Proof's run showed (FR-155): it held when its
 * output contains the expected text, whatever the exit code; it did not
 * hold when it ran and does not; it couldn't run on a timeout, a command
 * not found (exit code 127, or the shell saying so) or no copy made.
 */
export function proofOutcomeOf(
  run: ProofRun,
  expected: string,
): { readonly outcome: ProofOutcome; readonly reason?: CouldNotRunReason } {
  if (run.status === "could_not_run") {
    return { outcome: "could_not_run", reason: run.reason };
  }
  const wanted = expected.trim();
  if (wanted !== "" && run.output.includes(wanted)) {
    return { outcome: "held" };
  }
  if (run.exitCode === 127 || (run.exitCode !== 0 && notFound.test(run.output))) {
    return { outcome: "could_not_run", reason: "command_not_found" };
  }
  return { outcome: "did_not_hold" };
}

/** Text as compared for a quote: its words, whatever their case. */
const words = (text: string): string =>
  text.replaceAll(/[\s>*_`#-]+/g, " ").trim().toLowerCase();

/**
 * Whether a Citation holds (FR-154): it names a Guideline the review was
 * given, or one of the issue's Acceptance Criteria, and that Guideline or
 * Criterion says what it quotes. One naming neither does not.
 */
export function citationHolds(
  proof: Extract<Proof, { kind: "citation" }>,
  given: {
    readonly guidelines: readonly Pick<Guideline, "name" | "content">[];
    readonly criteria: readonly string[];
  },
): { readonly held: boolean; readonly why: string } {
  const quote = words(proof.quote);
  if (proof.guideline !== undefined) {
    const name = proof.guideline.trim().replace(/\.md$/i, "").toLowerCase();
    const found = given.guidelines.find(
      (guideline) => guideline.name.toLowerCase() === name,
    );
    if (found === undefined) {
      return {
        held: false,
        why: `The review was given no Guideline called "${proof.guideline}".`,
      };
    }
    return words(found.content).includes(quote)
      ? { held: true, why: `The Guideline "${found.name}" says it.` }
      : {
          held: false,
          why: `The Guideline "${found.name}" does not say what it quotes.`,
        };
  }
  const id = (proof.criterion ?? "").trim().toUpperCase();
  const found = given.criteria.find(
    (criterion) => specCriterionId(criterion) === id,
  );
  if (found === undefined) {
    return {
      held: false,
      why: `The issue has no Acceptance Criterion ${id}.`,
    };
  }
  return words(found).includes(quote)
    ? { held: true, why: `Acceptance Criterion ${id} says it.` }
    : {
        held: false,
        why: `Acceptance Criterion ${id} does not say what it quotes.`,
      };
}

/** One blocking comment's Proof, checked. */
export interface CheckedProof {
  /** The comment's place in its verdict. */
  readonly index: number;
  readonly proof: Proof;
  readonly result: ProofResult;
  /** Why a Command or Test Proof couldn't run. */
  readonly reason?: CouldNotRunReason;
}

/**
 * The verdict as it is posted and kept (FR-156): each blocking comment
 * with its Proof's result, and those whose Proof is missing, did not hold
 * or couldn't run made Unproven nits. A reviewer left with no blocking
 * comment approves.
 */
export function provenVerdict(
  verdict: ReviewVerdict,
  checked: readonly CheckedProof[],
): ReviewVerdict {
  const comments = verdict.comments.map(
    (comment, index): VerdictComment => {
      if (comment.severity !== "blocking") {
        return comment;
      }
      const found = checked.find((check) => check.index === index);
      if (found === undefined) {
        return { ...comment, severity: "nit", unproven: "missing" };
      }
      if (found.result.outcome === "held") {
        return { ...comment, proofResult: found.result };
      }
      const unproven: UnprovenReason = found.result.outcome;
      return {
        ...comment,
        severity: "nit",
        proofResult: found.result,
        unproven,
      };
    },
  );
  const blocking = comments.some(({ severity }) => severity === "blocking");
  return {
    ...verdict,
    verdict: blocking ? "changes_requested" : "approve",
    comments,
  };
}

/** Whether a round's Command and Test Proofs all couldn't run (FR-157). */
export function proofsCouldNotRun(
  verdicts: readonly { readonly verdict: ReviewVerdict }[],
): boolean {
  const results = verdicts.flatMap(({ verdict }) =>
    verdict.comments.flatMap(({ proof, proofResult }) =>
      proof === undefined ||
      proof.kind === "citation" ||
      proofResult === undefined
        ? []
        : [proofResult.outcome],
    ),
  );
  return (
    results.length > 0 &&
    results.every((outcome) => outcome === "could_not_run")
  );
}

/** A time budget shared by a round's Proofs: 15 minutes in all. */
export interface ProofBudget {
  /** How long the next Proof may run: at most 5 minutes; 0 when spent. */
  left(): number;
}

export const proofBudget = (
  now: () => number = Date.now,
  total = roundProofsMs,
): ProofBudget => {
  const end = now() + total;
  return { left: () => Math.max(0, Math.min(proofTimeoutMs, end - now())) };
};

/**
 * Checks each blocking comment's Proof (FR-154, FR-155): Citations in
 * plain code, Command and Test Proofs with `runner`, one after another,
 * within the round's budget. Says each result to `onResult`.
 */
export async function checkProofs(input: {
  readonly verdict: ReviewVerdict;
  readonly runner: ProofRunner | undefined;
  readonly floor: { readonly id: string; readonly repository: string };
  readonly pullRequest: {
    readonly number: number;
    readonly branch: string;
    readonly headSha: string;
  };
  readonly given: {
    readonly guidelines: readonly Pick<Guideline, "name" | "content">[];
    readonly criteria: readonly string[];
  };
  readonly budget: ProofBudget;
  readonly redactor: Redactor;
  readonly signal: AbortSignal;
}): Promise<CheckedProof[]> {
  const checked: CheckedProof[] = [];
  for (const [index, comment] of input.verdict.comments.entries()) {
    const { proof } = comment;
    if (comment.severity !== "blocking" || proof === undefined) {
      continue;
    }
    if (proof.kind === "citation") {
      const { held, why } = citationHolds(proof, input.given);
      checked.push({
        index,
        proof,
        result: { outcome: held ? "held" : "did_not_hold", output: why },
      });
      continue;
    }
    const timeoutMs = input.budget.left();
    let run: ProofRun;
    if (input.runner === undefined) {
      run = {
        status: "could_not_run",
        reason: "no_copy",
        output: "No sandbox runner is set up to run Proofs.",
      };
    } else if (timeoutMs <= 0) {
      run = {
        status: "could_not_run",
        reason: "timed_out",
        output: "The round's 15 minutes for Proofs were spent.",
      };
    } else {
      run = await input.runner
        .run({
          floor: input.floor,
          pullRequest: input.pullRequest,
          proof,
          timeoutMs,
          signal: input.signal,
        })
        .catch(
          (error: unknown): ProofRun => ({
            status: "could_not_run",
            reason: "no_copy",
            output: `No copy could be made: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
    }
    const { outcome, reason } = proofOutcomeOf(run, proof.expected);
    checked.push({
      index,
      proof,
      result: { outcome, output: proofOutput(run.output, input.redactor) },
      ...(reason === undefined ? {} : { reason }),
    });
  }
  return checked;
}

export interface SandboxProofRunnerOptions {
  readonly github: GitHubApp;
  /** The Sandcastle provider: Docker, with the coder's image, in production. */
  readonly sandbox: (environment: SandboxEnvironment) => SandboxProvider;
  /** Where the throwaway copies are made, one directory per Proof. */
  readonly workDir: string;
  /** Where to clone a repository from; its GitHub page plus `.git`. */
  readonly cloneUrl?: (repository: Repository) => string;
  /** Sandcastle's `createSandbox`, or a test's. */
  readonly createSandbox?: typeof sandcastleCreateSandbox;
}

/** Whether `path` stays inside `root`. */
const inside = (root: string, path: string): boolean =>
  resolve(root, path).startsWith(`${resolve(root)}${sep}`);

/**
 * Runs Proofs in Sandcastle sandboxes (FR-155): each on a throwaway clone
 * of the pull request's head, made with a read-only token that is revoked
 * after, on a branch of its own; the clone is deleted afterwards, and
 * nothing is ever pushed. The sandbox has no GitHub token.
 */
export function createSandboxProofRunner(
  options: SandboxProofRunnerOptions,
): ProofRunner {
  const create = options.createSandbox ?? sandcastleCreateSandbox;
  return {
    async run({ floor, pullRequest, proof, timeoutMs, signal }) {
      const id = `proof-${randomUUID()}`;
      const copy = join(options.workDir, id);
      const client = options.github.repository(floor.repository);
      let token: InstallationToken | undefined;
      try {
        try {
          const [repository, minted] = await Promise.all([
            client.get(),
            client.readOnlyToken(),
          ]);
          token = minted;
          await mkdir(options.workDir, { recursive: true });
          await cloneRepository({
            url: options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
            token: minted.token,
            branch: pullRequest.branch,
            into: copy,
            signal,
          });
          await runGit(
            "check out the pull request's head",
            ["checkout", "--quiet", "--detach", pullRequest.headSha],
            { cwd: copy, signal },
          );
          // The copy has no way back to GitHub: nothing can be pushed.
          await runGit("forget the remote", ["remote", "remove", "origin"], {
            cwd: copy,
            signal,
          });
          await rm(join(copy, ".sandcastle", ".env"), { force: true });
        } catch (error) {
          return {
            status: "could_not_run",
            reason: "no_copy",
            output: `No copy could be made: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        const sandbox = await create({
          branch: `ai-office/${id}`,
          baseBranch: pullRequest.headSha,
          sandbox: allowListed(
            options.sandbox(sandboxEnvironment({ githubToken: "", model: {} })),
          ),
          cwd: copy,
        });
        try {
          if (proof.kind === "test") {
            if (!inside(sandbox.worktreePath, proof.path)) {
              return {
                status: "could_not_run",
                reason: "no_copy",
                output: `The test's path, ${proof.path}, is outside the repository.`,
              };
            }
            const file = join(sandbox.worktreePath, proof.path);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, proof.content);
          }
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = new Promise<ProofRun>((done) => {
            timer = setTimeout(() => {
              done({
                status: "could_not_run",
                reason: "timed_out",
                output: `It ran for longer than ${String(Math.round(timeoutMs / 1000))} seconds.`,
              });
            }, timeoutMs);
          });
          try {
            return await Promise.race([
              sandbox
                .exec(`${proof.command} 2>&1`)
                .then(
                  ({ stdout, stderr, exitCode }): ProofRun => ({
                    status: "ran",
                    exitCode,
                    output: `${stdout}${stderr}`,
                  }),
                ),
              timedOut,
            ]);
          } finally {
            clearTimeout(timer);
          }
        } finally {
          await sandbox.close().catch(() => undefined);
        }
      } finally {
        await rm(copy, { recursive: true, force: true }).catch(() => undefined);
        if (token !== undefined) {
          await client.revokeToken(token.token).catch(() => undefined);
        }
      }
    },
  };
}
