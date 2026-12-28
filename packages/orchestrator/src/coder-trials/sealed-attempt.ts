import { memoryPath, type GitIdentity, type Setup } from "@ai-office/shared";
import type { InstallationToken, Repository } from "@ai-office/github";

import { withSetup } from "../agents/any-ai-provider.ts";
import type { AgentRecord } from "../agents/store.ts";
import { coderPrompt } from "../coder/prompt.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { PromptBudget } from "../memory/budget.ts";
import type { RoleRecord } from "../roles/store.ts";
import { issueBranch } from "../sandbox/branch.ts";
import {
  createSandboxRunner,
  SandboxRunError,
  type SandboxRunnerOptions,
} from "../sandbox/runner.ts";
import type { TrialRepository } from "./repository.ts";

// One attempt of a Coder Trial (Coder Trials PRD, FR-466 to FR-468; ADR
// 0033): the ordinary sandbox and the ordinary coder's prompt, with
// everything that could show the original fix left out.
//
// - Its repository is made from the starting commit: no later history, no
//   remote.
// - It has no GitHub token and no Floor Secrets, either of which might read
//   the original.
// - Its network is a sealed one: the AI Gateway and package registries.
// - Its Gateway Key is a sealed one: no MCP Servers, web search or anything
//   else an AI Provider looks up.
// - It is given the repository's memory as that commit has it, and neither
//   the office's or Role's memory nor the Guidelines, which may have been
//   written since.
//
// Nothing here says that it is a trial, in the prompt, the environment or a
// path: an Agent that knew might look for the tests. It is one run, without
// a Fresh Start or a Review Loop, and publishes nothing.

/** The tokens and cost an attempt has used, and what may stop it. */
export interface AttemptSeal {
  refusal(): string | undefined;
  record(tokens: number, costUsd: number | null): void;
}

export interface Attempt {
  readonly floor: FloorRecord;
  /** The live Agent, before its Set-up is put in place of its own. */
  readonly agent: AgentRecord;
  readonly role: RoleRecord;
  readonly setup: Setup;
  readonly issue: {
    readonly number: number;
    readonly title: string;
    readonly body: string;
  };
  readonly start: string;
  readonly repository: TrialRepository;
  readonly seal: AttemptSeal;
  readonly signal: AbortSignal;
}

/**
 * How it ended: with a commit (the starting one, if it made none), out of
 * time, or broken, which says nothing of its Set-up.
 */
export type AttemptEnd =
  | { readonly kind: "done"; readonly commit: string }
  | { readonly kind: "out_of_time" }
  | { readonly kind: "broke"; readonly reason: string };

export type SealedAttempts = (attempt: Attempt) => Promise<AttemptEnd>;

export interface SealedAttemptsOptions extends Pick<
  SandboxRunnerOptions,
  | "isAiAccountCredential"
  | "toolCallCheck"
  | "screens"
  | "timeoutMs"
  | "idleTimeoutSeconds"
  | "runSandcastle"
> {
  /** Starts sandboxes on a sealed network. */
  readonly sandbox: SandboxRunnerOptions["sandbox"];
  /** Where every sandbox's work is, so its path says nothing. */
  readonly workDir: string;
  /** The AI Gateway's URL, as sandboxes reach it. */
  readonly gatewayUrl: string;
  /** Sealed Gateway Keys (`createSealedKeys` in the AI Gateway). */
  readonly keys: {
    issue(of: {
      readonly agentId: string;
      readonly floorId: string;
      readonly name: string;
      readonly aiProvider: string;
      readonly keyId: string;
      readonly seal: AttemptSeal;
    }): { readonly key: string; readonly close: () => void };
  };
  /** The Agent's own Gateway Key's id, which its requests are kept under. */
  readonly keyIdOf: (agentId: string) => Promise<string | undefined>;
  readonly skills?: SandboxRunnerOptions["skills"];
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  readonly promptBudget?: (
    aiProvider: string,
    model: string,
  ) => Promise<PromptBudget>;
  readonly redact: (text: string) => string;
}

