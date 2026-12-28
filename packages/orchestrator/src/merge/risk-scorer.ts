import type { EventBus } from "@ai-office/events";
import type {
  GitHubApp,
  PullRequest,
  PullRequestFile,
  RepositoryClient,
} from "@ai-office/github";
import type {
  IssueSize,
  RiskAssessment,
  TestStrengthRecord,
} from "@ai-office/shared";

import type { AgentStore } from "../agents/store.ts";
import { endOf, type BatchBranch } from "../batches/one-pull-request.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { QualityStore } from "../quality/store.ts";
import type { DependentCodeFinder } from "../review/dependent-code.ts";
import { countedVerdicts, ownerRounds } from "../review/owner-rounds.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import type { IssueUsageOf } from "../scorecard/recorder.ts";
import type { ScorecardEntry, ScorecardStore } from "../scorecard/store.ts";
import { changedFileKind } from "../test-strength/paths.ts";
import { maxListedFiles } from "./owner-only.ts";
import {
  changedLines,
  generatedRules,
  markedGenerated,
  matchesOwnerOnlyPath,
} from "./owner-only-paths.ts";
import {
  lowRisk,
  riskOf,
  type Measured,
  type ModelRecord,
  type RiskInputs,
} from "./risk.ts";

// Working out a pull request's Risk Score (its PRD, FR-425): what the rules
// in `risk.ts` are given, gathered from GitHub, the Review Loop's records,
// Test Strength, Dependent Code and the Scorecard. No Model is asked. What
// cannot be read is given as missing, with why, never guessed.
//
// A score is for one head commit alone. It is kept for that commit, and an
// event says it once: again only when it differs from the last.

/** A pull request to score, at the head it would merge. */
export interface ScoredWork {
  readonly floor: Pick<
    FloorRecord,
    "id" | "repository" | "sensitivePaths" | "testStrength"
  >;
  /** Every issue it closes. */
  readonly issues: readonly number[];
  readonly pullRequest: PullRequest;
  readonly batch?: BatchBranch | undefined;
}

export interface RiskScorer {
  /**
   * The Risk Score of the pull request's head. Rejects when GitHub cannot
   * be read, or when the head moved meanwhile: a score is never given for
   * a commit it was not worked out for.
   */
  score(work: ScoredWork, signal: AbortSignal): Promise<RiskAssessment>;
  /** The head a pull request was last scored for, if it was. */
  scoredHead(floorId: string, pullRequest: number): Promise<string | undefined>;
}

/** What gathers the inputs, as a score now and the look back both need. */
export interface RiskSources {
  readonly reviews: Pick<ReviewLoopStore, "verdicts" | "ownerSendBacks">;
  readonly quality: Pick<
    QualityStore,
    "testStrengths" | "riskInputs" | "recordRisk" | "risk"
  >;
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly issueSize: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
}

export interface RiskScorerOptions extends RiskSources {
  readonly github: GitHubApp;
  readonly events: Pick<EventBus, "history" | "publish">;
  readonly agents: Pick<AgentStore, "list">;
  /** Who the Gateway served on an issue, and with which Models. */
  readonly usage: IssueUsageOf;
  readonly dependentCode: DependentCodeFinder;
  readonly now?: () => Date;
}

const dayMs = 24 * 60 * 60 * 1000;

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 200)
    .replace(/\.$/, "");

/** What the files a pull request changes say of it. */
export async function fileInputs(
  client: Pick<RepositoryClient, "getFileContent">,
  pullRequest: Pick<PullRequest, "base">,
  files: readonly PullRequestFile[],
  sensitivePaths: readonly string[],
): Promise<Pick<RiskInputs, "sensitive" | "lines" | "everyFile">> {
  // As the changed-lines limit counts them (FR-123): from the base branch,
  // so a pull request cannot mark its own files generated.
  const rules = generatedRules(
    (await client
      .getFileContent(".gitattributes", pullRequest.base)
      .catch(() => undefined)) ?? "",
  );
  return {
    sensitive: files
      .flatMap(({ path, previousPath }) =>
        previousPath === undefined ? [path] : [path, previousPath],
      )
      .flatMap((path) => {
        const pattern = sensitivePaths.find((glob) =>
          matchesOwnerOnlyPath(glob, path),
        );
        return pattern === undefined ? [] : [{ path, pattern }];
      }),
    lines: changedLines(files, (path) => markedGenerated(rules, path)),
    everyFile: files.length < maxListedFiles,
  };
}

