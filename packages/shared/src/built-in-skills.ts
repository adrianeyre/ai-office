import {
  grillWithDocsSkillName,
  grillingSkillName,
  guidelinesSkillName,
  isGrillingSkillName,
  specSkillName,
  toSpecSkillName,
  toTicketsSkillName,
  wayfinderSkillName,
} from "./grilling.ts";
import type { PipelineLabel } from "./pipeline.ts";

// AI Office's built-in Skills (PRD FR-77, FR-83b; Guidelines, Specs and
// Hooks PRD, FR-109, FR-113), on every Floor. Some start a Grilling Session
// (`grillingSkillNames`); the rest load their instructions into the
// Manager chat, as any `/name` does. Every one but AI Office's own
// (`/grilling`, `/guidelines` and `/spec`) is adapted from Matt Pocock's skills
// (https://github.com/mattpocock/skills, MIT), so the Available Skills
// list credits him. AI Office's own also include the writing Skills
// (`/unslop`, `/technical-writing`; Proofs, Plan Checks and Sweeps PRD,
// FR-142 to FR-144), which load instructions, the Sweeps (FR-145 to
// FR-148), each of which files issues in plain code, and
// `/verification-skill` (FR-149), which files one issue and works it as a
// Batch. The server, the web app and the orchestrator share
// these, so whatever sends a Skill's command (the chat, a Meeting Room)
// spells it as AI Office reads it.

/** `/pr`: how to write a pull request's body. */
export const prSkillName = "pr";
/** `/domain-modeling`: sharpen the glossary and record ADRs. */
export const domainModelingSkillName = "domain-modeling";
/** `/research <question>`: find out from primary sources. */
export const researchSkillName = "research";
/** `/prototype <question>`: a throwaway prototype that answers it. */
export const prototypeSkillName = "prototype";
/** `/tdd`: test-driven development, red, green, refactor. */
export const tddSkillName = "tdd";
/** `/codebase-design`: the vocabulary of deep modules and seams. */
export const codebaseDesignSkillName = "codebase-design";
/** `/diagnosing-bugs`: the loop for a hard bug or a slowdown. */
export const diagnosingBugsSkillName = "diagnosing-bugs";
/** `/code-review [since]`: review changes against standards and the spec. */
export const codeReviewSkillName = "code-review";

/** The built-in Skills that load instructions, starting no session. */
export const instructionSkillNames = [
  prSkillName,
  domainModelingSkillName,
  researchSkillName,
  prototypeSkillName,
  tddSkillName,
  codebaseDesignSkillName,
  diagnosingBugsSkillName,
  codeReviewSkillName,
] as const;
export type InstructionSkillName = (typeof instructionSkillNames)[number];

/** The built-in Skills adapted from Matt Pocock's skills. */
export const mattPocockSkillNames = [
  grillWithDocsSkillName,
  wayfinderSkillName,
  toTicketsSkillName,
  toSpecSkillName,
  ...instructionSkillNames,
] as const;

/** `/unslop`: rewrite prose without the habits of machine-written text. */
export const unslopSkillName = "unslop";
/** `/technical-writing`: the standard for docs, PR bodies and commits. */
export const technicalWritingSkillName = "technical-writing";

/**
 * The writing Skills (FR-142 to FR-144), which load instructions: the docs
 * Stage follows `/technical-writing`, then checks with `/unslop`, and
 * both are mounted in the sandboxes of the docs Stage and of any Role
 * that lists them.
 */
export const writingSkillNames = [
  technicalWritingSkillName,
  unslopSkillName,
] as const;
export type WritingSkillName = (typeof writingSkillNames)[number];

/** Whether `name` is one of the writing Skills. */
export const isWritingSkillName = (name: string): name is WritingSkillName =>
  (writingSkillNames as readonly string[]).includes(name);

