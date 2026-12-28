import { z } from "zod";

// Skill Proposals (their PRD, FR-757 to FR-765; ADR 0014). When Agents keep
// working something out the same way, the Manager's weekly run proposes it as
// one Skill of the Floor's repository, new or changed. It waits in the
// Floor's Skills card with the merged issues it came from until the Owner
// opens it as a pull request or rejects it, and no Agent gets it until it is
// merged and the Owner has reviewed it, as any repository Skill. They are a
// Paid Feature, with a switch on each Floor too. The orchestrator, the
// server and the web app share these.

/** The days of merges a run reads (FR-757). */
export const skillProposalDays = 90;
/** The fewest different merged issues the same steps worked on (FR-758). */
export const minSkillProposalIssues = 3;
/** The most characters of a proposed `SKILL.md` (FR-761). */
export const maxProposedSkillLength = 20_000;

/** Where a proposed Skill goes: `.agents/skills/<name>/SKILL.md`. */
export const proposedSkillFolder = ".agents/skills";

/** The branch a proposal is opened on: one of its own. */
export const skillProposalBranch = (name: string, id: number): string =>
  `ai-office/skill-${name}-${String(id)}`;

/** What became of a proposal. */
export const skillProposalStatuses = [
  "proposed",
  "opened",
  "rejected",
] as const;
export type SkillProposalStatus = (typeof skillProposalStatuses)[number];

/** Why a run was skipped (FR-765). */
export const skillProposalSkipReasons = [
  "nothing_new",
  "manager_paused",
  "manager_has_no_model",
  "monthly_limit",
] as const;
export type SkillProposalSkipReason = (typeof skillProposalSkipReasons)[number];

export const skillProposalSkipText: Readonly<
  Record<SkillProposalSkipReason, string>
> = {
  nothing_new: "no issue was merged since the last run",
  manager_paused: "the Manager is paused",
  manager_has_no_model: "the Manager has no Model",
  monthly_limit: "Skill Proposals reached their monthly limit",
};

/** One proposal waiting for the Owner, as the Skills card shows it. */
export const skillProposalSchema = z.object({
  id: z.number().int().positive(),
  /** The Skill it adds or changes. */
  name: z.string(),
  description: z.string(),
  /** Its file from the top of the repository. */
  path: z.string(),
  /** The whole `SKILL.md` proposed. */
  content: z.string(),
  /** The Skill it changes, as it was read; null for a new one. */
  before: z.string().nullable(),
  proposedAt: z.iso.datetime(),
  /** The merged issues it came from (FR-762), lowest first. */
  issues: z.array(
    z.object({ number: z.number().int().positive(), url: z.url() }),
  ),
});
export type SkillProposal = z.infer<typeof skillProposalSchema>;

/** `GET /api/floors/:floorId/skill-proposals`: those waiting, oldest first. */
export const skillProposalListSchema = z.object({
  proposals: z.array(skillProposalSchema),
});
export type SkillProposalList = z.infer<typeof skillProposalListSchema>;

/** `POST …/skill-proposals/:id/open`: its pull request, and those waiting. */
export const openedSkillProposalSchema = z.object({
  pullRequest: z.object({
    number: z.number().int().positive(),
    url: z.url(),
  }),
  proposals: z.array(skillProposalSchema),
});
export type OpenedSkillProposal = z.infer<typeof openedSkillProposalSchema>;

/** The `error` of a refused `skill-proposals` request. */
export const skillProposalErrorCodes = {
  notFound: "skill_proposal_not_found",
  /** It was opened or rejected already. */
  settled: "skill_proposal_settled",
  /** The default branch already holds the Skill as proposed. */
  unchanged: "skill_proposal_unchanged",
} as const;
