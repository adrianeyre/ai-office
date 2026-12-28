import type { EventBus } from "@ai-office/events";
import {
  GitHubNotConfiguredError,
  isGitHubError,
  type GitHubApp,
  type Repository,
} from "@ai-office/github";
import {
  floorErrorCodes,
  managerRole,
  proposedSkillFolder,
  skillFileName,
  skillProposalBranch,
  type GitIdentity,
  type OpenedSkillProposal,
  type SkillProposal,
  type SkillProposalList,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { commitFiles } from "../git/commit-file.ts";
import { agentTrailer, type TrailerAgent } from "../git/identity.ts";
import type { SkillProposalRecord, SkillProposalStore } from "./store.ts";

// What the Owner decides of a Skill Proposal (their PRD, FR-762, FR-763; ADR
// 0014). Each waits in the Floor's Skills card with the merged issues it
// came from. The Owner opens it as a pull request, which the GitHub App
// makes with that one `SKILL.md` on a branch of its own, or rejects it. The
// pull request is no issue's work, so nothing in AI Office merges it. Merged,
// by whomever, it is a repository Skill like any other: no Agent gets it
// until the Owner has read and reviewed exactly those files.

/** Why the Owner cannot open or reject a proposal. */
export class SkillProposalError extends Error {
  readonly code: "not_found" | "settled" | "unchanged";

  constructor(code: "not_found" | "settled" | "unchanged", message: string) {
    super(message);
    this.name = "SkillProposalError";
    this.code = code;
  }
}

export interface SkillProposals {
  /** The Floor's proposals waiting for the Owner, oldest first. */
  list(floorId: string): Promise<SkillProposalList>;
  /** The Owner opens one as a pull request; then those still waiting. */
  open(floorId: string, id: number): Promise<OpenedSkillProposal>;
  /** The Owner rejects one; then those still waiting. */
  reject(floorId: string, id: number): Promise<SkillProposalList>;
}

export interface SkillProposalsOptions {
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly store: SkillProposalStore;
  readonly events: Pick<EventBus, "publish">;
  /** The GitHub App: it pushes the branch and opens the pull request. */
  readonly github: GitHubApp;
  /** Who a Floor's commits are by (FR-68). */
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** Where the commit is made, in a directory of its own. */
  readonly scratchDir: string;
  /** Where to push a repository; its GitHub page plus `.git` by default. */
  readonly pushUrl?: (repository: Repository) => string;
  readonly now?: () => Date;
}

/** Its file from the top of the repository. */
const pathOf = (name: string): string =>
  `${proposedSkillFolder}/${name}/${skillFileName}`;

const shown = (
  record: SkillProposalRecord,
  floor: Pick<FloorRecord, "repository">,
): SkillProposal => ({
  id: record.id,
  name: record.name,
  description: record.description,
  path: pathOf(record.name),
  content: record.content,
  before: record.before,
  proposedAt: record.createdAt.toISOString(),
  issues: record.issues.map((number) => ({
    number,
    url: `https://github.com/${floor.repository}/issues/${String(number)}`,
  })),
});

export function createSkillProposals(
  options: SkillProposalsOptions,
): SkillProposals {
  const { store, github, events } = options;
  const now = options.now ?? (() => new Date());
  // One Owner's action at a time, so two clicks open one pull request.
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <Result>(run: () => Promise<Result>): Promise<Result> => {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };

  const list = async (floorId: string): Promise<SkillProposalList> => {
    const floor = await floorOf(floorId);
    return {
      proposals: (await store.list(floor.id))
        .filter(({ status }) => status === "proposed")
        .map((record) => shown(record, floor)),
    };
  };

  /** The Floor's proposal the Owner acts on, while it still waits. */
  const waitingOne = async (
    floor: FloorRecord,
    id: number,
  ): Promise<SkillProposalRecord> => {
    if (floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    const proposal = await store.get(floor.id, id);
    if (proposal === undefined) {
      throw new SkillProposalError(
        "not_found",
        `The Floor "${floor.name}" has no proposed Skill ${String(id)}.`,
      );
    }
    if (proposal.status !== "proposed") {
      throw new SkillProposalError(
        "settled",
        proposal.status === "opened"
          ? `The proposed Skill ${proposal.name} was opened as PR #${String(proposal.pullRequest?.number ?? 0)} already.`
          : `The proposed Skill ${proposal.name} was rejected already.`,
      );
    }
    return proposal;
  };

  /** Runs a call to GitHub, turning its failure into a `FloorError`. */
  const onGitHub = async <Result>(
    call: () => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof GitHubNotConfiguredError) {
        throw new FloorError(
          floorErrorCodes.githubNotConfigured,
          error.message,
        );
      }
      if (isGitHubError(error)) {
        throw new FloorError(
          floorErrorCodes.githubUnavailable,
          `GitHub could not be asked: ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
  };

  /** The commit's trailer: the Manager, who proposed it. */
  const trailerFor = async (floor: FloorRecord): Promise<TrailerAgent> => {
    const manager = (await options.agents.list(floor.id)).find(
      ({ role }) => role === managerRole,
    );
    if (manager === undefined) {
      throw new Error(`The Floor "${floor.name}" has no Manager to name.`);
    }
    return {
      name: manager.name,
      role: manager.role,
      aiProvider: manager.aiProvider,
      model: modelOf(manager, await options.defaultModels?.()) ?? "",
    };
  };

  const open = async (
    floorId: string,
    id: number,
  ): Promise<OpenedSkillProposal> => {
    const floor = await floorOf(floorId);
    const proposal = await waitingOne(floor, id);
    const trailer = await trailerFor(floor);
    const path = pathOf(proposal.name);
    const branch = skillProposalBranch(proposal.name, proposal.id);
    const isNew = proposal.before === null;
    const title = `docs(skills): ${isNew ? "add" : "change"} the ${proposal.name} Skill`;
    const issues = proposal.issues.map((issue) => `#${String(issue)}`);
    const pullRequest = await onGitHub(async () => {
      const client = github.repository(floor.repository);
      const current = await client.getFileContent(path, floor.defaultBranch);
      if (current?.trim() === proposal.content.trim()) {
        throw new SkillProposalError(
          "unchanged",
          `${floor.defaultBranch} already has ${path} as proposed: reject the proposal instead.`,
        );
      }
      const [repository, writable] = await Promise.all([
        client.get(),
        client.installationToken(),
      ]);
      // Only its one file, on a branch of its own from the default branch.
      const committed = await commitFiles({
        url: options.pushUrl?.(repository) ?? `${repository.htmlUrl}.git`,
        token: writable.token,
        from: floor.defaultBranch,
        to: branch,
        files: [{ path, content: proposal.content }],
        message: [
          title,
          "",
          `Proposed by ${trailer.name} from the same steps on ${issues.join(", ")}, and opened as a pull request by the Owner.`,
        ].join("\n"),
        identity: await options.gitIdentity(floor.id),
        agent: trailer,
        scratchDir: options.scratchDir,
      });
      if (committed === undefined) {
        throw new SkillProposalError(
          "unchanged",
          `${floor.defaultBranch} already has ${path} as proposed: reject the proposal instead.`,
        );
      }
      const [found] = await client.listPullRequests({ head: branch });
      return (
        found ??
        (await client.createPullRequest({
          title,
          body: [
            `${trailer.name} proposed ${isNew ? "a new Skill" : "a change to the Skill"} \`${proposal.name}\` (\`${path}\`), and you opened it as this pull request from the Floor admin.`,
            "",
            ...(current !== undefined &&
            proposal.before?.trim() !== current.trim()
              ? [
                  `**The Skill changed on ${floor.defaultBranch} after this was proposed.** Read the difference with care: it may take something out.`,
                  "",
                ]
              : []),
            "Review it as you would instructions to every Agent. Merging is yours: AI Office never merges it. Once merged, no Agent gets it until you have read and reviewed it in the Floor's Skills card.",
            "",
            "## The issues it comes from",
            "",
            "Agents took the same steps on each of these merged issues:",
            "",
            ...issues.map((issue) => `- ${issue}`),
            "",
            `Proposed by ${agentTrailer(trailer).replace(/^Agent: /, "")} in AI Office.`,
            "",
          ].join("\n"),
          head: branch,
          base: floor.defaultBranch,
        }))
      );
    });
    const opened = { number: pullRequest.number, url: pullRequest.htmlUrl };
    await store.open(floor.id, proposal.id, opened, now());
    await events.publish({
      type: "skill_proposal.opened",
      version: 1,
      floorId: floor.id,
      name: proposal.name,
      pullRequest: opened.number,
      url: opened.url,
    });
    return { pullRequest: opened, proposals: (await list(floor.id)).proposals };
  };

  const reject = async (
    floorId: string,
    id: number,
  ): Promise<SkillProposalList> => {
    const floor = await floorOf(floorId);
    const proposal = await waitingOne(floor, id);
    if (await store.reject(floor.id, proposal.id, now())) {
      await events.publish({
        type: "skill_proposal.rejected",
        version: 1,
        floorId: floor.id,
        name: proposal.name,
        issues: [...proposal.issues],
      });
    }
    return list(floor.id);
  };

  return {
    list,
    open: (floorId, id) => exclusive(() => open(floorId, id)),
    reject: (floorId, id) => exclusive(() => reject(floorId, id)),
  };
}