/** The Review Loop's rounds, the most any one issue took. */
export async function roundsInput(
  reviews: RiskSources["reviews"],
  floorId: string,
  issues: readonly number[],
): Promise<RiskInputs["rounds"]> {
  let most = 0;
  for (const issue of issues) {
    const counted = countedVerdicts(
      await reviews.verdicts(floorId, issue),
      await ownerRounds(reviews, floorId, issue),
    );
    const rounds = new Set(counted.map(({ round }) => round)).size;
    if (rounds === 0) {
      return { missing: `No review of #${String(issue)} was recorded.` };
    }
    most = Math.max(most, rounds);
  }
  return most === 0
    ? { missing: "No review of it was recorded." }
    : { value: most };
}

/**
 * Its Test Strength at `head`, all its issues' together: what its tests
 * notice with those QA added (FR-422). A break QA excused is not noticed.
 * One measured before other code changed says nothing of this head.
 */
export async function testStrengthInput(
  client: Pick<RepositoryClient, "compareCommits">,
  quality: Pick<QualityStore, "testStrengths">,
  floorId: string,
  issues: readonly number[],
  head: (issue: number) => string,
): Promise<RiskInputs["testStrength"]> {
  let noticed = 0;
  let tried = 0;
  const languages = new Set<string>();
  for (const issue of issues) {
    const latest: TestStrengthRecord | undefined = (
      await quality.testStrengths(floorId, issue)
    ).at(-1);
    if (latest === undefined) {
      return { missing: "Its Test Strength was not measured." };
    }
    const { result, checkedSha } = latest;
    if (result.outcome === "not_measured") {
      return {
        missing: `Its Test Strength was not measured: ${result.reason.replace(/\.$/, "")}.`,
      };
    }
    const at = head(issue);
    if (checkedSha !== at) {
      let changed: boolean;
      try {
        changed = (await client.compareCommits(checkedSha, at)).some(
          ({ path }) => changedFileKind(path).kind !== "left_out",
        );
      } catch (error) {
        return {
          missing: `Its Test Strength could not be checked against this commit: ${reasonOf(error)}.`,
        };
      }
      if (changed) {
        return {
          missing: "Its code changed after its Test Strength was measured.",
        };
      }
    }
    noticed +=
      result.noticed +
      result.gaps.filter(({ state }) => state === "filled").length;
    tried += result.tried;
    for (const language of result.languages) {
      languages.add(language);
    }
  }
  return tried === 0
    ? languages.size === 0
      ? { value: null }
      : {
          missing: `Test Strength cannot measure its ${new Intl.ListFormat("en-GB").format(languages)}.`,
        }
    : { value: { noticed, tried, languages: [...languages] } };
}

/** What a Model's merged issues of one Size came to, up to `at` (FR-427). */
export function modelRecord(
  entries: readonly ScorecardEntry[],
  model: string,
  size: IssueSize,
  at: Date,
): ModelRecord {
  const from = at.getTime() - lowRisk.days * dayMs;
  const issues = new Map<string, boolean>();
  for (const entry of entries) {
    if (
      entry.stage === "work" &&
      entry.outcome === "merged" &&
      entry.model === model &&
      entry.size === size &&
      entry.endedAt.getTime() >= from &&
      entry.endedAt.getTime() < at.getTime()
    ) {
      issues.set(
        `${entry.floorId}#${String(entry.issue)}`,
        (entry.defaultBranchBreaks ?? 0) > 0,
      );
    }
  }
  return {
    model,
    size,
    merged: issues.size,
    broke: [...issues.values()].filter(Boolean).length,
  };
}

/** What Dependent Code came to for this very head, if it was kept. */
export function recordedDependentFiles(
  inputs: unknown,
): RiskInputs["dependentFiles"] | undefined {
  const kept = (inputs as { dependentFiles?: { value?: unknown } } | null)
    ?.dependentFiles?.value;
  return typeof kept === "number" ? { value: kept } : undefined;
}

