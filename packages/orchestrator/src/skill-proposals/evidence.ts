import type { EventBus } from "@ai-office/events";
import type { HistoryCommit, RepositoryClient } from "@ai-office/github";
import { skillProposalDays, type Redactor } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { MergeWatchStore } from "../merge-watch/store.ts";
import type { ReviewLoopStore } from "../review/store.ts";

// What Skill Proposals are found in (their PRD, FR-757): the Handoffs and
// the commands recorded on the Floor's issues merged in the last 90 days.
// Handoffs are kept for good. Commands, and which issues were merged, are
// Activity Feed events, kept a year by default and 30 days at least, so an
// Office that keeps less than 90 days is read as far back as it keeps.
// Everything is redacted again as it is read. An issue whose merge was
// reverted, by Merge Watch or by anyone on GitHub, is left out.

const dayMs = 24 * 60 * 60 * 1000;
/** The most merged issues one run reads: the newest. */
export const maxMergedIssues = 60;
/** The most tool calls of one issue looked through: the newest. */
const maxToolCalls = 1000;
/** The most merges looked through; an issue may be merged more than once. */
const maxMerges = 2000;
/** The most pages of the branch's commits read, looking for reverts. */
const maxCommitPages = 10;

/** What an Agent's shell is called, by each agent tool. */
const shellTool =
  /^(?:bash|shell|sh|exec_command|run_shell_command|command_execution|terminal)$/i;
/** A command that only looks at something, on its own: nobody's steps. */
const onlyLooks =
  /^(?:ls|cat|pwd|cd|head|tail|grep|rg|find|wc|which|echo|tree|sed -n|git (?:status|diff|log|show))\b[^&|;>\n]*$/;

/** A merged issue, with what its Agents did. */
export interface MergedIssue {
  readonly issue: number;
  readonly mergedAt: Date;
  /** What each Handoff says changed, what to check and the risks. */
  readonly handoffs: readonly string[];
  /** The commands its Agents ran, once each, in order. */
  readonly commands: readonly string[];
}

export interface EvidenceOptions {
  readonly events: Pick<EventBus, "history">;
  readonly reviews: Pick<ReviewLoopStore, "issueHandoffs">;
  readonly mergeWatch: Pick<MergeWatchStore, "acceptedBreaks">;
  readonly client: Pick<RepositoryClient, "listCommits">;
  readonly redactor: Redactor;
}

interface Merge {
  readonly issue: number;
  readonly pullRequest: number;
  readonly sha: string;
  readonly at: Date;
}

/** The Floor's merges of the last 90 days, newest first, an issue once. */
export async function mergesOf(
  events: Pick<EventBus, "history">,
  floorId: string,
  now: Date,
): Promise<Merge[]> {
  const merges = new Map<number, Merge>();
  for (const { event, occurredAt } of await events.history({
    filter: { floorId, types: ["pull_request.merged"] },
    from: new Date(now.getTime() - skillProposalDays * dayMs),
    limit: maxMerges,
  })) {
    if (event.type === "pull_request.merged" && !merges.has(event.issue)) {
      merges.set(event.issue, {
        issue: event.issue,
        pullRequest: event.pullRequest,
        sha: event.sha,
        at: occurredAt,
      });
    }
  }
  return [...merges.values()];
}

/** The branch's commits since `since`, as far as ten pages go. */
async function commitsSince(
  client: Pick<RepositoryClient, "listCommits">,
  branch: string,
  since: Date,
): Promise<HistoryCommit[]> {
  const found = new Map<string, HistoryCommit>();
  let from = branch;
  for (let page = 0; page < maxCommitPages; page += 1) {
    const commits = await client.listCommits(from);
    const fresh = commits.filter(({ sha }) => !found.has(sha));
    for (const commit of fresh) {
      found.set(commit.sha, commit);
    }
    const last = commits.at(-1);
    if (
      last === undefined ||
      fresh.length === 0 ||
      new Date(last.authoredAt) < since
    ) {
      break;
    }
    from = last.sha;
  }
  return [...found.values()];
}

/** The issues among `merges` that were reverted, by whoever did it. */
async function revertedOf(
  options: EvidenceOptions,
  floor: Pick<FloorRecord, "id" | "defaultBranch" | "repository">,
  merges: readonly Merge[],
): Promise<Set<number>> {
  const reverted = new Set<number>();
  const revertsPullRequest = (number: number) => {
    for (const { issue, pullRequest } of merges) {
      if (pullRequest === number) {
        reverted.add(issue);
      }
    }
  };
  for (const {
    revert,
    blamedIssues,
  } of await options.mergeWatch.acceptedBreaks(floor.id)) {
    if (revert?.status === "merged") {
      blamedIssues.forEach((issue) => reverted.add(issue));
      revertsPullRequest(revert.reverts);
    }
  }
  const oldest = merges.at(-1);
  if (oldest === undefined) {
    return reverted;
  }
  const own = floor.repository.toLowerCase();
  for (const { message } of await commitsSince(
    options.client,
    floor.defaultBranch,
    oldest.at,
  )) {
    // As `git revert` writes it, and as GitHub's Revert button does.
    for (const [, sha = ""] of message.matchAll(
      /\breverts commit ([0-9a-f]{7,64})\b/gi,
    )) {
      for (const merge of merges) {
        if (merge.sha.startsWith(sha.toLowerCase())) {
          reverted.add(merge.issue);
        }
      }
    }
    for (const [, repository = "", number = ""] of message.matchAll(
      /\breverts ([\w.-]+\/[\w.-]+)?#(\d{1,9})\b/gi,
    )) {
      if (repository === "" || repository.toLowerCase() === own) {
        revertsPullRequest(Number(number));
      }
    }
  }
  return reverted;
}

/** The merged issues to look for repeated steps in, newest first. */
export async function readEvidence(
  options: EvidenceOptions,
  floor: Pick<FloorRecord, "id" | "defaultBranch" | "repository">,
  merges: readonly Merge[],
): Promise<MergedIssue[]> {
  const { redactor } = options;
  const reverted = await revertedOf(options, floor, merges);
  const found: MergedIssue[] = [];
  for (const { issue, at } of merges
    .filter(({ issue }) => !reverted.has(issue))
    .slice(0, maxMergedIssues)) {
    const [handoffs, calls] = await Promise.all([
      options.reviews.issueHandoffs(floor.id, issue),
      options.events.history({
        filter: { floorId: floor.id, issue, types: ["sandbox.tool_call"] },
        limit: maxToolCalls,
      }),
    ]);
    const commands = calls
      .toReversed()
      .flatMap(({ event }) =>
        event.type === "sandbox.tool_call" && shellTool.test(event.name)
          ? [redactor.redactText(event.args).trim()]
          : [],
      )
      .filter((command) => command !== "" && !onlyLooks.test(command));
    const said = handoffs.map(({ stage, summary }) =>
      redactor.redactText(
        [
          `To ${stage}.`,
          `Changed: ${summary.changed}`,
          `Check: ${summary.check}`,
          `Risks: ${summary.risks}`,
        ].join("\n"),
      ),
    );
    if (said.length > 0 || commands.length > 0) {
      found.push({
        issue,
        mergedAt: at,
        handoffs: said,
        commands: [...new Set(commands)],
      });
    }
  }
  return found;
}
