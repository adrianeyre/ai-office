import { z } from "zod";

import type { IssueSize } from "./triage.ts";

// Set-ups (Coder Trials PRD, FR-463, FR-474; Model recommendations PRD,
// FR-612): the Model, instructions and Skills an Agent works with. An Agent
// has its own, and may have others for issues of some Sizes.

export const maxSetupInstructions = 20_000;
export const maxSetupSkills = 100;

/** What a trial gives a coder: a Set-up. */
export const setupSchema = z.strictObject({
  aiProvider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1, { error: "Choose a Model." }).max(200),
  /** The Owner's instructions for the Agent. */
  instructions: z.string().max(maxSetupInstructions, {
    error: `Instructions are at most ${String(maxSetupInstructions)} characters.`,
  }),
  /** The Skills it has, by name; null for every one its Role has. */
  skills: z.array(z.string().min(1).max(200)).max(maxSetupSkills).nullable(),
  /**
   * Whether it is given the Floor's commands through `brief` (Brief Output
   * PRD, FR-787); as the Floor has it when absent. It is the Floor's
   * setting, not the Agent's.
   */
  briefOutput: z.boolean().optional(),
});
export type Setup = z.infer<typeof setupSchema>;

/**
 * What an Agent uses for issues of one Size: a whole Set-up, from a Coder
 * Trial, or a Model alone, from a Model Recommendation. What it leaves out is
 * the Agent's own, as it is at the time.
 */
export const sizeSetupSchema = setupSchema
  .omit({ briefOutput: true })
  .partial({ instructions: true, skills: true });
export type SizeSetup = z.infer<typeof sizeSetupSchema>;

/** Set-ups an Agent uses for issues of some Sizes, in place of its own. */
export const agentSetupsSchema = z.strictObject({
  small: sizeSetupSchema.optional(),
  medium: sizeSetupSchema.optional(),
  large: sizeSetupSchema.optional(),
});
export type AgentSetups = z.infer<typeof agentSetupsSchema>;

export const setupSkillsSchema = setupSchema.shape.skills;

/** The Set-up an Agent has for a Size, if it has one of its own. */
export const setupFor = (
  setups: AgentSetups | undefined,
  size: IssueSize | null | undefined,
): SizeSetup | undefined => (size == null ? undefined : setups?.[size]);
