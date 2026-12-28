import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  createRedactor,
  describeSkill,
  managerRole,
  maxProposedSkillLength,
  minSkillProposalIssues,
  proposedSkillFolder,
  skillFileName,
  skillProposalSkipText,
  type Redactor,
  type SkillProposalSkipReason,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import {
  askManager,
  charactersPerToken,
  maxAnswerTokens,
  reasonOf,
  RunFailure,
} from "../corrections/ask.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { MergeWatchStore } from "../merge-watch/store.ts";
import type { ModelClient } from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import type { PaidFeatures } from "../paid-features/paid-features.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import type { FloorSkills } from "../skills/floor.ts";
import { mergesOf, readEvidence, type MergedIssue } from "./evidence.ts";
import {
  maxEvidenceCharacters,
  parseSkillGroups,
  repeatingSkills,
  skillDropped,
  skillProposalPrompt,
  type KnownSkill,
} from "./groups.ts";
import type { SkillProposalRecord, SkillProposalStore } from "./store.ts";

// The weekly run's second part (Skill Proposals PRD, FR-757 to FR-765): once
// a week, on a Floor that has it on, the Manager is asked which steps the
// Agents took again and again on merged issues, and at most one Skill is
// proposed for the most repeated. It waits for the Owner.
//
// - **It is a Paid Feature** with a switch on each Floor too, and both must
//   be on. While either is off nothing runs and nothing is recorded.
// - **Its Token Cap is its own** (FR-764), by default the Office's daily
//   one, and its Model calls name the feature, so the Gateway holds them to
//   the monthly limit as well.
// - **It is skipped**, as an event, when no issue was merged since the last
//   run that finished, while the Manager is paused or has no Model, or once
//   the monthly limit is reached. With fewer than three issues to read, the
//   Model is not asked.
// - **What it proposes is a Skill of the repository's** under
//   `.agents/skills/`. One of the Office library's, a built-in one, or one
//   the repository keeps elsewhere is never changed or taken the place of.

/** The most characters of the Floor's Skills shown in full. */
const maxSkillCharacters = 60_000;