/** What the runner asks of GitHub: nothing here has anything to do with it. */
const noGitHub: SandboxRunnerOptions["github"] = {
  repository: () => ({
    get: () => Promise.resolve({} as Repository),
    // Left out of the sandbox's environment, as it is empty.
    readOnlyToken: () => Promise.resolve({ token: "" } as InstallationToken),
    revokeToken: () => Promise.resolve(),
    getBranch: () => Promise.resolve(undefined),
    listPullRequests: () => Promise.resolve([]),
  }),
};

export const createSealedAttempts =
  (options: SealedAttemptsOptions): SealedAttempts =>
  async (attempt) => {
    const { floor, role, setup, issue, repository, start, signal } = attempt;
    const agent = withSetup(attempt.agent, setup);
    const keyId = await options.keyIdOf(agent.id);
    if (keyId === undefined) {
      return { kind: "broke", reason: `${agent.name} has no Gateway Key.` };
    }
    const memory = options
      .redact((await repository.file(start, memoryPath)) ?? "")
      .trim();
    const budget = await options.promptBudget?.(setup.aiProvider, setup.model);
    const branch = issueBranch(issue.number, issue.title);
    const { key, close } = options.keys.issue({
      agentId: agent.id,
      floorId: floor.id,
      name: agent.name,
      aiProvider: setup.aiProvider,
      keyId,
      seal: attempt.seal,
    });
    const { skills } = options;
    const runner = createSandboxRunner({
      github: noGitHub,
      // Nothing of a trial is on the live view or the Scorecard.
      events: { publish: () => Promise.resolve(undefined as never) },
      sandbox: options.sandbox,
      gateway: () => Promise.resolve({ url: options.gatewayUrl, key }),
      makeRepository: (_task, into, over) =>
        repository.checkOut(start, into, floor.defaultBranch, over),
      workDir: options.workDir,
      ...(skills === undefined
        ? {}
        : {
            skills: async (task, clone) =>
              (await skills(task, clone)).filter(
                ({ name }) => setup.skills?.includes(name) ?? true,
              ),
          }),
      ...(options.isAiAccountCredential === undefined
        ? {}
        : { isAiAccountCredential: options.isAiAccountCredential }),
      ...(options.toolCallCheck === undefined
        ? {}
        : { toolCallCheck: options.toolCallCheck }),
      ...(options.screens === undefined ? {} : { screens: options.screens }),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
      ...(options.idleTimeoutSeconds === undefined
        ? {}
        : { idleTimeoutSeconds: options.idleTimeoutSeconds }),
      ...(options.runSandcastle === undefined
        ? {}
        : { runSandcastle: options.runSandcastle }),
    });
    try {
      const run = await runner.run({
        floor: {
          id: floor.id,
          repository: floor.repository,
          defaultBranch: floor.defaultBranch,
          setupCommand: floor.setupCommand,
        },
        agent: {
          id: agent.id,
          role: agent.role,
          aiProvider: agent.aiProvider,
          model: setup.model,
          effort: agent.effort,
        },
        issue: { number: issue.number, title: issue.title },
        branch,
        prompt: coderPrompt({
          role,
          floor: {
            ...floor,
            briefOutput: setup.briefOutput ?? floor.briefOutput,
          },
          agent: {
            name: agent.name,
            role: agent.role,
            aiProvider: agent.aiProvider,
            model: setup.model,
            extraInstructions: agent.extraInstructions,
          },
          issue,
          branch,
          ...(memory === "" ? {} : { memory }),
          ...(budget === undefined ? {} : { budget }),
        }),
        ...(budget === undefined ? {} : { skillsBudget: budget.skills }),
        gitIdentity: await options.gitIdentity(floor.id),
        signal,
      });
      try {
        // Its commits, as live work's are: what it left uncommitted is lost.
        return {
          kind: "done",
          commit:
            run.commits.length === 0
              ? start
              : await repository.take(run.workspace, run.branch),
        };
      } finally {
        await run.discard();
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SandboxRunError && error.outcome === "timed_out") {
        return { kind: "out_of_time" };
      }
      return {
        kind: "broke",
        reason: options.redact(
          error instanceof Error ? error.message : String(error),
        ),
      };
    } finally {
      close();
    }
  };
