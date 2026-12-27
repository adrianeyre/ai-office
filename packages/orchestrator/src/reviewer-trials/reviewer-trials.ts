import type { EventBus } from "@ai-office/events";
import {
  isGitHubError,
  type ComparedFile,
  type RepositoryClient,
} from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  maxKnownBugsOnFloor,
  minTrialKnownBugs,
  reviewerTrialErrorCodes,
  type AddKnownBug,
  type ConfirmedBreak,
  type KnownBug,
  type Redactor,
  type ReviewerTrial,
  type ReviewerTrialErrorCode,
  type ReviewerTrials,
  type StartReviewerTrial,
} from "@ai-office/shared";

import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { ContextWindowOf } from "../context/window.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { approvedVersion } from "../intake/approved.ts";
import { onlySuspect } from "../merge-watch/judge.ts";
import type { MergeWatchStore } from "../merge-watch/store.ts";
import type {
  ModelClient,
  ModelMessage,
  ModelReply,
  ModelUsage,
} from "../models/client.ts";
import {
  diffLimitOf,
  maxAnswerTokens,
  maxFileCharacters,
  notShownInFull,
  retryMessage,
  reviewerPrompt,
  type DiffLimit,
  type ReviewerPrompt,
} from "../review/prompt.ts";
import { maxContentFiles } from "../review/reviewer.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import { parseVerdict } from "../review/verdict.ts";
import { roleOfAgent } from "../roles/roles.ts";
import type { RoleRecord, RoleStore } from "../roles/store.ts";
import { compareModels, scoreVerdict } from "./score.ts";
import type {
  KnownBugRecord,
  ReviewedPullRequest,
  ReviewerTrialStore,
  TrialEnd,
  TrialRecord,
  TrialReview,
} from "./store.ts";

// Reviewer Trials (Reviewer trials PRD, FR-370 to FR-379): past pull
// requests whose bugs the Owner knows, and Models reviewing them again.
//
// Every Model of a trial is given the same prompt, a live review's, of the
// pull request as it stood when it was reviewed: the commits, and the issue
// as the Owner had approved it, kept when its first Known Bug was added.
// Nothing in it says that it is a trial or what is known to be wrong, and
// the Floor's Guidelines and memory are left out, since either may say.
//
// It only asks Models: it is given no pipeline, review record or Notices, and
// uses GitHub to read alone, so a trial posts nothing, moves no issue and
// has no part in the Scorecard. Its calls are the Floor's reviewer's, through
// the AI Gateway, for no issue.

/** The longest reason a trial that failed keeps. */
const maxReason = 300;
/** The most of a pull request's title or issue that is kept. */
const maxKeptText = 60_000;

/** Why a Known Bug or a trial was refused. */
export class ReviewerTrialError extends Error {
  readonly code: ReviewerTrialErrorCode;

  constructor(code: ReviewerTrialErrorCode, message: string) {
    super(message);
    this.name = "ReviewerTrialError";
    this.code = code;
  }
}

export interface TrialModel {
  readonly aiProvider: string;
  readonly model: string;
}

export interface ReviewerTrialsService {
  list(floorId: string): Promise<ReviewerTrials>;
  addBug(floorId: string, bug: AddKnownBug): Promise<void>;
  deleteBug(floorId: string, id: number): Promise<void>;
  /** Starts a trial, which runs in the background. */
  begin(floorId: string, request: StartReviewerTrial): Promise<ReviewerTrial>;
  /** The Owner stops it: it reports the pull requests it finished. */
  halt(floorId: string, trialId: number): Promise<ReviewerTrial>;
  delete(floorId: string, trialId: number): Promise<void>;
  /** Ends any trial a restart cut short, keeping what it finished. */
  recover(): Promise<void>;
  /** AI Office is stopping: ends the running trials. */
  stop(): Promise<void>;
  /** Resolves once no trial runs: for tests. */
  settled(): Promise<void>;
}