/** `/test-audit`: tests that check nothing, duplicates, test-only code. */
export const testAuditSkillName = "test-audit";
/** `/code-health`: the repository's own checks, read into the worst problems. */
export const codeHealthSkillName = "code-health";
/** `/ci-audit`: slow, uncached, serial or costly GitHub Actions. */
export const ciAuditSkillName = "ci-audit";
/** `/shared-code`: repeated code worth one shared function or module. */
export const sharedCodeSkillName = "shared-code";

/**
 * The Sweeps (FR-145): each audits the Floor's repository for one kind of
 * upkeep and files at most `maxSweepIssues` issues labelled
 * `sweep:<name>`, in no Batch, changing nothing.
 */
export const sweepSkillNames = [
  testAuditSkillName,
  codeHealthSkillName,
  ciAuditSkillName,
  sharedCodeSkillName,
] as const;
export type SweepName = (typeof sweepSkillNames)[number];

/** Whether `name` is one of the Sweeps. */
export const isSweepName = (name: string): name is SweepName =>
  (sweepSkillNames as readonly string[]).includes(name);

/** The most issues one run of a Sweep files (FR-146). */
export const maxSweepIssues = 10;

/** The label on every issue a Sweep files (FR-146): `sweep:<name>`. */
export const sweepLabel = (sweep: SweepName): string => `sweep:${sweep}`;

/**
 * Every Sweep's label, which intake creates on every Floor's repository
 * (FR-146). It puts an issue in no Stage: the Owner hands one over by
 * adding `ai-office`.
 */
export const sweepLabels: readonly PipelineLabel[] = sweepSkillNames.map(
  (sweep) => ({
    name: sweepLabel(sweep),
    color: "bfd4f2",
    description: `AI Office: filed by the /${sweep} Sweep, waiting for the Owner`,
  }),
);

/** What each Sweep audits, in a few words, for the Owner. */
export const sweepSummaries: Record<SweepName, string> = {
  "test-audit":
    "tests that check nothing a user could observe, duplicate tests and test-only code",
  "code-health":
    "the repository's own checks (types, lint, dead code, dependency age), read into the worst problems",
  "ci-audit":
    "GitHub Actions workflows: the slowest path, missing caches, jobs that could run in parallel and costly runners",
  "shared-code":
    "repeated code worth one shared function or module, where sharing makes it simpler",
};

/**
 * `/verification-skill` (FR-149): files "Add a Verification Skill" and
 * works it as a Batch with a coder, which writes the repository's
 * `verify` Skill.
 */
export const verificationSkillName = "verification-skill";

/** The repository Skill QA Agents follow when it exists (FR-150). */
export const verifySkillName = "verify";

/** Where the repository's Verification Skill is written (FR-149). */
export const verifySkillPath = ".agents/skills/verify/SKILL.md";

/** The title of the issue `/verification-skill` files (FR-149). */
export const verificationIssueTitle = "Add a Verification Skill";

/**
 * AI Office's own built-in Skills kept as Skill folders beside Matt
 * Pocock's: `/guidelines` (FR-109), `/spec` (FR-113), the writing Skills,
 * the Sweeps and `/verification-skill`. `/grilling` is written in code.
 */
export const ownSkillNames = [
  guidelinesSkillName,
  specSkillName,
  ...writingSkillNames,
  ...sweepSkillNames,
  verificationSkillName,
] as const;

/**
 * What running the built-in Skill `name` does, when it does more than load
 * instructions or start a Grilling Session: a Sweep files issues, and
 * `/verification-skill` files one and starts its Batch.
 */
export const builtInSkillAction = (
  name: string,
): "sweep" | "verification" | undefined =>
  isSweepName(name)
    ? "sweep"
    : name === verificationSkillName
      ? "verification"
      : undefined;

/** Whether the built-in Skill `name` starts a Grilling Session when run. */
export const startsGrillingSession = (name: string): boolean =>
  isGrillingSkillName(name);

/** Whether the built-in Skill `name` is adapted from Matt Pocock's skills. */
export const isMattPocockSkill = (name: string): boolean =>
  name !== grillingSkillName &&
  (mattPocockSkillNames as readonly string[]).includes(name);
