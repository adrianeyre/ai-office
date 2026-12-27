import { z } from "zod";

import type { IssueSize } from "./triage.ts";

// Set-ups (Coder Trials PRD, FR-463, FR-474; Model recommendations PRD,
// FR-512): the Model, instructions and Skills an Agent works with. An Agent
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
});
export type Setup = z.infer<typeof setupSchema>;

/** Set-ups an Agent uses for issues of some Sizes, in place of its own. */
export const agentSetupsSchema = z.strictObject({
  small: setupSchema.optional(),
  medium: setupSchema.optional(),
  large: setupSchema.optional(),
});
export type AgentSetups = z.infer<typeof agentSetupsSchema>;

export const setupSkillsSchema = setupSchema.shape.skills;

/** The Set-up an Agent has for a Size, if it has one of its own. */
export const setupFor = (
  setups: AgentSetups | undefined,
  size: IssueSize | null | undefined,
): Setup | undefined => (size == null ? undefined : setups?.[size]);
