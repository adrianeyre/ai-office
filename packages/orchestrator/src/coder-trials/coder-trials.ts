import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { EventBus } from "@ai-office/events";
import type { Repository } from "@ai-office/github";
import {
  anyAiProvider,
  coderTrialErrorCodes,
  createRedactor,
  floorErrorCodes,
  minTrialIssues,
  type AgentPart,
  type AgentSetups,
  type CoderTrial,
  type CoderTrialErrorCode,
  type CoderTrials,
  type IssueSize,
  type MarkUnfair,
  type Redactor,
  type Setup,
  type StartCoderTrial,
  type TrialAttempt,
  type TrialAttemptDetail,
  type UseSetup,
} from "@ai-office/shared";

import { modelOf, type Agents } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { roleOfAgent } from "../roles/roles.ts";
import type { RoleRecord, RoleStore } from "../roles/store.ts";
import { makeWorkDir } from "../sandbox/work-dir.ts";
import {
  issueAsItWas,
  lookForIssues,
  suggestIssues,
  type TrialGitHub,
} from "./qualify.ts";
import { openTrialRepository, type TrialRepository } from "./repository.ts";
import type { TestRunner } from "./run-tests.ts";
import { compareSetups, createScorer, type Scorer } from "./score.ts";
import type { AttemptEnd, SealedAttempts } from "./sealed-attempt.ts";
import type {
  AttemptRecord,
  CheckRecord,
  CoderTrialEnd,
  CoderTrialRecord,
  CoderTrialStore,
  UseRecord,
} from "./store.ts";

// Coder Trials (Coder Trials PRD, FR-463 to FR-476; ADR 0033): two or three
// Set-ups of a coder work the same finished issues from where each began,
// and the merged pull requests' own tests say which attempts passed.
//
// It is given no pipeline, work queue, memory or Notices, and reads GitHub
// alone, so a trial moves no issue, posts nothing and has no part in the
// Scorecard. Its attempts' calls are the Agent's own, under the same Token
// Caps and Spend Caps, so its tokens count in Analytics. Only the Owner's
// "Use this Set-up" changes the live Agent.

const maxReason = 300;
const maxDiff = 200_000;
/** What an issue is taken to need until its Set-ups have worked some. */
const firstEstimate: Readonly<Record<IssueSize, number>> = {
  small: 60_000,
  medium: 120_000,
  large: 240_000,
};

/** Why a trial was refused. */
export class CoderTrialError extends Error {
  readonly code: CoderTrialErrorCode;

  constructor(code: CoderTrialErrorCode, message: string) {
    super(message);
    this.name = "CoderTrialError";
    this.code = code;
  }
}

export interface CoderTrialsService {
  list(floorId: string): Promise<CoderTrials>;
  /** Looks for issues that qualify, in the background (FR-464). */
  check(floorId: string): Promise<void>;
  /** Starts a trial, which runs in the background. */
  begin(floorId: string, request: StartCoderTrial): Promise<CoderTrial>;
  /** The Owner stops it: it reports the issues it finished. */
  halt(floorId: string, trialId: number): Promise<CoderTrial>;
  attempt(
    floorId: string,
    trialId: number,
    issue: number,
    setup: number,
  ): Promise<TrialAttemptDetail>;
  markUnfair(
    floorId: string,
    trialId: number,
    mark: MarkUnfair,
  ): Promise<CoderTrial>;
  /** Gives the live Agent a Set-up, which the Owner confirmed (FR-474). */
  use(floorId: string, trialId: number, use: UseSetup): Promise<CoderTrial>;
  putBack(floorId: string, trialId: number): Promise<CoderTrial>;
  delete(floorId: string, trialId: number): Promise<void>;
  /** Ends any trial a restart cut short, keeping what it finished. */
  recover(): Promise<void>;
  /** AI Office is stopping: ends the running trials and checks. */
  stop(): Promise<void>;
  /** Resolves once nothing runs: for tests. */
  settled(): Promise<void>;
}

/** What needs Docker and the AI Gateway: without it, no trial can run. */
export interface CoderTrialSandboxes {
  readonly attempts: SealedAttempts;
  readonly tests: TestRunner;
  /** A directory of AI Office's own, which no sandbox is given. */
  readonly directory: string;
}

