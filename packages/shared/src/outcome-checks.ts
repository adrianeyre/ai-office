import { z } from "zod";

// Outcome Checks (their PRD, FR-518 to FR-524): the one measure a Spec may
// say it will change, and whether it did, by the figures the Owner enters.
// The server, the orchestrator and the web app share these.

/** What a Spec expects to change for people (FR-518): complete, or absent. */
export const expectedOutcomeSchema = z.strictObject({
  measure: z
    .string({ error: "Say what is measured." })
    .trim()
    .min(1, { error: "Say what is measured." })
    .max(200, { error: "Use at most 200 characters for the measure." }),
  direction: z.enum(["at_least", "at_most"], {
    error: "The target is at_least or at_most a figure.",
  }),
  target: z.number({ error: "The target is a number." }).min(-1e12).max(1e12),
  /** Such as `%` or `seconds`; empty for a plain count. */
  unit: z
    .string()
    .trim()
    .max(20, { error: "Use at most 20 characters for the unit." })
    .default(""),
  /** How many days after it is live to look. */
  days: z
    .number({ error: "Say how many days after it is live to look." })
    .int({ error: "Give whole days." })
    .min(1, { error: "Look at least a day after it is live." })
    .max(365, { error: "Look at most 365 days after it is live." }),
});
export type ExpectedOutcome = z.infer<typeof expectedOutcomeSchema>;

const space = (unit: string): string =>
  unit === "" || unit === "%" ? unit : ` ${unit}`;

/** A figure with its unit: `60%`, `12 seconds`. */
export const outcomeFigure = (value: number, unit: string): string =>
  `${value.toLocaleString("en-GB", { maximumFractionDigits: 6 })}${space(unit)}`;

/** An expected outcome in words, as a Spec's document has it. */
export const outcomeText = ({
  measure,
  direction,
  target,
  unit,
  days,
}: ExpectedOutcome): string =>
  `${measure}: ${direction === "at_least" ? "at least" : "at most"} ${outcomeFigure(target, unit)}, ${String(days)} ${days === 1 ? "day" : "days"} after it is live`;

/** What every result says (FR-522). */
export const outcomeNoCause =
  "This is what the figure was, not what caused it: other things may have changed it too.";

export const outcomeResults = ["met", "missed", "cant_tell"] as const;
export type OutcomeResult = (typeof outcomeResults)[number];
export const outcomeResultNames: Readonly<Record<OutcomeResult, string>> = {
  met: "Met",
  missed: "Missed",
  cant_tell: "Can't tell",
};

export const outcomeStates = [
  /** Its issues are not all merged. */
  "being_built",
  /** Merged, and not live in production yet. */
  "not_live",
  /** Live: its date is to come. */
  "counting",
  /** Its date has come, and the Owner is asked for the figures. */
  "asked",
  "done",
  /** Its work was abandoned. */
  "dropped",
] as const;
export type OutcomeState = (typeof outcomeStates)[number];

const time = z.iso.datetime({ offset: true });
const figure = z.number({ error: "Give a number." }).min(-1e12).max(1e12);

export const outcomeCheckSchema = z.object({
  id: z.string(),
  /** The Spec's folder, and what it is about. */
  slug: z.string(),
  title: z.string(),
  outcome: expectedOutcomeSchema,
  state: z.enum(outcomeStates),
  /** Whether the Owner is to say when it is live: no Deployments (FR-519). */
  ownerSays: z.boolean(),
  liveAt: time.nullable(),
  dueAt: time.nullable(),
  before: z.number().nullable(),
  after: z.number().nullable(),
  result: z.enum(outcomeResults).nullable(),
});
export type OutcomeCheck = z.infer<typeof outcomeCheckSchema>;

/** `GET /api/floors/:floorId/outcomes`. */
export const outcomeListSchema = z.object({
  outcomes: z.array(outcomeCheckSchema),
});

/** `POST …/outcomes/:id/figures`: `after` null for "can't tell". */
export const outcomeFiguresSchema = z.strictObject({
  before: figure.nullable(),
  after: figure.nullable(),
});
export type OutcomeFigures = z.infer<typeof outcomeFiguresSchema>;

export const outcomeActions = {
  /** Without Deployments: the Owner says that it is live. */
  live: "outcome_live",
  /** Opens the page where the figures are entered. */
  figures: "outcome_figures",
  cantTell: "outcome_cant_tell",
} as const;

export const outcomeErrorCodes = {
  notFound: "outcome_not_found",
  /** It is not waiting for that. */
  wrongState: "outcome_wrong_state",
} as const;
export type OutcomeErrorCode =
  (typeof outcomeErrorCodes)[keyof typeof outcomeErrorCodes];

/** The id of a Floor's Outcome Checks in its settings. */
export const outcomeChecksCardId = "outcome-checks";
export const floorOutcomeChecksPath = (floorId: string): string =>
  `/floor-settings/${encodeURIComponent(floorId)}#${outcomeChecksCardId}`;