export interface SkillProposalRunsOptions {
  readonly store: SkillProposalStore;
  readonly paidFeatures: Pick<PaidFeatures, "isOn" | "refusal">;
  readonly agents: Pick<AgentStore, "list">;
  readonly reviews: Pick<ReviewLoopStore, "issueHandoffs">;
  readonly mergeWatch: Pick<MergeWatchStore, "acceptedBreaks">;
  /** The Floor's Skills, its repository's as the default branch has them. */
  readonly skills: Pick<FloorSkills, "available" | "list">;
  readonly github: GitHubApp;
  /** The Manager's model calls, through the AI Gateway as the Manager. */
  readonly models: ModelClient;
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly notices: Pick<Notices, "raise">;
  readonly events: Pick<EventBus, "publish" | "history">;
  /** AI Office's own address, for the Notice's link. */
  readonly publicUrl: string;
  /** The Office's daily Token Cap: a run's when the Floor sets none. */
  readonly officeTokenCap: () => Promise<number>;
  /** The tokens `agentIds` used through the AI Gateway since `since`. */
  readonly tokensUsed?: (
    agentIds: readonly string[],
    since: Date,
  ) => Promise<number>;
  /** Whether the Agent is paused at a Token Cap. */
  readonly capPaused?: (agentId: string) => boolean;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

export interface SkillProposalRuns {
  /** Whether the Floor has it on, and the Paid Feature is on. */
  wanted(floor: Pick<FloorRecord, "skillProposals">): Promise<boolean>;
  /** One run on the Floor, start to end. */
  run(floor: FloorRecord): Promise<void>;
}

export function createSkillProposalRuns(
  options: SkillProposalRunsOptions,
): SkillProposalRuns {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** The Floor's Skills, and the names no proposal may take. */
  const skillsOf = async (floorId: string) => {
    const [available, list] = await Promise.all([
      options.skills.available(floorId),
      options.skills.list(floorId),
    ]);
    if (available.repositoryError !== null || list.repositoryError !== null) {
      throw new RunFailure(
        `the repository's Skills could not be read: ${reasonOf(available.repositoryError ?? list.repositoryError)}`,
      );
    }
    const changeable = new Map<string, string>();
    const known: KnownSkill[] = [];
    const taken = new Set<string>();
    let left = maxSkillCharacters;
    for (const {
      name,
      description,
      source,
      folder,
      files,
    } of available.skills) {
      const content = files.find(({ path }) => path === skillFileName)?.content;
      const own =
        source === "repository" &&
        folder === `${proposedSkillFolder}/${name}` &&
        content !== undefined &&
        content.length <= Math.min(maxProposedSkillLength, left);
      if (own) {
        left -= content.length;
        changeable.set(name, content);
      } else {
        taken.add(name);
      }
      known.push({
        name,
        description: redactor.redactText(description),
        content: own ? redactor.redactText(content) : null,
      });
    }
    // One the Owner has not reviewed, or that cannot be read, is not shown,
    // and is never written over.
    for (const { name } of list.awaitingReview) {
      taken.add(name);
      changeable.delete(name);
    }
    for (const { folder } of list.ignored) {
      const name = folder.split("/").at(-1) ?? "";
      if (!changeable.has(name)) {
        taken.add(name);
      }
    }
    return {
      known: known.filter(
        ({ name, content }) => content === null || changeable.has(name),
      ),
      changeable,
      taken,
    };
  };

  /** Finds what repeats, and keeps at most one proposal for it (FR-760). */
  const propose = async (input: {
    readonly floor: FloorRecord;
    readonly manager: Awaited<ReturnType<AgentStore["list"]>>[number];
    readonly model: string;
    readonly issues: readonly MergedIssue[];
    readonly used: () => Promise<number>;
  }): Promise<{
    readonly proposal: SkillProposalRecord | undefined;
    readonly dropped: number;
  }> => {
    const { floor, manager, issues } = input;
    const cap =
      floor.skillProposalsTokenCap ?? (await options.officeTokenCap());
    const [skills, earlier] = await Promise.all([
      skillsOf(floor.id),
      store.list(floor.id),
    ]);
    const prompt = skillProposalPrompt({
      floor,
      manager,
      issues,
      skills: skills.known,
      earlier,
      // Room for its answer, and to be asked once more.
      characters: Math.min(
        maxEvidenceCharacters,
        Math.floor(((cap - maxAnswerTokens) * charactersPerToken) / 2),
      ),
    });
    if (prompt.shown.length < minSkillProposalIssues) {
      throw new RunFailure(
        `its Token Cap of ${cap.toLocaleString("en-GB")} tokens is too low to read ${String(minSkillProposalIssues)} issues`,
      );
    }
    const groups = await askManager({
      models: options.models,
      manager,
      model: input.model,
      prompt,
      cap,
      used: input.used,
      parse: parseSkillGroups,
      block: "<repeated>",
      paidFeature: "skill_proposals",
    });
    let dropped = 0;
    for (const group of repeatingSkills(
      groups,
      prompt.shown.map(({ issue }) => issue),
      earlier,
    )) {
      const before = skills.changeable.get(group.name) ?? null;
      const why = skills.taken.has(group.name)
        ? "not_to_change"
        : skillDropped({
            name: group.name,
            content: group.content,
            before,
            commands: prompt.shown
              .filter(({ issue }) => group.issues.includes(issue))
              .flatMap(({ commands }) => commands),
            redactor,
          });
      if (why !== undefined) {
        dropped += 1;
        continue;
      }
      const proposal = await store.propose({
        floorId: floor.id,
        name: group.name,
        // Checked above to be a Skill.
        description: describeSkill([
          { path: skillFileName, content: group.content },
        ]).description,
        content: group.content,
        before,
        issues: group.issues,
        createdAt: now(),
      });
      if (proposal !== undefined) {
        await events.publish({
          type: "skill_proposal.proposed",
          version: 1,
          floorId: floor.id,
          agentId: manager.id,
          name: proposal.name,
          new: before === null,
          issues: [...proposal.issues],
        });
        return { proposal, dropped };
      }
    }
    return { proposal: undefined, dropped };
  };

  const run = async (floor: FloorRecord): Promise<void> => {
    const refusal = await options.paidFeatures.refusal("skill_proposals");
    if (!floor.skillProposals || refusal?.reason === "off") {
      return;
    }
    const started = now();
    const before = await store.lastFinished(floor.id);
    const kept = await store.startRun(floor.id, started);
    const shape = { version: 1, floorId: floor.id, runId: kept.id } as const;
    const skip = async (reason: SkillProposalSkipReason): Promise<void> => {
      await store.endRun(
        kept.id,
        {
          outcome: "skipped",
          reason: skillProposalSkipText[reason],
          proposed: false,
          tokens: 0,
        },
        now(),
      );
      await events.publish({
        type: "skill_proposal.run_skipped",
        ...shape,
        reason,
      });
    };
    let used = () => Promise.resolve(0);
    try {
      if (refusal !== undefined) {
        await skip("monthly_limit");
        return;
      }
      const manager = (await options.agents.list(floor.id)).find(
        ({ role }) => role === managerRole,
      );
      const model =
        manager === undefined
          ? undefined
          : modelOf(manager, await options.defaultModels?.());
      const merges = await mergesOf(events, floor.id, started);
      const [newest] = merges;
      if (
        newest === undefined ||
        (before !== undefined && newest.at <= before)
      ) {
        await skip("nothing_new");
        return;
      }
      if (
        manager?.enabled !== true ||
        options.capPaused?.(manager.id) === true
      ) {
        await skip("manager_paused");
        return;
      }
      if (model === undefined) {
        await skip("manager_has_no_model");
        return;
      }
      used = async () =>
        (await options.tokensUsed?.([manager.id], started)) ?? 0;
      const issues = await readEvidence(
        {
          events,
          reviews: options.reviews,
          mergeWatch: options.mergeWatch,
          client: options.github.repository(floor.repository),
          redactor,
        },
        floor,
        merges,
      );
      const { proposal, dropped } =
        issues.length < minSkillProposalIssues
          ? { proposal: undefined, dropped: 0 }
          : await propose({ floor, manager, model, issues, used });
      const tokens = await used().catch(() => 0);
      await store.endRun(
        kept.id,
        {
          outcome: "finished",
          reason: "",
          proposed: proposal !== undefined,
          tokens,
        },
        now(),
      );
      await events.publish({
        type: "skill_proposal.run_finished",
        ...shape,
        issues: issues.length,
        proposed: proposal !== undefined,
        dropped,
        tokens,
      });
      if (proposal !== undefined) {
        await options.notices
          .raise({
            kind: "info",
            title: `${floor.name}: a proposed Skill, ${proposal.name}, waits for you, from the same steps on ${String(proposal.issues.length)} issues`,
            floorId: floor.id,
            links: [
              {
                label: "Open the Floor's Skills",
                url: `${options.publicUrl.replace(/\/+$/, "")}/floor-settings/${encodeURIComponent(floor.id)}#floor-skills`,
              },
            ],
          })
          .catch((error: unknown) => options.onError?.(error));
      }
    } catch (error) {
      const reason =
        error instanceof RunFailure
          ? error.message
          : `it failed: ${reasonOf(error)}`;
      const tokens = await used().catch(() => 0);
      await store.endRun(
        kept.id,
        { outcome: "failed", reason, proposed: false, tokens },
        now(),
      );
      await events.publish({
        type: "skill_proposal.run_failed",
        ...shape,
        reason: redactor.redactText(reason).slice(0, 500),
        tokens,
      });
    }
  };

  return {
    wanted: async (floor) =>
      floor.skillProposals &&
      (await options.paidFeatures.isOn("skill_proposals")),
    run,
  };
}
