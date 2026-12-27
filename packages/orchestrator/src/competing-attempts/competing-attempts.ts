import type { EventBus } from "@ai-office/events";
import type { GitHubApp, Issue } from "@ai-office/github";
import {
  attemptLetters,
  capPeriods,
  competeLabel,
  createRedactor,
  defaultCompetingAttempts,
  type AttemptLetter,
  type CompetingModel,
  type IssueSize,
  type Redactor,
  type WorkedOnceReason,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { SpendCapService } from "../caps/spend-caps.ts";
import type { TokenCapService } from "../caps/token-caps.ts";
import type { ContextWindowOf } from "../context/window.ts";
import type { FloorRecord } from "../floors/store.ts";
import { runGit } from "../git/command.ts";
import { reviewersFor } from "../manager/dispatch.ts";
import type {
  ModelClient,
  ModelMessage,
  ModelUsage,
} from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import {
  diffLimitOf,
  maxAnswerTokens,
  retryMessage,
} from "../review/prompt.ts";
import type { SandboxRun, SandboxUsage } from "../sandbox/runner.ts";
import type { ScorecardStore } from "../scorecard/store.ts";
import {
  bestFailure,
  choicePrompt,
  competes,
  leftStanding,
  parseChoice,
  smallest,
} from "./choose.ts";
import type {
  AttemptRecord,
  CompetitionEnd,
  CompetitionStore,
} from "./store.ts";
import { failingTestsIn, type AttemptTester } from "./tests.ts";
import { sumCosts } from "./views.ts";

// Competing Attempts (its PRD, FR-637 to FR-648; ADR 0038). The coder flow
// asks, before an issue's first attempt, whether it should compete. If so
// the issue's coder makes two or three attempts at it, each with another
// Model: the same prompt, in a sandbox and a clone of its own, one after
// another, so the Office never runs more sandboxes than the Owner allows
// and each of the Agent's calls is counted as usual. None is pushed. Each is
// tested in a fresh sandbox, tests rule out failures, and one reviewer of
// the Floor picks from what is left without being told who wrote what. The
// one that carries on is an ordinary sandbox run, which the coder flow
// delivers as it does any other: its pull request, then every Stage. The
// others' clones are deleted once their diffs are kept.
//
// AI Office stopping part-way throws the attempts away; the issue is still
// in the queue, and is worked again from there.

/** One attempt, as the coder flow makes it with `model`. */
export type MakeAttempt = (model: CompetingModel) => Promise<SandboxRun>;

export interface CompeteInput {
  readonly floor: FloorRecord;
  readonly agent: AgentRecord;
  readonly issue: Issue;
  readonly branch: string;
  readonly make: MakeAttempt;
  readonly signal: AbortSignal;
}

/** The attempt that carries on: the caller's to deliver, and discard. */
export interface CarriesOn {
  readonly run: SandboxRun;
  readonly model: CompetingModel;
}

export interface CompetingAttemptsService {
  /**
   * Has the issue's attempts compete, and gives the one that carries on;
   * undefined when the issue is to be worked once, as usual. Rejects as a
   * single attempt does when none made anything to carry on with.
   */
  compete(input: CompeteInput): Promise<CarriesOn | undefined>;
  /** Ends any that a restart cut short, throwing its attempts away. */
  recover(): Promise<void>;
}

export interface CompetingAttemptsOptions {
  readonly store: CompetitionStore;
  readonly agents: Pick<AgentStore, "list">;
  readonly github: GitHubApp;
  readonly events: Pick<EventBus, "publish">;
  readonly notices: Pick<Notices, "raise">;
  readonly tester: AttemptTester;
  /** The reviewer's call, through the AI Gateway as any reviewer's. */
  readonly models: Pick<ModelClient, "complete">;
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly contextWindow?: ContextWindowOf;
  readonly issueSize: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /** The Owner's login on GitHub, read afresh. */
  readonly ownerLogin: () => Promise<string>;
  readonly tokenCaps: Pick<TokenCapService, "capUse">;
  readonly spendCaps?: Pick<SpendCapService, "view">;
  /** What issues of each Size have used before, on the Scorecard. */
  readonly scorecards: Pick<ScorecardStore, "list">;
  /** A Model's estimated cost, in US dollars; null when it has no price. */
  readonly estimate: (model: string, usage: ModelUsage) => number | null;
  /** Whether an Agent is paused at a cap. */
  readonly capPaused?: (agentId: string) => boolean;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** From 0 up to 1, for the order of the letters. */
  readonly random?: () => number;
  /** Told of what went wrong without stopping the work. */
  readonly onError?: (error: unknown) => void;
}

/** What an attempt is taken to use on a Floor with nothing recorded yet. */
export const assumedAttemptTokens = 400_000;
/** How far back the Scorecard is read for what an issue uses. */
const estimateDays = 90;
/** The most of a diff, and of test output, that is kept. */
const maxKeptDiff = 200_000;
const maxKeptOutput = 50_000;
/** How often testing says that it is under way. */
const progressMs = 60_000;

const usageOf = (usage: SandboxUsage): ModelUsage => ({
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  cacheReadInputTokens: usage.cacheReadTokens,
  cacheCreationInputTokens: usage.cacheWriteTokens,
});

const totalOf = (usage: ModelUsage): number =>
  (usage.inputTokens ?? 0) +
  (usage.outputTokens ?? 0) +
  (usage.cacheReadInputTokens ?? 0) +
  (usage.cacheCreationInputTokens ?? 0);

const shuffled = <Item>(
  items: readonly Item[],
  random: () => number,
): Item[] => {
  const left = [...items];
  return items.map(
    () => left.splice(Math.floor(random() * left.length), 1)[0] as Item,
  );
};

const kept = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

/** Test output's end, where the totals are. */
const keptEnd = (text: string): string =>
  text.length <= maxKeptOutput ? text : `…${text.slice(1 - maxKeptOutput)}`;

const plainReason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replaceAll(
    /\s+/g,
    " ",
  );

export function createCompetingAttempts(
  options: CompetingAttemptsOptions,
): CompetingAttemptsService {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const random = options.random ?? Math.random;
  const report = (error: unknown) => options.onError?.(error);

  /** Whether the Owner themselves put the `compete` label on the issue. */
  const pickedByOwner = async (
    floor: FloorRecord,
    issue: Issue,
  ): Promise<boolean> => {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (!issue.labels.some((label) => same(label, competeLabel.name))) {
      return false;
    }
    const added = (
      await options.github
        .repository(floor.repository)
        .labelEvents(issue.number)
    )
      .filter(
        ({ action, label }) =>
          action === "labeled" && same(label, competeLabel.name),
      )
      .at(-1);
    return added !== undefined && same(added.actor, await options.ownerLogin());
  };

  /**
   * What one attempt is taken to use: what issues of this Size used at the
   * work Stage on this Floor, on average, their Review Loops included, so
   * it is a careful guess; or a set number with nothing recorded.
   */
  const expected = async (
    floor: FloorRecord,
    size: IssueSize | null,
    models: readonly CompetingModel[],
  ): Promise<{ readonly tokens: number; readonly costUsd: number }> => {
    const at = now();
    const worked = (
      await options.scorecards.list(
        new Date(at.getTime() - estimateDays * 24 * 60 * 60 * 1000),
        new Date(at.getTime() + 1),
      )
    ).filter(
      (entry) =>
        entry.floorId === floor.id &&
        entry.stage === "work" &&
        entry.size === size &&
        (entry.attemptsLost ?? 0) === 0 &&
        entry.inputTokens + entry.outputTokens > 0,
    );
    const issues = new Set(worked.map(({ issue }) => issue)).size;
    const tokens =
      issues === 0
        ? assumedAttemptTokens
        : Math.ceil(
            worked.reduce(
              (sum, entry) => sum + entry.inputTokens + entry.outputTokens,
              0,
            ) / issues,
          );
    const usage: ModelUsage = {
      inputTokens: Math.ceil(tokens * 0.9),
      outputTokens: Math.ceil(tokens * 0.1),
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
    };
    return {
      tokens: tokens * models.length,
      costUsd: models.reduce(
        (sum, { model }) => sum + (options.estimate(model, usage) ?? 0),
        0,
      ),
    };
  };

  /** The cap that what is left of would not cover every attempt (FR-639). */
  const shortOf = async (
    floor: FloorRecord,
    agent: AgentRecord,
    issue: number,
    size: IssueSize | null,
    models: readonly CompetingModel[],
  ): Promise<WorkedOnceReason | undefined> => {
    const need = await expected(floor, size, models);
    const use = await options.tokenCaps.capUse({
      floorId: floor.id,
      agentId: agent.id,
      issue,
    });
    if (
      capPeriods.some(
        (period) => use[period].cap - use[period].used < need.tokens,
      )
    ) {
      return "token_cap";
    }
    const { caps } = (await options.spendCaps?.view()) ?? { caps: [] };
    return caps.some(
      ({ floorId, limitUsd, spent }) =>
        (floorId === null || floorId === floor.id) &&
        (limitUsd - spent.usd <= 0 || limitUsd - spent.usd < need.costUsd),
    )
      ? "spend_cap"
      : undefined;
  };

  /** What an attempt changed, and how many lines. */
  const changeOf = async (
    run: SandboxRun,
    signal: AbortSignal,
  ): Promise<{ readonly diff: string; readonly changedLines: number }> => {
    const against = [
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      // Since it began: the default branch as it was cloned.
      `${run.upstream[0] ?? `${run.commits[0] ?? "HEAD"}~1`}...refs/heads/${run.branch}`,
      "--",
    ];
    const git = (step: string, args: readonly string[]) =>
      runGit(step, ["-c", "core.quotePath=false", "diff", ...args], {
        cwd: run.workspace,
        signal,
      });
    const lines = await git("count the attempt's lines", [
      "--numstat",
      ...against,
    ]);
    return {
      diff: await git("read the attempt's change", against),
      changedLines: lines.split("\n").reduce((sum, line) => {
        const [, added = "0", removed = "0"] =
          /^(\d+)\t(\d+)\t/.exec(line) ?? [];
        return sum + Number(added) + Number(removed);
      }, 0),
    };
  };

  /** Runs an attempt's tests, showing that the work moves meanwhile. */
  const testsOf = async (
    input: CompeteInput,
    letter: AttemptLetter,
    run: SandboxRun,
  ): Promise<Pick<AttemptRecord, "tests" | "failingTests" | "testOutput">> => {
    const { floor, agent, issue, signal } = input;
    if (floor.testCommand.trim() === "") {
      return { tests: "no_command", failingTests: null, testOutput: "" };
    }
    const say = () => {
      void Promise.resolve(
        events.publish({
          type: "sandbox.text",
          version: 1,
          floorId: floor.id,
          agentId: agent.id,
          issue: issue.number,
          sandboxId: run.sandboxId,
          text: `AI Office is running the Floor's tests on attempt ${letter}.`,
        }),
      ).catch(report);
    };
    say();
    const saying = setInterval(say, progressMs);
    try {
      const tested = await options.tester.test({
        floor,
        workspace: run.workspace,
        branch: run.branch,
        signal,
      });
      const testOutput = keptEnd(redactor.redactText(tested.output));
      return tested.status === "could_not_run"
        ? { tests: "could_not_run", failingTests: null, testOutput }
        : tested.exitCode === 0
          ? { tests: "passed", failingTests: 0, testOutput }
          : {
              tests: "failed",
              failingTests: failingTestsIn(tested.output),
              testOutput,
            };
    } finally {
      clearInterval(saying);
    }
  };

  /** The reviewer who picks: the first the issue's review would ask. */
  const reviewerFor = async (
    floor: FloorRecord,
    size: IssueSize | null,
  ): Promise<AgentRecord | undefined> => {
    const team = await options.agents.list(floor.id);
    const able = ({ id, enabled, leavingAt }: AgentRecord): boolean =>
      enabled && leavingAt === null && options.capPaused?.(id) !== true;
    return (
      reviewersFor(floor.requiredReviewerAgentIds, team, size)
        .flatMap((id) => team.filter((agent) => agent.id === id))
        .find(able) ??
      team.find((agent) => agent.stage === "review" && able(agent))
    );
  };

  interface Chosen {
    readonly letter: AttemptLetter;
    readonly reviewer: string | null;
    readonly chosenBy: CompetitionEnd["chosenBy"];
    readonly reason: string;
    readonly choosingTokens: number;
    readonly choosingCost: number | null;
  }

  /** Asks a reviewer to pick, twice at most (FR-641, FR-642). */
  const chosenFrom = async (
    { floor, issue, signal }: CompeteInput,
    size: IssueSize | null,
    left: readonly AttemptRecord[],
  ): Promise<Chosen> => {
    const letters = left.map(({ letter }) => letter);
    const used: { usage: ModelUsage; model: string }[] = [];
    const spent = () => ({
      choosingTokens: used.reduce((sum, { usage }) => sum + totalOf(usage), 0),
      choosingCost: sumCosts(
        used.map(({ model, usage }) => options.estimate(model, usage)),
      ),
    });
    const fallback = (why: string): Chosen => ({
      letter: smallest(left)?.letter ?? "A",
      reviewer: null,
      chosenBy: "smallest",
      reason: `${why}, so the smallest change was chosen.`,
      ...spent(),
    });
    const reviewer = await reviewerFor(floor, size);
    const model =
      reviewer === undefined
        ? undefined
        : modelOf(reviewer, await options.defaultModels?.());
    if (reviewer === undefined || model === undefined) {
      return fallback("No reviewer was free to choose");
    }
    const limit = diffLimitOf(
      (await options.contextWindow?.(reviewer.aiProvider, model)) ?? null,
    );
    const { system, user } = choicePrompt({
      issue: {
        title: redactor.redactText(issue.title),
        body: redactor.redactText(issue.body),
      },
      attempts: left,
      diffCharacters: Math.floor(limit.characters / left.length),
    });
    const messages: ModelMessage[] = [{ role: "user", content: user }];
    for (let asked = 0; asked < 2; asked += 1) {
      const reply = await options.models
        .complete(
          {
            agentId: reviewer.id,
            model,
            system,
            messages,
            maxTokens: maxAnswerTokens,
            issue: issue.number,
          },
          signal,
        )
        .catch((error: unknown) => {
          signal.throwIfAborted();
          report(error);
          return undefined;
        });
      if (reply === undefined) {
        return fallback("The reviewer could not be asked");
      }
      if (reply.usage !== undefined) {
        used.push({ usage: reply.usage, model });
      }
      const answer = parseChoice(reply.text, letters);
      if (answer.ok) {
        return {
          letter: answer.value.choice,
          reviewer: reviewer.name,
          chosenBy: "reviewer",
          reason: kept(redactor.redactText(answer.value.reason), 2000),
          ...spent(),
        };
      }
      messages.push(
        { role: "assistant", content: reply.text.trim() || "(No answer.)" },
        { role: "user", content: retryMessage(answer.problem) },
      );
    }
    return fallback("The reviewer's answer could not be read twice");
  };

  /** Which attempt carries on, and why (FR-640 to FR-643). */
  const decide = async (
    input: CompeteInput,
    size: IssueSize | null,
    candidates: readonly AttemptRecord[],
  ): Promise<Chosen & { readonly status: "chosen" | "all_failed" }> => {
    // By letter: the order they were made in says nothing either.
    const left = leftStanding(candidates).toSorted((a, b) =>
      a.letter.localeCompare(b.letter),
    );
    const untested =
      left.length > 0 && left.every(({ tests }) => tests !== "passed")
        ? left.some(({ tests }) => tests === "no_command")
          ? " The Floor has no test command, so tests ruled none out."
          : " Its tests could not be run."
        : "";
    const nothingAsked = { reviewer: null, choosingTokens: 0, choosingCost: 0 };
    const [only] = left;
    if (only === undefined) {
      const best = bestFailure(candidates);
      if (best === undefined) {
        throw new Error("There is no attempt to choose from.");
      }
      const failing =
        best.failingTests === null
          ? "it is the best of them"
          : `it has the fewest failing tests, ${String(best.failingTests)}`;
      return {
        ...nothingAsked,
        status: "all_failed",
        letter: best.letter,
        chosenBy: "fewest_failures",
        reason: `Every attempt failed. Attempt ${best.letter} carries on, as ${failing}.`,
      };
    }
    if (left.length === 1) {
      return {
        ...nothingAsked,
        status: "chosen",
        letter: only.letter,
        chosenBy: "tests",
        reason: `Attempt ${only.letter} was the only one left once failures were ruled out.${untested}`,
      };
    }
    const chosen = await chosenFrom(input, size, left);
    return {
      ...chosen,
      status: "chosen",
      reason: `${chosen.reason}${untested}`,
    };
  };

  const compete = async (
    input: CompeteInput,
  ): Promise<CarriesOn | undefined> => {
    const { floor, agent, issue, signal } = input;
    const settings = floor.competingAttempts ?? defaultCompetingAttempts;
    if (settings.mode === "off") {
      return undefined;
    }
    const size = await options.issueSize(floor.id, issue.number);
    if (!competes(settings.mode, size, await pickedByOwner(floor, issue))) {
      return undefined;
    }
    // Work it was pushed for before, such as when a cap paused its Agent,
    // is carried on with: only a first attempt competes.
    if (
      (await options.github
        .repository(floor.repository)
        .getBranch(input.branch)) !== undefined
    ) {
      return undefined;
    }
    const models = settings.models.slice(0, settings.attempts);
    const subject = {
      floorId: floor.id,
      agentId: agent.id,
      issue: issue.number,
    };
    const short = await shortOf(floor, agent, issue.number, size, models);
    if (short !== undefined) {
      await events.publish({
        type: "competing_attempts.worked_once",
        version: 1,
        ...subject,
        attempts: models.length,
        reason: short,
      });
      return undefined;
    }

    const id = await store.start({
      ...subject,
      issueTitle: kept(redactor.redactText(issue.title), 500),
      issueUrl: issue.htmlUrl,
      size,
      startedAt: now(),
    });
    /** Every run whose clone is still there. */
    const runs = new Map<AttemptLetter, SandboxRun>();
    const discard = async (letter: AttemptLetter): Promise<void> => {
      const run = runs.get(letter);
      runs.delete(letter);
      await run?.discard().catch(report);
    };
    try {
      await events.publish({
        type: "competing_attempts.started",
        version: 1,
        ...subject,
        models: models.map(({ model }) => model),
      });
      const letters = shuffled(attemptLetters.slice(0, models.length), random);
      const attempts: AttemptRecord[] = [];
      let lastError: unknown;
      for (const [index, chosenModel] of models.entries()) {
        const letter = letters[index] ?? "A";
        const blank: AttemptRecord = {
          letter,
          ...chosenModel,
          status: "running",
          tests: null,
          failingTests: null,
          changedLines: 0,
          tokens: 0,
          cost: 0,
          chosen: false,
          problem: "",
          diff: "",
          testOutput: "",
        };
        const save = async (attempt: AttemptRecord) => {
          await store.saveAttempt(id, attempt);
          return attempt;
        };
        signal.throwIfAborted();
        if (options.capPaused?.(agent.id) === true) {
          attempts.push(
            await save({
              ...blank,
              status: "not_run",
              problem: `${agent.name} was paused at a cap before it began.`,
            }),
          );
          continue;
        }
        await save(blank);
        let run: SandboxRun;
        try {
          run = await input.make(chosenModel);
        } catch (error) {
          signal.throwIfAborted();
          lastError = error;
          attempts.push(
            await save({
              ...blank,
              status: "failed",
              // Its sandbox is gone without saying what it used.
              cost: null,
              problem: kept(redactor.redactText(plainReason(error)), 500),
            }),
          );
          continue;
        }
        runs.set(letter, run);
        const usage = run.usage === null ? undefined : usageOf(run.usage);
        const used = {
          ...blank,
          tokens: usage === undefined ? 0 : totalOf(usage),
          cost:
            usage === undefined
              ? null
              : options.estimate(chosenModel.model, usage),
        };
        if (run.commits.length === 0) {
          attempts.push(
            await save({
              ...used,
              status: "no_change",
              problem: "It finished without committing anything.",
            }),
          );
          continue;
        }
        const change = await changeOf(run, signal);
        const made = {
          ...used,
          diff: kept(redactor.redactText(change.diff), maxKeptDiff),
          changedLines: change.changedLines,
        };
        attempts.push(
          await save(
            run.escalated
              ? {
                  ...made,
                  status: "failed",
                  problem: `It was not finished after ${String(run.freshStarts)} Fresh Starts.`,
                }
              : {
                  ...made,
                  status: "finished",
                  ...(await testsOf(input, letter, run)),
                },
          ),
        );
      }

      const candidates = attempts.filter(
        ({ letter, status }) => runs.has(letter) && status !== "no_change",
      );
      const total = (choosing: number) =>
        attempts.reduce((sum, { tokens }) => sum + tokens, choosing);
      if (candidates.length === 0) {
        await store.end(id, {
          status: "nothing",
          chosen: null,
          chosenBy: null,
          reviewer: null,
          reason: "No attempt made a commit, so there was nothing to choose.",
          choosingTokens: 0,
          choosingCost: 0,
          endedAt: now(),
        });
        // The coder is blocked as one attempt's would be (FR-643): by a run
        // without a commit, or by why the last failed.
        const [empty] = attempts.filter(({ letter }) => runs.has(letter));
        const run = empty === undefined ? undefined : runs.get(empty.letter);
        if (empty === undefined || run === undefined) {
          throw lastError instanceof Error
            ? lastError
            : new Error("No attempt could begin.");
        }
        runs.delete(empty.letter);
        return {
          run,
          model: { aiProvider: empty.aiProvider, model: empty.model },
        };
      }

      const { letter, ...decision } = await decide(input, size, candidates);
      const winner = attempts.find((attempt) => attempt.letter === letter);
      const run = runs.get(letter);
      if (winner === undefined || run === undefined) {
        throw new Error(`Attempt ${letter} is not there to carry on.`);
      }
      signal.throwIfAborted();
      await store.end(id, { ...decision, chosen: letter, endedAt: now() });
      await events.publish({
        type: "competing_attempts.chosen",
        version: 1,
        ...subject,
        letter,
        model: winner.model,
        attempts: attempts.length,
        by: decision.chosenBy ?? "tests",
        reason: kept(decision.reason, 500),
        tokens: total(decision.choosingTokens),
      });
      if (decision.status === "all_failed") {
        await options.notices
          .raise({
            kind: "info",
            title: kept(
              `Every attempt at #${String(issue.number)} failed its tests: attempt ${letter} carries on`,
              200,
            ),
            floorId: floor.id,
            agentId: agent.id,
            issue: { number: issue.number, url: issue.htmlUrl },
          })
          .catch(report);
      }
      // Now the caller's to discard, once it is pushed.
      runs.delete(letter);
      return {
        run,
        model: { aiProvider: winner.aiProvider, model: winner.model },
      };
    } catch (error) {
      if ((await store.running()).includes(id)) {
        await store.interrupt(id, now()).catch(report);
      }
      throw error;
    } finally {
      for (const letter of [...runs.keys()]) {
        await discard(letter);
      }
    }
  };

  return {
    compete,
    async recover() {
      for (const id of await store.running()) {
        await store.interrupt(id, now());
      }
    },
  };
}