export interface CoderTrialsOptions {
  readonly store: CoderTrialStore;
  readonly floors: Pick<FloorStore, "get">;
  /** The Agents as they are stored. */
  readonly agents: Pick<AgentStore, "list">;
  /** Changes the live Agent, as Agent Settings does. */
  readonly update: Agents["update"];
  /** Changes the Floor's Brief Output, as Floor Settings does (FR-787). */
  readonly updateFloor: (
    floorId: string,
    update: { readonly briefOutput: boolean },
  ) => Promise<unknown>;
  /** What an Agent on any AI Provider would be given now. */
  readonly working?: Pick<AgentStore, "list">;
  readonly roles: Pick<RoleStore, "get">;
  readonly github: { repository(fullName: string): TrialGitHub };
  readonly cloneUrl?: (repository: Repository) => string;
  readonly sandboxes?: CoderTrialSandboxes;
  readonly events: Pick<EventBus, "publish">;
  readonly choices: () => Promise<
    readonly { readonly aiProvider: string; readonly model: string }[]
  >;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** The Skills a Role's Agents may be given on a Floor, by name. */
  readonly skills?: (floorId: string, role: string) => Promise<string[]>;
  readonly sizeOf: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /** Whether live work waits for a sandbox, which goes first (FR-469). */
  readonly liveWaiting?: (floorId: string) => Promise<boolean>;
  /** Whether a Token Cap or a Spend Cap has paused an Agent. */
  readonly capPaused?: (agentId: string) => boolean;
  readonly ownerLogin: () => Promise<string>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** How often live work is looked for again. */
  readonly waitMs?: number;
  readonly onError?: (error: unknown) => void;
}

/** Ends a trial early, with what it has. */
class Ended extends Error {
  readonly status: CoderTrialEnd["status"];
  constructor(status: CoderTrialEnd["status"], reason = "") {
    super(reason);
    this.status = status;
  }
}

/** One issue says nothing of any Set-up: it is left out for them all. */
class Broken extends Error {}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const over = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", over);
      resolve();
    }, ms);
    signal.addEventListener("abort", over, { once: true });
  });

const sameValue = (a: unknown, b: unknown): boolean => {
  const ordered = (_: string, value: unknown): unknown =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([one], [other]) =>
            one < other ? -1 : 1,
          ),
        )
      : value;
  return JSON.stringify(a, ordered) === JSON.stringify(b, ordered);
};

const attemptOf = (attempt: AttemptRecord): TrialAttempt => ({
  issue: attempt.issue,
  title: attempt.title,
  size: attempt.size,
  setup: attempt.setup,
  passed: attempt.passed,
  unfair: attempt.unfair,
  tokens: attempt.tokens,
  cost: attempt.cost,
  milliseconds: attempt.milliseconds,
});

/** What a trial has to see it through, read before it starts. */
interface Prepared {
  readonly floor: FloorRecord;
  readonly agent: AgentRecord;
  readonly role: RoleRecord;
  readonly checks: readonly CheckRecord[];
  readonly sandboxes: CoderTrialSandboxes;
}