export function createRiskScorer(options: RiskScorerOptions): RiskScorer {
  const { github, events, quality } = options;
  const now = options.now ?? (() => new Date());

  /** The Model that served most of an issue's coder's requests. */
  const coderModel = async (
    floorId: string,
    issue: number,
  ): Promise<string | undefined> => {
    // A Contractor may have left since: who pushed the work is kept.
    const pushed = await events.history({
      filter: { floorId, issue, types: ["pull_request.opened"] },
      limit: 20,
    });
    const coders = new Set([
      ...(await options.agents.list(floorId))
        .filter(({ stage }) => stage === "work")
        .map(({ id }) => id),
      ...pushed.flatMap(({ event }) =>
        event.type === "pull_request.opened" ? [event.agentId] : [],
      ),
    ]);
    const tokens = new Map<string, number>();
    for (const row of await options.usage(floorId, issue)) {
      if (coders.has(row.agentId) && row.model !== null && row.model !== "") {
        tokens.set(
          row.model,
          (tokens.get(row.model) ?? 0) + row.inputTokens + row.outputTokens,
        );
      }
    }
    return [...tokens].sort(([, a], [, b]) => b - a)[0]?.[0];
  };

  const recordOf = async (
    floorId: string,
    issue: number,
    entries: readonly ScorecardEntry[],
    at: Date,
  ): Promise<Measured<ModelRecord>> => {
    const size = await options.issueSize(floorId, issue);
    if (size === null) {
      return {
        missing: `#${String(issue)} has no Size, so its coder's Model has no record to go by.`,
      };
    }
    const model = await coderModel(floorId, issue);
    return model === undefined
      ? { missing: `No Model was recorded for #${String(issue)}'s coder.` }
      : { value: modelRecord(entries, model, size, at) };
  };

  const dependentFiles = async (
    work: ScoredWork,
    files: readonly PullRequestFile[],
    signal: AbortSignal,
  ): Promise<RiskInputs["dependentFiles"]> => {
    const headSha = work.pullRequest.head.sha;
    const kept = recordedDependentFiles(
      await quality.riskInputs(work.floor.id, work.pullRequest.number, headSha),
    );
    if (kept !== undefined) {
      return kept;
    }
    const found = await options.dependentCode.find({
      floorId: work.floor.id,
      repository: work.floor.repository,
      headSha,
      files,
      given: files.map(({ path }) => path),
      signal,
    });
    return found.status === "searched"
      ? { value: found.files ?? 0 }
      : {
          missing: `Dependent Code could not be searched for: ${reasonOf(found.reason)}.`,
        };
  };

  /** Each head being scored now: asked twice, it is worked out once. */
  const scoring = new Map<string, Promise<RiskAssessment>>();

  const workOut = async (
    work: ScoredWork,
    signal: AbortSignal,
  ): Promise<RiskAssessment> => {
    const { floor, issues, pullRequest, batch } = work;
    const headSha = pullRequest.head.sha;
    const client = github.repository(floor.repository);
    const files = await client.listPullRequestFiles(pullRequest.number);
    // GitHub lists the files of whatever the head is by then.
    const { head } = await client.getPullRequest(pullRequest.number);
    if (head.sha !== headSha) {
      throw new Error("Its head commit changed as it was being scored");
    }
    const at = now();
    const entries = await options.scorecards.list(
      new Date(at.getTime() - lowRisk.days * dayMs),
      at,
    );
    const records: Measured<ModelRecord>[] = [];
    for (const issue of issues) {
      records.push(await recordOf(floor.id, issue, entries, at));
    }
    const inputs: RiskInputs = {
      headSha,
      ...(await fileInputs(client, pullRequest, files, floor.sensitivePaths)),
      dependentFiles: await dependentFiles(work, files, signal),
      testStrength:
        floor.testStrength === "off"
          ? { missing: "Test Strength is off on this Floor." }
          : await testStrengthInput(
              client,
              quality,
              floor.id,
              issues,
              (issue) =>
                (batch === undefined ? undefined : endOf(batch, issue)) ??
                headSha,
            ),
      rounds: await roundsInput(options.reviews, floor.id, issues),
      records,
    };
    const assessment = riskOf(inputs);
    const before = await quality.risk(floor.id, pullRequest.number, headSha);
    await quality.recordRisk({
      floorId: floor.id,
      pullRequest: pullRequest.number,
      assessment,
      inputs,
      createdAt: at,
    });
    if (JSON.stringify(before) !== JSON.stringify(assessment)) {
      for (const issue of issues) {
        await events.publish({
          type: "pull_request.risk_scored",
          version: 1,
          floorId: floor.id,
          issue,
          pullRequest: pullRequest.number,
          headSha,
          score: assessment.score,
          reasons: assessment.reasons.map(({ text }) => text),
        });
      }
    }
    return assessment;
  };

  return {
    score(work, signal) {
      const key = JSON.stringify([
        work.floor.id,
        work.pullRequest.number,
        work.pullRequest.head.sha,
      ]);
      const running =
        scoring.get(key) ??
        workOut(work, signal).finally(() => {
          scoring.delete(key);
        });
      scoring.set(key, running);
      return running;
    },
    scoredHead: async (floorId, pullRequest) =>
      (await quality.risk(floorId, pullRequest))?.headSha,
  };
}
