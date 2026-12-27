import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  isGitHubError,
  type GitHubApp,
  type Issue,
  type PullRequest,
  type RepositoryClient,
} from "@ai-office/github";
import {
  campaignErrorCodes,
  campaignFailuresToStop,
  campaignLabel,
  campaignProposalSchema,
  createRedactor,
  floorErrorCodes,
  intakeLabel,
  maxCampaignPlaces,
  maxSampleFiles,
  type Campaign,
  type CampaignErrorCode,
  type CampaignInput,
  type CampaignProposal,
  type CampaignSummary,
  type CampaignUpdate,
  type Redactor,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { pickUpIssue, type IntakeQueue } from "../intake/intake.ts";
import { ciOf, latestRuns } from "../merge/gate.ts";
import type { OwnerOnlyRule } from "../merge/merge.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import { positionOf, type Pipeline } from "../pipeline/pipeline.ts";
import { parseAnswer } from "../review/verdict.ts";
import { createRounds } from "../rounds.ts";
import { issueBranch } from "../sandbox/branch.ts";
import { PlaceSearchError, type PlaceSearch } from "./search.ts";
import {
  underWay,
  type CampaignGroupRecord,
  type CampaignPlaceRecord,
  type CampaignRecord,
  type CampaignStore,
} from "./store.ts";
import {
  campaignMarker,
  diffText,
  groupBody,
  groupTitle,
  proposalPrompt,
} from "./words.ts";

// Migration Campaigns (its PRD, FR-661 to FR-673): one large change, made
// as many small pull requests, one after another. The Owner confirms the
// files, then merges a sample; every other group follows it through the
// pipeline as an ordinary issue, and the next begins once the last has
// merged and the default branch works.
//
// - **The sample is the Owner's.** The Merge Policy asks `ownerOnly`, which
//   knows a sample by the Campaign's own record of its issue and pull
//   request, never by a label.
// - **One step at a time, each kept.** A Campaign is moved on a step from
//   what the database and GitHub say, on every look and as a pull request
//   merges. A group is kept before its issue is filed, and the issue's
//   text carries the group's id, so a restart finds it.
// - **Pausing, stopping and ending** begin no other group; the one under
//   way is still settled.

/** How often it looks at the Campaigns. */
const lookEveryMs = 60_000;
/** How long a check that usually runs may take to start after a merge. */
export const checksStartMs = 15 * 60_000;
/** The default branch's commits read for which checks run on it. */
const recentCommits = 5;
const maxReason = 300;
const maxProposalAsks = 2;

/** Why the Merge Policy sends a sample to the Owner (FR-664). */
export const sampleMergeReason =
  "it is a Campaign's sample, which only you approve";

/**
 * What the Merge Policy asks of each pull request, before any policy or
 * label: whether its issue, or it, is a Campaign's sample.
 */
export const sampleOwnerOnly =
  (store: Pick<CampaignStore, "groupsOf">): OwnerOnlyRule =>
  async (floorId, issues, pullRequest) =>
    (await store.groupsOf(floorId, { issues, pullRequest })).some(
      ({ sample }) => sample,
    )
      ? sampleMergeReason
      : undefined;

export class CampaignError extends Error {
  readonly code: CampaignErrorCode;

  constructor(code: CampaignErrorCode, message: string) {
    super(message);
    this.name = "CampaignError";
    this.code = code;
  }
}

export interface CampaignsOptions {
  readonly store: CampaignStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly github: GitHubApp;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise" | "open" | "dismiss">;
  readonly pipeline: Pipeline;
  readonly queue: IntakeQueue;
  readonly search: PlaceSearch;
  /** The Managers' Models, which propose patterns; none without it. */
  readonly models?: ModelClient;
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface Campaigns {
  list(floorId: string): Promise<CampaignSummary[]>;
  /** Its board (FR-671). */
  get(floorId: string, id: number): Promise<Campaign>;
  /** The Manager proposes a pattern from the Owner's words (FR-663). */
  propose(floorId: string, words: string): Promise<CampaignProposal>;
  /** Finds its Places, for the Owner to confirm (FR-662). */
  create(floorId: string, input: CampaignInput): Promise<Campaign>;
  /** The Owner confirms the Places but those left out, and it begins. */
  confirm(
    floorId: string,
    id: number,
    leaveOut: readonly string[],
  ): Promise<Campaign>;
  update(
    floorId: string,
    id: number,
    changes: CampaignUpdate,
  ): Promise<Campaign>;
  pause(floorId: string, id: number): Promise<Campaign>;
  resume(floorId: string, id: number): Promise<Campaign>;
  end(floorId: string, id: number): Promise<Campaign>;
  /** Why only the Owner merges this; undefined when it is no sample. */
  readonly ownerOnly: OwnerOnlyRule;
  /** Moves every Campaign on as far as it goes. */
  look(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

const cut = (text: string, limit = maxReason): string => {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
};
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The Places once the pattern has been searched for again (FR-670). */
export function countAgain(
  places: readonly CampaignPlaceRecord[],
  matching: readonly string[],
  /** The group that has just merged. */
  merged: number,
): CampaignPlaceRecord[] {
  const matches = new Set(matching);
  const known = new Set(places.map(({ path }) => path));
  let last = Math.max(-1, ...places.map(({ position }) => position));
  const changed = places.flatMap((place): CampaignPlaceRecord[] => {
    const still = matches.has(place.path);
    // The Owner left it out; or it is in a group not merged yet.
    if (
      place.state === "left_out" ||
      (place.state === "under_way" && place.groupNumber !== merged)
    ) {
      return [];
    }
    const state = !still
      ? "done"
      : // Its group merged, now or before: never tried again by itself.
        place.state === "under_way" ||
          place.state === "still_matches" ||
          (place.state === "done" && place.groupNumber !== null)
        ? "still_matches"
        : "left";
    return state === place.state ? [] : [{ ...place, state }];
  });
  const found = matching
    .filter((path) => !known.has(path))
    .slice(0, Math.max(0, maxCampaignPlaces - places.length))
    .map((path): CampaignPlaceRecord => {
      last += 1;
      return { path, state: "left", groupNumber: null, position: last };
    });
  return [...changed, ...found];
}

export function createCampaigns(options: CampaignsOptions): Campaigns {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const stopping = new AbortController();

  const floorOf = async (
    floorId: string,
    changing = false,
  ): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (changing && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };
  const campaignOf = async (
    floorId: string,
    id: number,
  ): Promise<CampaignRecord> => {
    const campaign = await store.get(floorId, id);
    if (campaign === undefined) {
      throw new CampaignError(
        campaignErrorCodes.notFound,
        "There is no such Campaign on this Floor.",
      );
    }
    return campaign;
  };
  const about = ({
    id,
    floorId,
    name,
  }: Pick<CampaignRecord, "id" | "floorId" | "name">) => ({
    version: 1 as const,
    floorId,
    campaignId: id,
    name,
  });
  const stoppedTitle = ({ name }: Pick<CampaignRecord, "name">): string =>
    cut(
      `The Campaign "${name}" stopped: two of its groups failed in a row.`,
      200,
    );

  const summaryOf = async (
    campaign: CampaignRecord,
  ): Promise<CampaignSummary> => ({
    id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    waiting: campaign.waiting,
    counts: await store.counts(campaign.id),
    createdAt: campaign.createdAt.toISOString(),
  });
  const boardOf = async (floorId: string, id: number): Promise<Campaign> => {
    const campaign = await campaignOf(floorId, id);
    const [summary, places, groups] = await Promise.all([
      summaryOf(campaign),
      store.places(id),
      store.groups(id),
    ]);
    return {
      ...summary,
      instructions: campaign.instructions,
      pattern: campaign.pattern,
      globs: [...campaign.globs],
      groupSize: campaign.groupSize,
      sampleApproved: campaign.samplePullRequest !== null,
      places: places.map(({ path, state, groupNumber }) => ({
        path,
        state,
        group: groupNumber,
      })),
      groups: groups.map((group) => ({
        number: group.number,
        sample: group.sample,
        status: group.status,
        files: [...group.files],
        issue: group.issue,
        url: group.url,
        pullRequest:
          group.pullRequest === null || group.pullRequestUrl === null
            ? null
            : { number: group.pullRequest, url: group.pullRequestUrl },
        reason: group.reason,
      })),
    };
  };

  const findPlaces = async (
    floor: FloorRecord,
    { pattern, globs }: Pick<CampaignInput, "pattern" | "globs">,
  ): Promise<readonly string[]> =>
    options.search.find({
      repository: floor.repository,
      branch: floor.defaultBranch,
      pattern,
      globs,
      signal: stopping.signal,
    });

  /** Says what it waits for on its board, when that has changed. */
  const wait = async (
    campaign: CampaignRecord,
    waiting: string,
  ): Promise<void> => {
    if (campaign.waiting !== waiting && campaign.status === "running") {
      await store.save(campaign.id, { campaign: { waiting } });
    }
  };

  /** Files a group's issue, or finds it filed before a restart (FR-669). */
  const file = async (
    floor: FloorRecord,
    client: RepositoryClient,
    campaign: CampaignRecord,
    group: CampaignGroupRecord,
  ): Promise<void> => {
    let issue: Issue | undefined;
    if (group.issue === null) {
      const marker = campaignMarker(group.marker);
      issue = (
        await client.listIssues({ labels: [campaignLabel.name], state: "all" })
      ).find(({ byApp, body }) => byApp === true && body.includes(marker));
      if (issue === undefined && campaign.status === "ended") {
        await fail(campaign, group, "The Campaign was ended.");
        return;
      }
      if (issue === undefined) {
        const diff =
          campaign.samplePullRequest === null
            ? undefined
            : diffText(
                await client.listPullRequestFiles(campaign.samplePullRequest),
              );
        await client.ensureLabel(campaignLabel);
        issue = await client.createIssue({
          title: groupTitle(campaign, group),
          body: groupBody(campaign, group, diff, redactor),
          labels: [campaignLabel.name, intakeLabel],
        });
      }
      // Kept before its work is queued: a sample's merge is held by it.
      await store.save(campaign.id, {
        group: {
          number: group.number,
          issue: issue.number,
          url: issue.htmlUrl,
        },
      });
    } else {
      issue = await client.getIssue(group.issue);
    }
    if (
      issue.state === "open" &&
      positionOf(issue.number, issue.labels).stage === null
    ) {
      await pickUpIssue(
        { pipeline: options.pipeline, queue: options.queue, events },
        floor,
        issue,
      );
    }
    await store.save(campaign.id, {
      group: { number: group.number, status: "working" },
    });
    await events.publish({
      type: "campaign.group_started",
      ...about(campaign),
      issue: issue.number,
      url: issue.htmlUrl,
      group: group.number,
      sample: group.sample,
      files: group.files.length,
    });
  };

  /** A group failed: its files go to the back of what is left (FR-667). */
  const fail = async (
    campaign: CampaignRecord,
    group: CampaignGroupRecord,
    reason: string,
  ): Promise<void> => {
    const places = await store.places(campaign.id);
    let last = Math.max(-1, ...places.map(({ position }) => position));
    const failures = campaign.failures + 1;
    const stops =
      failures >= campaignFailuresToStop &&
      (campaign.status === "running" || campaign.status === "paused");
    const why = cut(redactor.redactText(reason));
    await store.save(campaign.id, {
      campaign: {
        failures,
        ...(stops
          ? {
              status: "stopped",
              waiting: `Two groups failed in a row. The last: ${why}`,
            }
          : {}),
      },
      group: { number: group.number, status: "failed", reason: why },
      places: places
        .filter(
          ({ state, groupNumber }) =>
            state === "under_way" && groupNumber === group.number,
        )
        .map((place) => {
          last += 1;
          return { ...place, state: "left", position: last };
        }),
    });
    if (group.issue !== null) {
      await events.publish({
        type: "campaign.group_ended",
        ...about(campaign),
        issue: group.issue,
        group: group.number,
        outcome: "failed",
        reason: why,
      });
    }
    if (stops) {
      await events.publish({
        type: "campaign.stopped",
        ...about(campaign),
        reason: why,
      });
      await options.notices.raise({
        kind: "action",
        title: stoppedTitle(campaign),
        floorId: campaign.floorId,
        ...(group.issue === null || group.url === null
          ? {}
          : { issue: { number: group.issue, url: group.url } }),
        details: `${why}\n\nChange its instructions if they need it, then resume it on its board.`,
      });
    }
  };

  /** Whether a group's work has merged, or failed; changes nothing if not. */
  const settle = async (
    client: RepositoryClient,
    campaign: CampaignRecord,
    group: CampaignGroupRecord,
  ): Promise<void> => {
    if (group.issue === null) {
      return;
    }
    const issue = await client.getIssue(group.issue).catch((error: unknown) => {
      if (isGitHubError(error, 404)) {
        return undefined;
      }
      throw error;
    });
    let pulls: PullRequest[] = [];
    if (group.pullRequest !== null) {
      pulls = [await client.getPullRequest(group.pullRequest)];
    } else if (issue !== undefined) {
      pulls = await client.listPullRequests({
        head: issueBranch(issue.number, issue.title),
        state: "all",
      });
    }
    const pull =
      pulls.find(({ merged }) => merged) ??
      pulls.find(({ state }) => state === "open") ??
      pulls.at(0);
    if (pull !== undefined && group.pullRequest === null) {
      await store.save(campaign.id, {
        group: {
          number: group.number,
          pullRequest: pull.number,
          pullRequestUrl: pull.htmlUrl,
        },
      });
    }
    if (pull?.merged === true) {
      await store.save(campaign.id, {
        campaign: {
          failures: 0,
          ...(group.sample ? { samplePullRequest: pull.number } : {}),
        },
        group: {
          number: group.number,
          status: "merged",
          mergeSha: pull.mergeSha ?? null,
          mergedAt: now(),
        },
      });
      await events.publish({
        type: "campaign.group_ended",
        ...about(campaign),
        issue: group.issue,
        group: group.number,
        outcome: "merged",
        reason: "",
      });
      if (group.sample) {
        await events.publish({
          type: "campaign.sample_approved",
          ...about(campaign),
          issue: group.issue,
          pullRequest: pull.number,
        });
      }
      return;
    }
    const reason =
      issue?.state !== "open"
        ? "Its issue was closed without being merged."
        : pull?.state === "closed"
          ? "Its pull request was closed without being merged."
          : positionOf(issue.number, issue.labels).stage === "needs-human"
            ? "It was handed to you as blocked."
            : undefined;
    if (reason === undefined) {
      return;
    }
    // Closed on GitHub first: stopped between, the next look sees it closed.
    if (issue?.state === "open") {
      await client.createComment(
        issue.number,
        `Closed by AI Office's Campaign "${campaign.name}": this group failed, so its files go back to what is left.`,
      );
    }
    if (pull?.state === "open") {
      await client.closePullRequest(pull.number);
    }
    if (issue?.state === "open") {
      await client.closeIssue(issue.number);
    }
    await fail(campaign, group, reason);
  };

  /** What the default branch's checks say after a merge (FR-666). */
  const afterMerge = async (
    floor: FloorRecord,
    client: RepositoryClient,
    group: CampaignGroupRecord,
  ): Promise<string | undefined> => {
    const commits = await client.listCommits(
      floor.defaultBranch,
      recentCommits + 1,
    );
    const head = commits.at(0)?.sha;
    if (head === undefined) {
      return "The default branch could not be read.";
    }
    const headRuns = await client.listCheckRuns(head);
    if (ciOf(headRuns, []).state === "failed") {
      const failed = ciOf(headRuns, []);
      return `The default branch's checks fail${failed.state === "failed" ? ` (${cut(failed.failed.name, 80)})` : ""}. The next group waits until they pass.`;
    }
    // The checks that ran on the commits before, or on its pull request,
    // are awaited for a while, as each may take time to start.
    const usual = new Set<string>();
    for (const { sha } of commits.filter(({ sha: each }) => each !== head)) {
      for (const { name } of latestRuns(await client.listCheckRuns(sha))) {
        usual.add(name);
      }
    }
    const pullHead =
      group.pullRequest === null
        ? undefined
        : (await client.getPullRequest(group.pullRequest)).head.sha;
    const onPull =
      pullHead !== undefined &&
      (await client.listCheckRuns(pullHead)).length > 0;
    const running = headRuns.some(({ status }) => status !== "completed");
    const missing = [...usual].some(
      (name) => !headRuns.some((run) => run.name === name),
    );
    const starting =
      (missing || (onPull && headRuns.length === 0)) &&
      now().getTime() - (group.mergedAt ?? now()).getTime() < checksStartMs;
    return running || starting
      ? "Waiting for the default branch's checks."
      : undefined;
  };

  /** Finishes a merged group once the branch works, and counts again. */
  const conclude = async (
    floor: FloorRecord,
    client: RepositoryClient,
    campaign: CampaignRecord,
    group: CampaignGroupRecord,
  ): Promise<boolean> => {
    const waiting = await afterMerge(floor, client, group);
    if (waiting !== undefined) {
      await wait(campaign, waiting);
      return false;
    }
    let matching: readonly string[];
    try {
      matching = await findPlaces(floor, campaign);
    } catch (error) {
      if (!(error instanceof PlaceSearchError)) {
        throw error;
      }
      await wait(
        campaign,
        cut(`Its files could not be counted again: ${messageOf(error)}`),
      );
      return false;
    }
    await store.save(campaign.id, {
      campaign: campaign.status === "running" ? { waiting: "" } : {},
      group: { number: group.number, status: "done" },
      places: countAgain(
        await store.places(campaign.id),
        matching,
        group.number,
      ),
    });
    return true;
  };

  /** Begins the next group, or finishes with nothing left (FR-672). */
  const next = async (
    campaign: CampaignRecord,
    groups: readonly CampaignGroupRecord[],
  ): Promise<boolean> => {
    const places = await store.places(campaign.id);
    const left = places.filter(({ state }) => state === "left");
    if (left.length === 0) {
      await store.save(campaign.id, {
        campaign: { status: "finished", waiting: "" },
      });
      const counts = await store.counts(campaign.id);
      await events.publish({
        type: "campaign.ended",
        ...about(campaign),
        outcome: "finished",
        done: counts.done,
        left: counts.still_matches,
      });
      await options.notices.raise({
        kind: "info",
        title: cut(
          `The Campaign "${campaign.name}" has finished: ${String(counts.done)} done${counts.still_matches === 0 ? "" : `, ${String(counts.still_matches)} still matching`}.`,
          200,
        ),
        floorId: campaign.floorId,
      });
      return false;
    }
    // Until a sample has merged, the next group is one (FR-664).
    const sample = campaign.samplePullRequest === null;
    const taken = left.slice(
      0,
      sample
        ? Math.min(maxSampleFiles, campaign.groupSize)
        : campaign.groupSize,
    );
    const number = (groups.at(-1)?.number ?? 0) + 1;
    await store.save(campaign.id, {
      newGroup: {
        number,
        marker: randomUUID(),
        sample,
        status: "filing",
        files: taken.map(({ path }) => path),
        issue: null,
        url: null,
        pullRequest: null,
        pullRequestUrl: null,
        mergeSha: null,
        mergedAt: null,
        reason: "",
        createdAt: now(),
      },
      places: taken.map((place) => ({
        ...place,
        state: "under_way",
        groupNumber: number,
      })),
    });
    return true;
  };

  /** Moves a Campaign on as far as it goes without waiting. */
  const advance = async (floor: FloorRecord, id: number): Promise<void> => {
    const client = options.github.repository(floor.repository);
    // Each step ends, or changes what the next sees.
    while (!stopping.signal.aborted) {
      const campaign = await store.get(floor.id, id);
      if (campaign === undefined) {
        return;
      }
      const groups = await store.groups(id);
      const current = groups.find(underWay);
      if (current === undefined) {
        if (campaign.status !== "running" || !(await next(campaign, groups))) {
          return;
        }
      } else if (current.status === "filing") {
        await file(floor, client, campaign, current);
      } else if (current.status === "working") {
        await settle(client, campaign, current);
        const after = (await store.groups(id)).find(
          ({ number }) => number === current.number,
        );
        if (after?.status === "working") {
          return;
        }
      } else if (!(await conclude(floor, client, campaign, current))) {
        return;
      }
    }
  };

  /** One thing at a time on a Floor. */
  const queues = new Map<string, Promise<unknown>>();
  const alone = <Value>(
    floorId: string,
    work: () => Promise<Value>,
  ): Promise<Value> => {
    const waiting = (queues.get(floorId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);
    queues.set(floorId, waiting);
    return waiting;
  };

  const look = async (): Promise<void> => {
    await Promise.all(
      (await store.active()).map(({ floorId, id }) =>
        alone(floorId, async () => {
          const floor = await options.floors.get(floorId);
          // An archived Floor's work stops (FR-9).
          if (floor?.archivedAt === null) {
            await advance(floor, id);
          }
        }).catch((error: unknown) => {
          if (!stopping.signal.aborted) {
            options.onError?.(error, floorId);
          }
        }),
      ),
    );
  };

  const rounds = createRounds({
    async run() {
      try {
        await look();
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(lookEveryMs),
  });
  let unsubscribe: (() => void) | undefined;

  const notNow = (message: string) =>
    new CampaignError(campaignErrorCodes.notNow, message);

  /** Takes the Notice that it stopped off the board: it was acted on. */
  const settleNotice = async (campaign: CampaignRecord): Promise<void> => {
    for (const notice of await options.notices.open({
      floorId: campaign.floorId,
    })) {
      if (notice.title === stoppedTitle(campaign)) {
        await options.notices.dismiss(notice.id);
      }
    }
  };

  /** The Owner changes a Campaign, alone on its Floor. */
  const change = async (
    floorId: string,
    id: number,
    work: (campaign: CampaignRecord) => Promise<void>,
  ): Promise<Campaign> => {
    await floorOf(floorId, true);
    await alone(floorId, async () => {
      await work(await campaignOf(floorId, id));
    });
    void rounds.trigger();
    return boardOf(floorId, id);
  };

  return {
    async list(floorId) {
      await floorOf(floorId);
      return Promise.all((await store.list(floorId)).map(summaryOf));
    },
    async get(floorId, id) {
      await floorOf(floorId);
      return boardOf(floorId, id);
    },
    async propose(floorId, words) {
      const floor = await floorOf(floorId, true);
      const none = (message: string) =>
        new CampaignError(campaignErrorCodes.proposal, message);
      const manager = (await options.agents.list(floorId)).find(
        ({ role }) => role === "manager",
      );
      const model =
        manager === undefined
          ? undefined
          : modelOf(manager, await options.defaultModels?.());
      if (
        manager === undefined ||
        model === undefined ||
        options.models === undefined
      ) {
        throw none(
          "This Floor's Manager has no Model to propose a pattern with. Write one yourself.",
        );
      }
      let messages: ModelMessage[] = [
        { role: "user", content: proposalPrompt(words, floor.repository) },
      ];
      for (let ask = 0; ask < maxProposalAsks; ask += 1) {
        let text: string;
        try {
          ({ text } = await options.models.complete(
            {
              agentId: manager.id,
              model,
              system: `You are ${manager.name}, the Manager of a Floor in AI Office. You propose how to find the files a change needs. You only propose: the Owner sees every file the pattern finds, and decides.`,
              messages,
              maxTokens: 1024,
            },
            stopping.signal,
          ));
        } catch (error) {
          throw none(
            cut(
              redactor.redactText(
                `${manager.name} could not be asked: ${messageOf(error)}`,
              ),
            ),
          );
        }
        const answer = parseAnswer(text, campaignProposalSchema);
        if (answer.ok) {
          return answer.value;
        }
        messages = [
          ...messages,
          { role: "assistant", content: text },
          {
            role: "user",
            content: `That answer cannot be used: ${answer.problem} Answer again with only the JSON object.`,
          },
        ];
      }
      throw none(
        `${manager.name} proposed no usable pattern. Try other words, or write one yourself.`,
      );
    },
    async create(floorId, input) {
      const floor = await floorOf(floorId, true);
      let paths: readonly string[];
      try {
        paths = await findPlaces(floor, input);
      } catch (error) {
        if (error instanceof PlaceSearchError) {
          throw new CampaignError(
            campaignErrorCodes.search,
            cut(redactor.redactText(error.message)),
          );
        }
        throw error;
      }
      if (paths.length === 0) {
        throw new CampaignError(
          campaignErrorCodes.search,
          "No file matches that pattern.",
        );
      }
      const { id } = await store.create(
        { ...input, floorId, createdAt: now() },
        paths,
      );
      return boardOf(floorId, id);
    },
    confirm: (floorId, id, leaveOut) =>
      change(floorId, id, async (campaign) => {
        if (campaign.status !== "confirming") {
          throw notNow("Its files are confirmed already.");
        }
        const other = (await store.list(floorId)).find(
          ({ status }) =>
            status === "running" || status === "paused" || status === "stopped",
        );
        if (other !== undefined) {
          throw notNow(
            `The Campaign "${other.name}" is under way on this Floor. One runs at a time.`,
          );
        }
        const places = await store.places(id);
        const out = new Set(leaveOut);
        const left = places.filter(({ path }) => !out.has(path));
        if (left.length === 0) {
          throw notNow("Leave at least one file in.");
        }
        await store.save(id, {
          campaign: { status: "running", waiting: "" },
          places: places
            .filter(({ path }) => out.has(path))
            .map((place) => ({ ...place, state: "left_out" })),
        });
        await events.publish({
          type: "campaign.started",
          ...about(campaign),
          places: left.length,
        });
      }),
    update: (floorId, id, changes) =>
      change(floorId, id, async ({ status }) => {
        if (
          status !== "confirming" &&
          status !== "paused" &&
          status !== "stopped"
        ) {
          throw notNow("Pause it before you change it.");
        }
        await store.save(id, {
          campaign: {
            ...(changes.instructions === undefined
              ? {}
              : { instructions: changes.instructions }),
            ...(changes.groupSize === undefined
              ? {}
              : { groupSize: changes.groupSize }),
          },
        });
      }),
    pause: (floorId, id) =>
      change(floorId, id, async (campaign) => {
        if (campaign.status !== "running") {
          throw notNow("Only a running Campaign can be paused.");
        }
        await store.save(id, { campaign: { status: "paused", waiting: "" } });
        await events.publish({ type: "campaign.paused", ...about(campaign) });
      }),
    resume: (floorId, id) =>
      change(floorId, id, async (campaign) => {
        if (campaign.status !== "paused" && campaign.status !== "stopped") {
          throw notNow("Only a paused or stopped Campaign can be resumed.");
        }
        await store.save(id, {
          campaign: {
            status: "running",
            waiting: "",
            // Two more in a row stop it again (FR-667).
            ...(campaign.status === "stopped" ? { failures: 0 } : {}),
          },
        });
        await events.publish({ type: "campaign.resumed", ...about(campaign) });
        await settleNotice(campaign);
      }),
    end: (floorId, id) =>
      change(floorId, id, async (campaign) => {
        if (campaign.status === "ended" || campaign.status === "finished") {
          throw notNow("It has ended already.");
        }
        await store.save(id, { campaign: { status: "ended", waiting: "" } });
        const counts = await store.counts(id);
        await events.publish({
          type: "campaign.ended",
          ...about(campaign),
          outcome: "ended",
          done: counts.done,
          left: counts.left + counts.under_way + counts.still_matches,
        });
        await settleNotice(campaign);
      }),
    ownerOnly: sampleOwnerOnly(store),
    look,
    start() {
      // A merge is looked at now, not at the next look.
      unsubscribe ??= events.subscribe(
        () => {
          void rounds.trigger();
        },
        { types: ["pull_request.merged"] },
      );
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      stopping.abort();
      await rounds.stop();
      await Promise.allSettled(queues.values());
    },
  };
}
