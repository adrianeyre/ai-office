import type { EventBus } from "@ai-office/events";
import type { GitHubApp, PullRequest } from "@ai-office/github";
import {
  maxPastRisks,
  riskWithin,
  type MergeUpToScore,
  type PastRisk,
  type PastRisks,
  type RiskAssessment,
} from "@ai-office/shared";

import { endOf, type BatchBranches } from "../batches/one-pull-request.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { MergeWatchStore } from "../merge-watch/store.ts";
import type { MergeFlow } from "./merge.ts";
import {
  fileInputs,
  modelRecord,
  recordedDependentFiles,
  roundsInput,
  testStrengthInput,
  type RiskSources,
} from "./risk-scorer.ts";
import { lowRisk, riskOf, type Measured, type ModelRecord } from "./risk.ts";

// The look back beside the Merge Policy (Risk Score PRD, FR-434): how the
// Floor's last 30 merged pull requests would have scored by today's rules
// and sensitive paths, what each would still have been held back for, and
// how many would have merged automatically at each choice. The Owner sees
// what a choice would have done before making it.
//
// It only reads: nothing is recorded, changed or asked of a Model. What
// was never recorded then is given as not measured, never worked out now.

export interface PastRisksOptions extends RiskSources {
  readonly github: GitHubApp;
  readonly events: Pick<EventBus, "history">;
  readonly mergeWatch: Pick<MergeWatchStore, "blamedFor">;
  readonly batchBranches?: BatchBranches;
  /** What the Merge Policy would hold a pull request back for. */
  readonly holdsOf: MergeFlow["holdsOf"];
}

export interface LookBack {
  /** The Floor's last merged pull requests, as they would have scored. */
  pastRisks(floor: FloorRecord): Promise<PastRisks>;
}

const dayMs = 24 * 60 * 60 * 1000;
/** How many pull requests are read from GitHub at once. */
const atOnce = 4;
/** Merge events read: a Batch's pull request has one for each issue. */
const eventsRead = 500;

interface Merged {
  readonly pullRequest: number;
  readonly issues: number[];
  readonly at: Date;
}

export function createLookBack(options: PastRisksOptions): LookBack {
  const { github, quality } = options;

  /** The Floor's last merged pull requests, newest first. */
  const lastMerged = async (floorId: string): Promise<Merged[]> => {
    const merged = new Map<number, Merged>();
    for (const { event, occurredAt } of await options.events.history({
      filter: { floorId, types: ["pull_request.merged"] },
      limit: eventsRead,
    })) {
      if (event.type !== "pull_request.merged") {
        continue;
      }
      const known = merged.get(event.pullRequest);
      if (known === undefined) {
        merged.set(event.pullRequest, {
          pullRequest: event.pullRequest,
          issues: [event.issue],
          at: occurredAt,
        });
      } else if (!known.issues.includes(event.issue)) {
        known.issues.push(event.issue);
      }
    }
    return [...merged.values()].slice(0, maxPastRisks).map((each) => ({
      ...each,
      issues: each.issues.toSorted((a, b) => a - b),
    }));
  };

  /** The Model's record as it stood when the pull request merged. */
  const recordOf = async (
    floorId: string,
    issue: number,
    at: Date,
  ): Promise<Measured<ModelRecord>> => {
    const size = await options.issueSize(floorId, issue);
    const from = new Date(at.getTime() - lowRisk.days * dayMs);
    // Its own rows were written just after it merged.
    const entries = await options.scorecards.list(from, new Date());
    const own = entries
      .filter(
        (entry) =>
          entry.floorId === floorId &&
          entry.issue === issue &&
          entry.stage === "work" &&
          entry.model !== "",
      )
      .sort(
        (a, b) =>
          b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
      )[0];
    if (own === undefined || size === null) {
      return {
        missing: `Which Model wrote #${String(issue)}, and its Size, ${own === undefined && size === null ? "were" : "was"} not recorded.`,
      };
    }
    return { value: modelRecord(entries, own.model, size, at) };
  };

  const scoreOf = async (
    floor: FloorRecord,
    { issues, at }: Merged,
    pullRequest: PullRequest,
  ): Promise<RiskAssessment> => {
    const client = github.repository(floor.repository);
    const headSha = pullRequest.head.sha;
    const files = await client.listPullRequestFiles(pullRequest.number);
    const batch = await options.batchBranches?.ever?.(floor.id, issues[0] ?? 0);
    const records: Measured<ModelRecord>[] = [];
    for (const issue of issues) {
      records.push(await recordOf(floor.id, issue, at));
    }
    return riskOf({
      headSha,
      ...(await fileInputs(client, pullRequest, files, floor.sensitivePaths)),
      dependentFiles: recordedDependentFiles(
        await quality.riskInputs(floor.id, pullRequest.number, headSha),
      ) ?? { missing: "Its Dependent Code was not recorded." },
      testStrength: await testStrengthInput(
        client,
        quality,
        floor.id,
        issues,
        // On a Batch's branch, an issue's work ends where the next began.
        (issue) =>
          (batch === undefined ? undefined : endOf(batch, issue)) ?? headSha,
      ),
      rounds: await roundsInput(options.reviews, floor.id, issues),
      records,
    });
  };

  const pastRisk = async (
    floor: FloorRecord,
    merged: Merged,
  ): Promise<PastRisk> => {
    const client = github.repository(floor.repository);
    const pullRequest = await client.getPullRequest(merged.pullRequest);
    const [assessment, { holds, waived }, blamed] = await Promise.all([
      scoreOf(floor, merged, pullRequest),
      options.holdsOf(floor, merged.issues, pullRequest),
      Promise.all(
        merged.issues.map((issue) =>
          options.mergeWatch.blamedFor(floor.id, issue),
        ),
      ),
    ]);
    return {
      pullRequest: merged.pullRequest,
      title: pullRequest.title,
      url: pullRequest.htmlUrl,
      mergedAt: merged.at.toISOString(),
      assessment,
      holds: [...holds],
      waived,
      brokeDefaultBranch: blamed.some((breaks) => breaks > 0),
    };
  };

  return {
    async pastRisks(floor) {
      const merged = await lastMerged(floor.id);
      const found: PastRisk[] = [];
      const waiting = merged.entries();
      await Promise.all(
        Array.from({ length: atOnce }, async () => {
          for (const [index, each] of waiting) {
            found[index] = await pastRisk(floor, each);
          }
        }),
      );
      const scored = (score: RiskAssessment["score"]): number =>
        found.filter(({ assessment }) => assessment.score === score).length;
      const automatically = (upTo: MergeUpToScore): number =>
        found.filter(
          ({ assessment, holds, waived }) =>
            holds.length === 0 &&
            (waived || riskWithin(assessment.score, upTo)),
        ).length;
      return {
        pullRequests: found,
        counts: {
          low: scored("low"),
          medium: scored("medium"),
          high: scored("high"),
        },
        merged: { low: automatically("low"), medium: automatically("medium") },
      };
    },
  };
}