export interface ReviewerTrialsOptions {
  readonly store: ReviewerTrialStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly roles: Pick<RoleStore, "get">;
  /** The commit AI Office last reviewed a pull request at. */
  readonly reviews: Pick<ReviewLoopStore, "latestVerdictOn">;
  /** What broke the default branch, for Known Bugs (FR-371). */
  readonly mergeWatch: Pick<MergeWatchStore, "acceptedBreaks">;
  readonly github: {
    repository(
      fullName: string,
    ): Pick<
      RepositoryClient,
      | "getPullRequest"
      | "compareCommits"
      | "getFileContent"
      | "issueVersions"
      | "labelEvents"
    >;
  };
  readonly events: Pick<EventBus, "publish">;
  readonly models: Pick<ModelClient, "complete">;
  /** The Models the AI Gateway's catalogue lists. */
  readonly choices: () => Promise<readonly TrialModel[]>;
  readonly contextWindow?: ContextWindowOf;
  /** A Model's estimated cost, in US dollars; null when it has no price. */
  readonly estimate: (model: string, usage: ModelUsage) => number | null;
  /** The Owner's login on GitHub, read afresh. */
  readonly ownerLogin: () => Promise<string>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told of what went wrong in the background. */
  readonly onError?: (error: unknown) => void;
}

/** Counted high, so that a call never costs more than was set aside for it. */
const tokensIn = (characters: number): number => Math.ceil(characters / 3);

const charactersOf = (
  system: string,
  messages: readonly ModelMessage[],
): number =>
  messages.reduce(
    (total, { content }) => total + content.length,
    system.length,
  );

const totalOf = (usage: ModelUsage): number =>
  (usage.inputTokens ?? 0) +
  (usage.outputTokens ?? 0) +
  (usage.cacheReadInputTokens ?? 0) +
  (usage.cacheCreationInputTokens ?? 0);

/** What is left of the limit would not cover the next call. */
class OutOfTokens extends Error {}

/** The issue a pull request's description says it closes. */
const closedIssueIn = (body: string): number | undefined => {
  const found =
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,9})\b/i.exec(
      body,
    )?.[1];
  return found === undefined || Number(found) === 0 ? undefined : Number(found);
};