export function createCoderTrials(
  options: CoderTrialsOptions,
): CoderTrialsService {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  // Postgres keeps no NUL.
  const redact = (text: string) =>
    redactor.redactText(text).replaceAll("\0", "");
  const running = new Map<
    number,
    {
      readonly controller: AbortController;
      done: Promise<void>;
      asked: "stopped" | "interrupted";
    }
  >();
  /** Each Floor's look for issues, running or as it last ended. */
  const looks = new Map<
    string,
    {
      running: boolean;
      checked: number;
      total: number;
      problem: string;
      readonly controller: AbortController;
      done: Promise<void>;
    }
  >();

  const messageOf = (error: unknown): string =>
    redact(error instanceof Error ? error.message : String(error))
      .replaceAll(/\s+/g, " ")
      .trim()
      .slice(0, maxReason);

  const floorOf = async (
    floorId: string,
    inUse = false,
  ): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (inUse && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };

  const cannotStart = (message: string) =>
    new CoderTrialError(coderTrialErrorCodes.cannotStart, message);
  const cannotUse = (message: string) =>
    new CoderTrialError(coderTrialErrorCodes.cannotUse, message);
  const trialOf = async (
    floorId: string,
    trialId: number,
  ): Promise<CoderTrialRecord> => {
    const trial = await store.get(floorId, trialId);
    if (trial === undefined) {
      throw new CoderTrialError(
        coderTrialErrorCodes.notFound,
        "There is no such trial.",
      );
    }
    return trial;
  };

  /** Why no trial can run on a Floor; empty when one can. */
  const unavailable = (floor: FloorRecord): string =>
    options.sandboxes === undefined
      ? "Trials need sandboxes, which this office does not have set up."
      : floor.testCommand.trim() === ""
        ? "This Floor has no test command, which a trial is scored by. Set one in its settings."
        : "";

  /** The Set-up an Agent has now, when its Model is known. */
  const liveSetup = async (
    floor: FloorRecord,
    agent: AgentRecord,
    defaults: DefaultModels | undefined,
  ): Promise<Setup | undefined> => {
    const given =
      agent.aiProvider === anyAiProvider
        ? (await options.working?.list(agent.floorId))?.find(
            ({ id }) => id === agent.id,
          )
        : agent;
    if (given === undefined || given.aiProvider === anyAiProvider) {
      return undefined;
    }
    const model = modelOf(given, defaults);
    return model === undefined
      ? undefined
      : {
          aiProvider: given.aiProvider,
          model,
          instructions: agent.extraInstructions,
          skills: agent.skills == null ? null : [...agent.skills],
          briefOutput: floor.briefOutput,
        };
  };

  const codersOf = async (floor: FloorRecord) => {
    const defaults = await options.defaultModels?.();
    const team = (await options.agents.list(floor.id)).filter(
      ({ role, leavingAt }) => role === "coder" && leavingAt === null,
    );
    return (
      await Promise.all(
        team.map(async (agent) => {
          const setup = await liveSetup(floor, agent, defaults);
          return setup === undefined ? [] : [{ agent, setup }];
        }),
      )
    ).flat();
  };

  /** A Floor's repository, for as long as `use` takes. */
  const withRepository = async <Result>(
    floor: FloorRecord,
    { directory, tests }: CoderTrialSandboxes,
    signal: AbortSignal,
    use: (repository: TrialRepository, scorer: Scorer) => Promise<Result>,
  ): Promise<Result> => {
    const github = options.github.repository(floor.repository);
    const [found, { token }] = await Promise.all([
      github.get(),
      github.readOnlyToken(),
    ]);
    await makeWorkDir(directory);
    const own = join(directory, randomUUID());
    await mkdir(own, { mode: 0o700 });
    try {
      const repository = await openTrialRepository({
        url: options.cloneUrl?.(found) ?? `${found.htmlUrl}.git`,
        token,
        directory: join(own, "repository.git"),
        signal,
      });
      return await use(
        repository,
        createScorer({ repository, tests, directory: own }),
      );
    } finally {
      await github.revokeToken(token).catch(() => undefined);
      await rm(own, { recursive: true, force: true, maxRetries: 5 });
    }
  };

  const shown = async (trial: CoderTrialRecord): Promise<CoderTrial> => {
    const attempts = await store.attempts(trial.id);
    const { compared, tooFew, results } = compareSetups(
      trial.setups.length,
      attempts,
    );
    const { use } = trial;
    return {
      id: trial.id,
      agentId: trial.agentId,
      agentName: trial.agentName,
      status: trial.status,
      reason: trial.reason,
      setups: [...trial.setups],
      tokenLimit: trial.tokenLimit,
      tokensUsed: trial.tokensUsed,
      issues: [...trial.issues],
      leftOut: [...trial.leftOut],
      compared,
      tooFew,
      results,
      attempts: attempts.map(attemptOf),
      use:
        use === null
          ? null
          : {
              setup: use.setup,
              sizes: use.sizes === null ? null : [...use.sizes],
              usedAt: use.usedAt,
              putBackAt: use.putBackAt,
            },
      startedAt: trial.startedAt.toISOString(),
      endedAt: trial.endedAt?.toISOString() ?? null,
    };
  };

  const end = async (
    trial: CoderTrialRecord,
    ended: Omit<CoderTrialEnd, "endedAt">,
  ): Promise<void> => {
    if (
      (await store.end(trial.id, { ...ended, endedAt: now() })) === undefined
    ) {
      return;
    }
    const { compared } = compareSetups(
      trial.setups.length,
      await store.attempts(trial.id),
    );
    await events.publish({
      type: "coder_trial.ended",
      version: 1,
      floorId: trial.floorId,
      trialId: trial.id,
      status: ended.status,
      compared,
      issues: trial.issues.length,
      tokens: ended.tokensUsed,
      reason: ended.reason,
    });
  };

  const run = async (
    trial: CoderTrialRecord,
    { floor, agent, role, checks, sandboxes }: Prepared,
    signal: AbortSignal,
  ): Promise<void> => {
    let used = 0;
    const outOfTokens = () => used >= trial.tokenLimit;
    /** Each Set-up's attempts so far, to say what the next should need. */
    const spent = trial.setups.map((): number[] => []);
    const needed = (size: IssueSize | null): number =>
      spent.reduce(
        (total, own) =>
          total +
          (own.length === 0
            ? firstEstimate[size ?? "medium"]
            : Math.ceil(
                own.reduce((sum, tokens) => sum + tokens, 0) / own.length,
              )),
        0,
      );
    /** Throws when the trial must not go on. */
    const mayGoOn = async () => {
      signal.throwIfAborted();
      if ((await options.floors.get(floor.id))?.archivedAt !== null) {
        throw new Ended("stopped", "The Floor was archived.");
      }
      if (options.capPaused?.(agent.id) === true) {
        throw new Ended("capped");
      }
      const live = (await options.agents.list(floor.id)).find(
        ({ id }) => id === agent.id,
      );
      if (live?.enabled !== true) {
        throw new Ended("failed", `${agent.name} is no longer at work.`);
      }
    };
    const commands = {
      setupCommand: floor.setupCommand,
      testCommand: floor.testCommand,
    };

    /** One Set-up's attempt at one issue, scored. */
    const attempt = async (
      repository: TrialRepository,
      scorer: Scorer,
      check: CheckRecord,
      issue: { number: number; title: string; body: string },
      setup: number,
    ): Promise<AttemptRecord> => {
      let tokens = 0;
      let cost: number | null = 0;
      const chosen = trial.setups[setup];
      if (chosen === undefined) {
        throw new Error("There is no such Set-up.");
      }
      const started = performance.now();
      const ended: AttemptEnd = await sandboxes.attempts({
        floor,
        agent,
        role,
        setup: chosen,
        issue,
        start: check.startSha,
        repository,
        signal,
        seal: {
          refusal: () =>
            outOfTokens() ? "The token limit is reached." : undefined,
          record: (more, costUsd) => {
            used += more;
            tokens += more;
            cost = cost === null || costUsd === null ? null : cost + costUsd;
          },
        },
      });
      const milliseconds = Math.round(performance.now() - started);
      signal.throwIfAborted();
      // Cut off by a limit, it was not a fair attempt.
      if (outOfTokens()) {
        throw new Ended("out_of_tokens");
      }
      if (options.capPaused?.(agent.id) === true) {
        throw new Ended("capped");
      }
      if (ended.kind === "broke") {
        throw new Broken(ended.reason);
      }
      const made = {
        issue: check.issue,
        setup,
        title: check.title,
        size: check.size,
        unfair: false,
        tokens,
        cost,
        milliseconds,
      };
      if (ended.kind === "out_of_time") {
        return {
          ...made,
          passed: false,
          diff: "",
          output: "The attempt did not end in time.",
        };
      }
      const [diff, scored] = await Promise.all([
        repository.diff(check.startSha, ended.commit),
        scorer.withTests(ended.commit, check.headSha, commands, signal),
      ]);
      // A setup that fails where the work began too is the sandbox's fault.
      if (
        scored.outcome === "broke" ||
        (scored.outcome === "setup_failed" &&
          (await scorer.asItIs(check.startSha, commands, signal)).outcome !==
            "passed")
      ) {
        throw new Broken(scored.output.split("\n").at(-1) ?? "");
      }
      const safe = redact(diff);
      return {
        ...made,
        passed: scored.outcome === "passed",
        diff:
          safe.length <= maxDiff
            ? safe
            : `${safe.slice(0, maxDiff)}\n… (cut here: it is longer)`,
        output: redact(scored.output),
      };
    };

    const work = async (
      repository: TrialRepository,
      scorer: Scorer,
    ): Promise<void> => {
      // All fetched at once: the token lasts an hour, and a trial longer.
      await repository.fetch(
        checks.flatMap(({ startSha, headSha }) => [startSha, headSha]),
      );
      const github = options.github.repository(floor.repository);
      const owner = await options.ownerLogin();
      const issues = await Promise.all(
        checks.map(async (check) => {
          const began = await repository.workBegan(
            check.startSha,
            check.headSha,
          );
          const text =
            began === undefined
              ? undefined
              : await issueAsItWas(github, check.issue, began, owner);
          return { check, text };
        }),
      );
      const leaveOut = async (issue: number, reason: string) => {
        await store.leaveOut(
          trial.id,
          { issue, reason: reason.slice(0, maxReason) },
          used,
        );
      };
      let compared = 0;
      let last = "";
      for (const { check, text } of issues) {
        await mayGoOn();
        if (text === undefined) {
          last = "Its text can no longer be read.";
          await leaveOut(check.issue, last);
          continue;
        }
        if (used + needed(check.size) > trial.tokenLimit) {
          throw new Ended("out_of_tokens");
        }
        const attempts: AttemptRecord[] = [];
        try {
          for (const setup of trial.setups.keys()) {
            // Live work first, before every sandbox.
            while ((await options.liveWaiting?.(floor.id)) === true) {
              await sleep(options.waitMs ?? 15_000, signal);
              await mayGoOn();
            }
            attempts.push(
              await attempt(
                repository,
                scorer,
                check,
                { number: check.issue, ...text },
                setup,
              ),
            );
          }
        } catch (error) {
          if (!(error instanceof Broken)) {
            throw error;
          }
          last = messageOf(error) || "The sandbox broke.";
          await leaveOut(check.issue, last);
          continue;
        }
        // Every Set-up's together, so none is compared on more than another.
        await store.recordAttempts(trial.id, attempts, used);
        for (const { setup, tokens } of attempts) {
          spent[setup]?.push(tokens);
        }
        compared += 1;
      }
      if (compared === 0) {
        throw new Ended("failed", last);
      }
    };

    try {
      await withRepository(floor, sandboxes, signal, work);
      await end(trial, { status: "finished", reason: "", tokensUsed: used });
    } catch (error) {
      if (signal.aborted) {
        await end(trial, {
          status: running.get(trial.id)?.asked ?? "stopped",
          reason: "",
          tokensUsed: used,
        });
      } else if (error instanceof Ended) {
        await end(trial, {
          status: error.status,
          reason: messageOf(error),
          tokensUsed: used,
        });
      } else {
        options.onError?.(error);
        await end(trial, {
          status: "failed",
          reason: messageOf(error),
          tokensUsed: used,
        });
      }
    }
  };

  const interrupt = async (
    trialId: number,
    asked: "stopped" | "interrupted",
  ): Promise<void> => {
    const found = running.get(trialId);
    if (found !== undefined) {
      found.asked = asked;
      found.controller.abort();
      await found.done;
    }
  };

  /** Changes the live Agent, and its Floor's Brief Output if it is named. */
  const apply = async (
    floorId: string,
    agent: AgentRecord,
    changes: AgentPart,
  ): Promise<void> => {
    await options.update(floorId, agent.id, {
      ...(changes.aiProvider === undefined
        ? {}
        : { aiProvider: changes.aiProvider }),
      ...(changes.modelOverride === undefined
        ? {}
        : { modelOverride: changes.modelOverride }),
      ...(changes.effort === undefined ? {} : { effort: changes.effort }),
      ...(changes.extraInstructions === undefined
        ? {}
        : { extraInstructions: changes.extraInstructions }),
      ...(changes.skills === undefined
        ? {}
        : { skills: changes.skills === null ? null : [...changes.skills] }),
      ...(changes.setups === undefined ? {} : { setups: changes.setups }),
    });
    if (changes.briefOutput !== undefined) {
      await options.updateFloor(floorId, { briefOutput: changes.briefOutput });
    }
  };

  /** The parts of `agent` that `changes` names, as it has them now. */
  const partOf = (
    floor: FloorRecord,
    agent: AgentRecord,
    changes: AgentPart,
  ): AgentPart => ({
    ...("aiProvider" in changes ? { aiProvider: agent.aiProvider } : {}),
    ...("modelOverride" in changes
      ? { modelOverride: agent.modelOverride }
      : {}),
    ...("effort" in changes ? { effort: agent.effort } : {}),
    ...("extraInstructions" in changes
      ? { extraInstructions: agent.extraInstructions }
      : {}),
    ...("skills" in changes ? { skills: agent.skills ?? null } : {}),
    ...("setups" in changes ? { setups: agent.setups ?? {} } : {}),
    ...("briefOutput" in changes ? { briefOutput: floor.briefOutput } : {}),
  });

  const liveAgentOf = async (
    floorId: string,
    trial: CoderTrialRecord,
  ): Promise<AgentRecord> => {
    const agent = (await options.agents.list(floorId)).find(
      ({ id }) => id === trial.agentId,
    );
    if (agent === undefined) {
      throw cannotUse(`${trial.agentName} is no longer on this Floor.`);
    }
    return agent;
  };

  return {
    async list(floorId) {
      const floor = await floorOf(floorId);
      const [checks, trials, choices, coders, skills] = await Promise.all([
        store.checks(floor.id),
        store.trials(floor.id),
        options.choices(),
        codersOf(floor),
        options.skills?.(floor.id, "coder") ?? [],
      ]);
      const look = looks.get(floor.id);
      return {
        check: {
          running: look?.running ?? false,
          checked: look?.checked ?? 0,
          total: look?.total ?? 0,
          problem: look?.problem ?? "",
        },
        issues: checks.map((check) => ({
          issue: check.issue,
          title: check.title,
          url: check.url,
          size: check.size,
          pullRequest: check.pullRequest,
          mergedAt: check.mergedAt.toISOString(),
          qualifies: check.qualifies,
          reason: check.reason,
        })),
        suggested: suggestIssues(checks),
        trials: await Promise.all(trials.map(shown)),
        coders: coders.map(({ agent, setup }) => ({
          id: agent.id,
          name: agent.name,
          setup,
        })),
        models: [...choices],
        skills,
        unavailable: unavailable(floor),
      };
    },

    async check(floorId) {
      const floor = await floorOf(floorId, true);
      const problem = unavailable(floor);
      const { sandboxes } = options;
      if (problem !== "" || sandboxes === undefined) {
        throw cannotStart(problem);
      }
      if (looks.get(floor.id)?.running === true) {
        return;
      }
      const controller = new AbortController();
      const look = {
        running: true,
        checked: 0,
        total: 0,
        problem: "",
        controller,
        done: Promise.resolve(),
      };
      looks.set(floor.id, look);
      const { signal } = controller;
      look.done = withRepository(
        floor,
        sandboxes,
        signal,
        async (repository, scorer) => {
          await store.keepChecks(
            floor.id,
            await lookForIssues({
              github: options.github.repository(floor.repository),
              defaultBranch: floor.defaultBranch,
              repository,
              scorer,
              commands: {
                setupCommand: floor.setupCommand,
                testCommand: floor.testCommand,
              },
              before: await store.checks(floor.id),
              sizeOf: (issue) => options.sizeOf(floor.id, issue),
              owner: await options.ownerLogin(),
              signal,
              now,
              redact,
              onChecked: (checked, total) => {
                look.checked = checked;
                look.total = total;
              },
            }),
          );
        },
      )
        .catch((error: unknown) => {
          if (!signal.aborted) {
            look.problem = messageOf(error);
            options.onError?.(error);
          }
        })
        .finally(() => {
          look.running = false;
        });
    },

    async begin(floorId, request) {
      const floor = await floorOf(floorId, true);
      const problem = unavailable(floor);
      const { sandboxes } = options;
      if (problem !== "" || sandboxes === undefined) {
        throw cannotStart(problem);
      }
      const checks = (await store.checks(floor.id)).filter(
        ({ qualifies }) => qualifies,
      );
      if (checks.length < minTrialIssues) {
        throw cannotStart(
          `A trial needs at least ${String(minTrialIssues)} finished issues that qualify. This Floor has ${String(checks.length)}.`,
        );
      }
      const chosen = request.issues.map((issue) => {
        const check = checks.find((each) => each.issue === issue);
        if (check === undefined) {
          throw cannotStart(`Issue #${String(issue)} does not qualify.`);
        }
        return check;
      });
      const coder = (await codersOf(floor)).find(
        ({ agent }) => agent.id === request.agentId,
      );
      if (coder === undefined) {
        throw cannotStart("That coder is not on this Floor.");
      }
      if (!coder.agent.enabled) {
        throw cannotStart(`${coder.agent.name} is paused.`);
      }
      const choices = await options.choices();
      const skills = await options.skills?.(floor.id, "coder");
      for (const setup of request.setups) {
        if (
          !choices.some(
            ({ aiProvider, model }) =>
              aiProvider === setup.aiProvider && model === setup.model,
          )
        ) {
          throw cannotStart(`"${setup.model}" is not in the Model catalogue.`);
        }
        const unknown = setup.skills?.find(
          (name) => skills?.includes(name) === false,
        );
        if (unknown !== undefined) {
          throw cannotStart(`This Floor's coders have no Skill "${unknown}".`);
        }
      }
      const setups = [
        coder.setup,
        ...request.setups.map((setup) => ({
          ...setup,
          briefOutput: setup.briefOutput ?? floor.briefOutput,
        })),
      ];
      if (
        setups.some((setup, at) =>
          setups.slice(0, at).some((other) => sameValue(setup, other)),
        )
      ) {
        throw cannotStart("Two of the Set-ups are the same.");
      }
      const role = await roleOfAgent(options.roles, coder.agent);
      const trial = await store.start({
        floorId: floor.id,
        agentId: coder.agent.id,
        agentName: coder.agent.name,
        setups,
        issues: chosen.map(({ issue }) => issue),
        tokenLimit: request.tokenLimit,
        startedAt: now(),
      });
      if (trial === undefined) {
        throw cannotStart("A trial is running on this Floor already.");
      }
      await events.publish({
        type: "coder_trial.started",
        version: 1,
        floorId: floor.id,
        trialId: trial.id,
        agentId: coder.agent.id,
        models: setups.map(({ model }) => model),
        issues: chosen.length,
        tokenLimit: request.tokenLimit,
      });
      const controller = new AbortController();
      const entry = {
        controller,
        done: Promise.resolve(),
        asked: "stopped" as const,
      };
      running.set(trial.id, entry);
      entry.done = run(
        trial,
        { floor, agent: coder.agent, role, checks: chosen, sandboxes },
        controller.signal,
      )
        .catch((error: unknown) => options.onError?.(error))
        .finally(() => running.delete(trial.id));
      return shown(trial);
    },

    async halt(floorId, trialId) {
      const floor = await floorOf(floorId);
      await trialOf(floor.id, trialId);
      await interrupt(trialId, "stopped");
      return shown(await trialOf(floor.id, trialId));
    },

    async attempt(floorId, trialId, issue, setup) {
      const floor = await floorOf(floorId);
      const trial = await trialOf(floor.id, trialId);
      const found = (await store.attempts(trial.id)).find(
        (each) => each.issue === issue && each.setup === setup,
      );
      if (found === undefined) {
        throw new CoderTrialError(
          coderTrialErrorCodes.notFound,
          "There is no such attempt.",
        );
      }
      return found;
    },

    async markUnfair(floorId, trialId, { issue, setup, unfair }) {
      const floor = await floorOf(floorId);
      const trial = await trialOf(floor.id, trialId);
      if (!(await store.markUnfair(trial.id, issue, setup, unfair))) {
        throw new CoderTrialError(
          coderTrialErrorCodes.notFound,
          "There is no such failed attempt.",
        );
      }
      return shown(trial);
    },

    async use(floorId, trialId, { setup, sizes }) {
      const floor = await floorOf(floorId, true);
      const trial = await trialOf(floor.id, trialId);
      const chosen = trial.setups[setup];
      if (trial.status === "running") {
        throw cannotUse("The trial is still running.");
      }
      if (chosen === undefined || setup === 0) {
        throw cannotUse("Choose one of the Set-ups that was tried.");
      }
      if (trial.use !== null && trial.use.putBackAt === null) {
        throw cannotUse("Put back the Set-up in use from this trial first.");
      }
      const agent = await liveAgentOf(floor.id, trial);
      // The Floor's switch, for all its issues or none (FR-787).
      const { briefOutput = floor.briefOutput, ...ofAgent } = chosen;
      const switches = briefOutput !== floor.briefOutput;
      if (switches && sizes !== null) {
        throw cannotUse(
          `This Set-up has Brief Output ${briefOutput ? "on" : "off"}, which is for the whole Floor. Use it for every issue, or change Brief Output in Floor Settings first.`,
        );
      }
      const after: AgentPart =
        sizes === null
          ? {
              aiProvider: chosen.aiProvider,
              modelOverride: chosen.model,
              ...(chosen.aiProvider === agent.aiProvider
                ? {}
                : { effort: null }),
              extraInstructions: chosen.instructions,
              skills: chosen.skills,
              // For every issue: no Size keeps another.
              setups: {},
              ...(switches ? { briefOutput } : {}),
            }
          : {
              setups: {
                ...agent.setups,
                ...(Object.fromEntries(
                  sizes.map((size) => [size, ofAgent]),
                ) as AgentSetups),
              },
            };
      const use: UseRecord = {
        setup,
        sizes,
        usedAt: now().toISOString(),
        putBackAt: null,
        before: partOf(floor, agent, after),
        after,
      };
      await apply(floor.id, agent, after);
      await store.setUse(trial.id, use);
      return shown(await trialOf(floor.id, trial.id));
    },

    async putBack(floorId, trialId) {
      const floor = await floorOf(floorId, true);
      const trial = await trialOf(floor.id, trialId);
      const { use } = trial;
      if (use?.putBackAt !== null) {
        throw cannotUse("No Set-up of this trial is in use.");
      }
      const agent = await liveAgentOf(floor.id, trial);
      if (
        use.after.briefOutput !== undefined &&
        use.after.briefOutput !== floor.briefOutput
      ) {
        throw cannotUse(
          `${floor.name}'s Brief Output has been changed since. Change it in Floor Settings.`,
        );
      }
      if (!sameValue(partOf(floor, agent, use.after), use.after)) {
        throw cannotUse(
          `${agent.name} has been changed since. Change it in Agent Settings.`,
        );
      }
      await apply(floor.id, agent, use.before);
      await store.setUse(trial.id, { ...use, putBackAt: now().toISOString() });
      return shown(await trialOf(floor.id, trial.id));
    },

    async delete(floorId, trialId) {
      const floor = await floorOf(floorId);
      if (!(await store.delete(floor.id, trialId))) {
        await trialOf(floor.id, trialId);
        throw cannotStart("Stop the trial before you delete it.");
      }
    },

    async recover() {
      for (const trial of await store.running()) {
        if (!running.has(trial.id)) {
          await end(trial, {
            status: "interrupted",
            reason: "",
            tokensUsed: trial.tokensUsed,
          });
        }
      }
    },

    async stop() {
      for (const { controller } of looks.values()) {
        controller.abort();
      }
      await Promise.all([
        ...[...running.keys()].map((id) => interrupt(id, "interrupted")),
        ...[...looks.values()].map(({ done }) => done),
      ]);
    },

    async settled() {
      await Promise.all([
        ...[...running.values()].map(({ done }) => done),
        ...[...looks.values()].map(({ done }) => done),
      ]);
    },
  };
}
