import { z } from "zod";

import { ownerUrl } from "./internal-hosts.ts";
import { serviceAddressSchema } from "./production-watch.ts";

// Staged Rollouts (their PRD, FR-506 to FR-517; ADR 0035): a change behind
// a flag in the Owner's Unleash, widened step by step as the Owner approves
// each. The server, the orchestrator and the web app share these.

/** The label of the issue that takes a finished flag out of the code. */
export const flagRemovalLabel = {
  name: "flag-removal",
  color: "c5def5",
  description: "A fully rolled out flag to take out of the code",
} as const;

const name = (what: string) =>
  z
    .string({ error: `Give the ${what}.` })
    .trim()
    .min(1, { error: `Give the ${what}.` })
    .max(100, { error: `Use at most 100 characters for the ${what}.` })
    .regex(/^[\w.~-]+$/, {
      error: `The ${what} is as Unleash has it: letters, digits and . _ ~ -`,
    });

const rolloutSettings = z.strictObject({
  address: serviceAddressSchema("Unleash's address"),
  project: name("project"),
  environment: name("environment"),
});
/** The Owner's Unleash, as kept; null for none. */
export const stagedRolloutSettingsSchema = rolloutSettings.nullable();
/** As the Owner gives it: the address follows ADR 0007. */
export const stagedRolloutChoiceSchema = rolloutSettings
  .extend({
    address: rolloutSettings.shape.address.superRefine(
      ownerUrl("Unleash's address"),
    ),
  })
  .nullable();
export type StagedRolloutSettings = NonNullable<
  z.infer<typeof stagedRolloutSettingsSchema>
>;

const percent = z
  .number({ error: "A step is a whole percentage." })
  .int({ error: "A step is a whole percentage." })
  .min(1, { error: "A step is at least 1%." })
  .max(100, { error: "A step is at most 100%." });

export const defaultRolloutSteps = [5, 25, 50, 100] as const;

/** `POST /api/floors/:floorId/rollouts`. */
export const newRolloutSchema = z.strictObject({
  flag: name("flag"),
  /** The issue whose work goes behind it; null for work done already. */
  issue: z.number().int().positive().nullable().default(null),
  steps: z
    .array(percent)
    .min(1, { error: "Give at least one step." })
    .max(10, { error: "Give at most ten steps." })
    .refine(
      (steps) =>
        steps.every(
          (step, index) => index === 0 || step > (steps[index - 1] ?? 0),
        ),
      { error: "Each step is wider than the one before." },
    )
    .refine((steps) => steps.at(-1) === 100, {
      error: "The last step is 100%.",
    }),
  hours: z
    .number({ error: "A step lasts a whole number of hours." })
    .int({ error: "A step lasts a whole number of hours." })
    .min(1, { error: "A step lasts at least an hour." })
    .max(720, { error: "A step lasts at most 720 hours." }),
});
export type NewRollout = z.infer<typeof newRolloutSchema>;

export const rolloutStates = [
  /** The flag is off in production: not widened yet, or turned off. */
  "off",
  "rolling_out",
  "finished",
  /** The Owner stopped following it; the flag is as they left it. */
  "ended",
] as const;
export type RolloutState = (typeof rolloutStates)[number];

const time = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();

/** What AI Office suggests, with its figures (FR-509 to FR-512). */
export const rolloutSuggestionSchema = z.object({
  /** `wait` while a step's time is not up and nothing is wrong. */
  verdict: z.enum(["widen", "turn_off", "too_few", "wait"]),
  /** Errors in the length of time before the step, and since it. */
  before: count,
  since: count,
  /** Errors first seen since the step. */
  newErrors: count,
  /** How long each length of time is. */
  hours: z.number().nonnegative(),
  /** Why it cannot tell, or what it saw, in words. */
  text: z.string(),
});
export type RolloutSuggestion = z.infer<typeof rolloutSuggestionSchema>;

export const rolloutSchema = z.object({
  id: z.string(),
  flag: z.string(),
  issue: z.number().int().positive().nullable(),
  steps: z.array(z.number()),
  hours: z.number(),
  state: z.enum(rolloutStates),
  /** The percentage the Owner last chose. */
  percent: z.number(),
  /** The next step; null when there is none. */
  next: z.number().nullable(),
  stepAt: time.nullable(),
  suggestion: rolloutSuggestionSchema.nullable(),
  /** The issue filed to remove the flag. */
  removalIssue: z
    .object({ number: z.number().int().positive(), url: z.string() })
    .nullable(),
  createdAt: time,
});
export type Rollout = z.infer<typeof rolloutSchema>;

/** `GET /api/floors/:floorId/rollouts`. */
export const rolloutOverviewSchema = z.object({
  configured: z.boolean(),
  hasToken: z.boolean(),
  rollouts: z.array(rolloutSchema),
});
export type RolloutOverview = z.infer<typeof rolloutOverviewSchema>;

/** `POST …/rollouts/:id/change`: from what was shown, to what was chosen. */
export const rolloutChangeSchema = z.strictObject({
  from: z.number().int().min(0).max(100),
  to: z.number().int().min(0).max(100),
});
export type RolloutChange = z.infer<typeof rolloutChangeSchema>;

export const rolloutActions = {
  widen: "rollout_widen",
  turnOff: "rollout_turn_off",
} as const;

export const rolloutErrorCodes = {
  notConfigured: "rollouts_not_configured",
  noToken: "rollouts_no_token",
  notFound: "rollout_not_found",
  /** The flag has a Staged Rollout already. */
  flagTaken: "rollout_flag_taken",
  /** The flag is not as the Owner was shown it. */
  changed: "rollout_changed",
  invalidStep: "rollout_invalid_step",
  serviceFailed: "rollout_service_failed",
} as const;
export type RolloutErrorCode =
  (typeof rolloutErrorCodes)[keyof typeof rolloutErrorCodes];