export function createReviewerTrials(
  options: ReviewerTrialsOptions,
): ReviewerTrialsService {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  /** The trials running here, and how each was asked to end early. */
  const running = new Map<
    number,
    {
      readonly controller: AbortController;
      done: Promise<void>;
      asked: "stopped" | "interrupted";
    }
  >();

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

  const unusable = (message: string) =>
    new ReviewerTrialError(reviewerTrialErrorCodes.unusableBug, message);
  const cannotStart = (message: string) =>
    new ReviewerTrialError(reviewerTrialErrorCodes.cannotStart, message);
  const noTrial = () =>
    new ReviewerTrialError(
      reviewerTrialErrorCodes.notFound,
      "There is no such trial.",
    );

  /**
   * The pull request as it was reviewed: at the commit of AI Office's last
   * verdict on it, or its head when it never reviewed it; and its issue as
   * the Owner had approved it by then.
   */
  const asReviewed = async (
    floor: FloorRecord,
    number: number,
  ): Promise<ReviewedPullRequest> => {
    const client = options.github.repository(floor.repository);
    const pullRequest = await client
      .getPullRequest(number)
      .catch((error: unknown) => {
        if (isGitHubError(error, 404)) {
          throw unusable(
            `There is no pull request #${String(number)} on ${floor.repository}.`,
          );
        }
        throw error;
      });
    const { baseSha } = pullRequest;
    if (baseSha === undefined) {
      throw unusable(
        `GitHub does not say what pull request #${String(number)} was compared with.`,
      );
    }
    const verdict = await options.reviews.latestVerdictOn(floor.id, number);
    const reviewedAt = verdict?.createdAt ?? null;
    const issue = verdict?.issue ?? closedIssueIn(pullRequest.body) ?? null;
    // Without its issue as the Owner approved it, the title says what the
    // pull request is for: never text somebody else may have written since.
    let text = { title: pullRequest.title, body: "" };
    if (issue !== null) {
      const by = (at: string): boolean =>
        reviewedAt === null || Date.parse(at) <= reviewedAt.getTime();
      const [versions, labels] = await Promise.all([
        client.issueVersions(issue),
        client.labelEvents(issue),
      ]).catch((error: unknown) => {
        if (isGitHubError(error, 404)) {
          return [[], []] as const;
        }
        throw error;
      });
      const approved = approvedVersion(
        versions.filter(({ at }) => by(at)),
        labels.filter(({ createdAt }) => by(createdAt)),
        await options.ownerLogin(),
      );
      if (approved !== undefined) {
        text = { title: approved.title, body: approved.body ?? "" };
      }
    }
    const kept = (words: string): string =>
      redactor.redactText(words).slice(0, maxKeptText);
    return {
      number,
      title: kept(pullRequest.title),
      branch: pullRequest.head.name,
      baseSha,
      headSha: verdict?.headSha ?? pullRequest.head.sha,
      issue: { number: issue, title: kept(text.title), body: kept(text.body) },
      reviewedAt,
    };
  };

  /**
   * The pull requests known to have broken the default branch that have no
   * Known Bug yet: as the Scorecard counts them, the one Suspect of a break
   * whose revert the Owner merged or whose fix they asked for (FR-371).
   */
  const confirmedBreaks = async (
    floorId: string,
    bugs: readonly KnownBugRecord[],
  ): Promise<ConfirmedBreak[]> => {
    const known = new Set(bugs.map(({ pullRequest }) => pullRequest.number));
    const found: ConfirmedBreak[] = [];
    for (const { checks, brokenAt } of await options.mergeWatch.acceptedBreaks(
      floorId,
    )) {
      const suspect = onlySuspect(checks);
      if (suspect === undefined || known.has(suspect.number)) {
        continue;
      }
      known.add(suspect.number);
      found.push({
        pullRequest: suspect.number,
        title: redactor.redactText(suspect.title),
        url: suspect.url,
        checks: checks.map(({ name }) => redactor.redactText(name)),
        brokenAt: brokenAt.toISOString(),
      });
    }
    return found;
  };

  const changesOf = (
    floor: FloorRecord,
    { baseSha, headSha }: ReviewedPullRequest,
  ): Promise<ComparedFile[]> =>
    options.github
      .repository(floor.repository)
      .compareCommits(baseSha, headSha);

  const shownTrial = async (trial: TrialRecord): Promise<ReviewerTrial> => {
    const compared = compareModels(trial.models, await store.reviews(trial.id));
    return {
      id: trial.id,
      status: trial.status,
      reason: trial.reason,
      models: [...trial.models],
      tokenLimit: trial.tokenLimit,
      tokensUsed: trial.tokensUsed,
      knownBugs: trial.knownBugs,
      pullRequests: trial.pullRequests,
      comparedBugs: compared.comparedBugs,
      comparedPullRequests: compared.comparedPullRequests,
      tooFew: compared.tooFew,
      results: [...compared.results],
      startedAt: trial.startedAt.toISOString(),
      endedAt: trial.endedAt?.toISOString() ?? null,
    };
  };

  const end = async (
    trial: TrialRecord,
    ended: Omit<TrialEnd, "endedAt">,
  ): Promise<void> => {
    const kept = await store.end(trial.id, { ...ended, endedAt: now() });
    if (kept === undefined) {
      return;
    }
    const { comparedPullRequests } = compareModels(
      trial.models,
      await store.reviews(trial.id),
    );
    await events.publish({
      type: "reviewer_trial.ended",
      version: 1,
      floorId: trial.floorId,
      trialId: trial.id,
      status: ended.status,
      compared: comparedPullRequests,
      pullRequests: trial.pullRequests,
      tokens: ended.tokensUsed,
      reason: ended.reason,
    });
  };

  /** The prompt every Model of the trial is given: a live review's. */
  const promptOf = async (
    floor: FloorRecord,
    agent: AgentRecord,
    role: RoleRecord,
    pullRequest: ReviewedPullRequest,
    files: readonly ComparedFile[],
    diffLimit: DiffLimit,
  ): Promise<ReviewerPrompt> => {
    const client = options.github.repository(floor.repository);
    const contents = (
      await Promise.all(
        files
          .filter(({ status, patch }) => status !== "removed" && patch !== null)
          .slice(0, maxContentFiles)
          .map(async ({ path }) => {
            const text = await client.getFileContent(path, pullRequest.headSha);
            return text === undefined || text.includes("\u0000")
              ? undefined
              : { path, text: text.slice(0, maxFileCharacters + 1) };
          }),
      )
    ).filter((content) => content !== undefined);
    return reviewerPrompt({
      floor,
      // No Model's own name is in the prompt: it is the same for all.
      agent: { ...agent, model: "" },
      role,
      issue: {
        number: pullRequest.issue.number ?? pullRequest.number,
        title: pullRequest.issue.title,
        body: pullRequest.issue.body,
      },
      pullRequest: {
        number: pullRequest.number,
        title: pullRequest.title,
        branch: pullRequest.branch,
      },
      round: { number: 1, cap: floor.roundCap },
      files: files.map(({ path, status, patch }) => ({ path, status, patch })),
      contents,
      diffLimit,
    });
  };

  interface Budget {
    readonly limit: number;
    used: number;
  }

  /** One call, if what is left of the limit covers it. */
  const ask = async (
    agent: AgentRecord,
    model: string,
    system: string,
    messages: readonly ModelMessage[],
    budget: Budget,
    signal: AbortSignal,
  ): Promise<{ readonly reply: ModelReply; readonly usage: ModelUsage }> => {
    const input = tokensIn(charactersOf(system, messages));
    if (budget.used + input + maxAnswerTokens > budget.limit) {
      throw new OutOfTokens();
    }
    const reply = await options.models.complete(
      {
        agentId: agent.id,
        model,
        system,
        messages,
        maxTokens: maxAnswerTokens,
      },
      signal,
    );
    // One that does not say what it used is counted by its length.
    const usage =
      reply.usage !== undefined && totalOf(reply.usage) > 0
        ? reply.usage
        : {
            inputTokens: input,
            outputTokens: tokensIn(reply.text.length),
            cacheReadInputTokens: null,
            cacheCreationInputTokens: null,
          };
    budget.used += totalOf(usage);
    return { reply, usage };
  };

  /** One Model's review of one pull request, asked again once if unreadable. */
  const reviewBy = async (
    agent: AgentRecord,
    model: string,
    prompt: ReviewerPrompt,
    pullRequest: number,
    bugs: readonly KnownBugRecord[],
    budget: Budget,
    signal: AbortSignal,
  ): Promise<TrialReview> => {
    const messages: ModelMessage[] = [{ role: "user", content: prompt.user }];
    const used: ModelUsage[] = [];
    const attempt = async () => {
      const { reply, usage } = await ask(
        agent,
        model,
        prompt.system,
        messages,
        budget,
        signal,
      );
      used.push(usage);
      return reply;
    };
    const first = await attempt();
    let parsed = parseVerdict(first.text);
    if (!parsed.ok) {
      messages.push(
        // A Messages request takes no empty turn.
        { role: "assistant", content: first.text.trim() || "(No answer.)" },
        { role: "user", content: retryMessage(parsed.problem) },
      );
      parsed = parseVerdict((await attempt()).text);
    }
    const scored = parsed.ok
      ? scoreVerdict(bugs, parsed.verdict)
      : { caught: 0, wrongBlocks: [] };
    const costs = used.map((usage) => options.estimate(model, usage));
    return {
      pullRequest,
      model,
      readable: parsed.ok,
      bugs: bugs.length,
      caught: scored.caught,
      wrongBlocks: scored.wrongBlocks.map((block) => ({
        ...block,
        path: redactor.redactText(block.path),
        body: redactor.redactText(block.body),
      })),
      tokens: used.reduce((total, usage) => total + totalOf(usage), 0),
      cost: costs.includes(null)
        ? null
        : costs.reduce<number>((total, cost) => total + (cost ?? 0), 0),
    };
  };

  const run = async (
    trial: TrialRecord,
    floor: FloorRecord,
    agent: AgentRecord,
    bugs: readonly KnownBugRecord[],
    chosen: readonly TrialModel[],
    signal: AbortSignal,
  ): Promise<void> => {
    const budget: Budget = { limit: trial.tokenLimit, used: 0 };
    const ended = (
      status: TrialEnd["status"],
      reason = "",
    ): Omit<TrialEnd, "endedAt"> => ({
      status,
      reason,
      tokensUsed: budget.used,
    });
    try {
      const role = await roleOfAgent(options.roles, agent);
      // As much of a diff as the smallest of their context windows holds, so
      // that every Model is shown the same.
      let limit = diffLimitOf(null);
      for (const { aiProvider, model } of chosen) {
        const own = diffLimitOf(
          (await options.contextWindow?.(aiProvider, model)) ?? null,
        );
        limit = own.characters < limit.characters ? own : limit;
      }
      const pulls = [
        ...new Map(
          bugs.map(({ pullRequest }) => [pullRequest.number, pullRequest]),
        ).values(),
      ].sort((a, b) => a.number - b.number);
      // Read before any token is used: a pull request that cannot be shown
      // in full to every Model compares nothing.
      const changes = new Map<number, ComparedFile[]>();
      for (const pull of pulls) {
        signal.throwIfAborted();
        const files = await changesOf(floor, pull);
        const unshown = notShownInFull(files, limit);
        if (unshown !== undefined) {
          await end(
            trial,
            ended(
              "failed",
              `Pull request #${String(pull.number)} cannot be shown to every Model in full: ${unshown}.`,
            ),
          );
          return;
        }
        changes.set(pull.number, files);
      }
      for (const pull of pulls) {
        signal.throwIfAborted();
        if ((await options.floors.get(floor.id))?.archivedAt !== null) {
          await end(trial, ended("stopped"));
          return;
        }
        const prompt = await promptOf(
          floor,
          agent,
          role,
          pull,
          changes.get(pull.number) ?? [],
          limit,
        );
        // Started only if what is left should cover it for every Model.
        const each =
          tokensIn(prompt.system.length + prompt.user.length) + maxAnswerTokens;
        if (budget.used + each * chosen.length > budget.limit) {
          throw new OutOfTokens();
        }
        const own = bugs.filter(
          ({ pullRequest }) => pullRequest.number === pull.number,
        );
        const reviews: TrialReview[] = [];
        for (const { model } of chosen) {
          signal.throwIfAborted();
          reviews.push(
            await reviewBy(
              agent,
              model,
              prompt,
              pull.number,
              own,
              budget,
              signal,
            ),
          );
        }
        // Every Model's together, so none is compared on more than another.
        await store.recordReviews(trial.id, reviews, budget.used);
      }
      await end(trial, ended("finished"));
    } catch (error) {
      if (signal.aborted) {
        await end(trial, ended(running.get(trial.id)?.asked ?? "stopped"));
      } else if (error instanceof OutOfTokens) {
        await end(trial, ended("out_of_tokens"));
      } else {
        const reason = redactor
          .redactText(error instanceof Error ? error.message : String(error))
          .replaceAll(/\s+/g, " ")
          .trim();
        options.onError?.(error);
        await end(trial, ended("failed", reason.slice(0, maxReason)));
      }
    }
  };

  const interrupt = async (
    trialId: number,
    asked: "stopped" | "interrupted",
  ): Promise<boolean> => {
    const found = running.get(trialId);
    if (found === undefined) {
      return false;
    }
    found.asked = asked;
    found.controller.abort();
    await found.done;
    return true;
  };

  return {
    async list(floorId) {
      const floor = await floorOf(floorId);
      const [bugs, trials, choices] = await Promise.all([
        store.bugs(floor.id),
        store.trials(floor.id),
        options.choices(),
      ]);
      return {
        knownBugs: bugs.map((bug): KnownBug => ({
          id: bug.id,
          pullRequest: bug.pullRequest.number,
          title: bug.pullRequest.title,
          url: `https://github.com/${floor.repository}/pull/${String(bug.pullRequest.number)}`,
          headSha: bug.pullRequest.headSha,
          reviewed: bug.pullRequest.reviewedAt !== null,
          path: bug.path,
          line: bug.line,
          description: bug.description,
          addedAt: bug.addedAt.toISOString(),
        })),
        breaks: await confirmedBreaks(floor.id, bugs),
        trials: await Promise.all(trials.map(shownTrial)),
        models: [...choices],
      };
    },

    async addBug(floorId, bug) {
      const floor = await floorOf(floorId, true);
      const bugs = await store.bugs(floor.id);
      if (bugs.length >= maxKnownBugsOnFloor) {
        throw unusable(
          `A Floor keeps at most ${String(maxKnownBugsOnFloor)} Known Bugs. Delete one first.`,
        );
      }
      const { pullRequest: number, path, line } = bug;
      const name = `Pull request #${String(number)}`;
      if (
        bugs.some(
          (known) =>
            known.pullRequest.number === number &&
            known.path === path &&
            known.line === line,
        )
      ) {
        throw unusable(`${name} has a Known Bug on that line already.`);
      }
      const pullRequest =
        (await store.reviewed(floor.id, number)) ??
        (await asReviewed(floor, number));
      const files = await changesOf(floor, pullRequest);
      const file = files.find((each) => each.path === path);
      const at = pullRequest.headSha.slice(0, 7);
      if (file === undefined || file.status === "removed") {
        throw unusable(`${name} did not change ${path} at ${at}.`);
      }
      const unshown = notShownInFull(files);
      if (unshown !== undefined) {
        throw unusable(`${name} is too large to review: ${unshown}.`);
      }
      const text = await options.github
        .repository(floor.repository)
        .getFileContent(path, pullRequest.headSha);
      const lines = (text ?? "").replace(/\n$/, "").split("\n").length;
      if (text === undefined || line > lines) {
        throw unusable(
          text === undefined
            ? `${path} could not be read at ${at}.`
            : `${path} has ${String(lines)} ${lines === 1 ? "line" : "lines"} at ${at}.`,
        );
      }
      await store.addBug(floor.id, pullRequest, {
        path,
        line,
        description: redactor.redactText(bug.description),
        addedAt: now(),
      });
    },

    async deleteBug(floorId, id) {
      const floor = await floorOf(floorId);
      if (!(await store.deleteBug(floor.id, id))) {
        throw new ReviewerTrialError(
          reviewerTrialErrorCodes.notFound,
          "There is no such Known Bug.",
        );
      }
    },

    async begin(floorId, { models, tokenLimit }) {
      const floor = await floorOf(floorId, true);
      const bugs = await store.bugs(floor.id);
      if (bugs.length < minTrialKnownBugs) {
        throw cannotStart(
          `A trial needs at least ${String(minTrialKnownBugs)} Known Bugs. This Floor has ${String(bugs.length)}.`,
        );
      }
      const choices = await options.choices();
      const chosen = models.map((model) => {
        const found = choices.find((choice) => choice.model === model);
        if (found === undefined) {
          throw cannotStart(`"${model}" is not in the Model catalogue.`);
        }
        return found;
      });
      const agent = (await options.agents.list(floor.id)).find(
        ({ stage, enabled }) => stage === "review" && enabled,
      );
      if (agent === undefined) {
        throw cannotStart(
          "The Floor has no reviewer at work, whose Role and instructions a trial uses.",
        );
      }
      const trial = await store.start({
        floorId: floor.id,
        models,
        tokenLimit,
        knownBugs: bugs.length,
        pullRequests: new Set(bugs.map(({ pullRequest }) => pullRequest.number))
          .size,
        startedAt: now(),
      });
      if (trial === undefined) {
        throw cannotStart("A trial is running on this Floor already.");
      }
      await events.publish({
        type: "reviewer_trial.started",
        version: 1,
        floorId: floor.id,
        trialId: trial.id,
        models: [...trial.models],
        knownBugs: trial.knownBugs,
        pullRequests: trial.pullRequests,
        tokenLimit,
      });
      const controller = new AbortController();
      const entry = {
        controller,
        done: Promise.resolve(),
        asked: "stopped" as const,
      };
      running.set(trial.id, entry);
      entry.done = run(trial, floor, agent, bugs, chosen, controller.signal)
        .catch((error: unknown) => options.onError?.(error))
        .finally(() => running.delete(trial.id));
      return shownTrial(trial);
    },

    async halt(floorId, trialId) {
      const floor = await floorOf(floorId);
      if ((await store.get(floor.id, trialId)) === undefined) {
        throw noTrial();
      }
      await interrupt(trialId, "stopped");
      const trial = await store.get(floor.id, trialId);
      if (trial === undefined) {
        throw noTrial();
      }
      return shownTrial(trial);
    },

    async delete(floorId, trialId) {
      const floor = await floorOf(floorId);
      if (!(await store.deleteTrial(floor.id, trialId))) {
        throw noTrial();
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
      await Promise.all(
        [...running.keys()].map((id) => interrupt(id, "interrupted")),
      );
    },

    async settled() {
      await Promise.all([...running.values()].map(({ done }) => done));
    },
  };
}
