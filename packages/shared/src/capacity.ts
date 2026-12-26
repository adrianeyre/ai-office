import { z } from "zod";

import { capLevelsBySpecificity, capPeriods } from "./token-caps.ts";
import { openingText } from "./work-hours.ts";

// Capacity (Capacity and forecasts PRD, FR-230 to FR-239): why queued work
// that has an Agent and a sandbox still waits, and what the Owner may do.
// The orchestrator, the server and the web app share these.

/** How far back finished issues count towards an estimate (FR-230). */
export const estimateDays = 90;
/** The fewest finished issues of a Size an estimate is made from (FR-230). */
export const estimateIssues = 10;

/** The actions on a Notice about an issue waiting for headroom (FR-234). */
export const headroomActions = {
  /** Starts the issue once, whatever its Token Caps have left. */
  startAnyway: "start_anyway",
  /** Raises the cap that is smaller than the issue's estimate. */
  raiseCap: "raise_headroom_cap",
} as const;

const tokens = z.number().int().min(0);

/** What an issue held by the Headroom Check lacks (FR-233, FR-234). */
export const headroomWaitSchema = z.discriminatedUnion("lacks", [
  z.object({
    lacks: z.literal("tokens"),
    /** The Agent whose cap has no room, or whose issue's cap has not. */
    agentId: z.string(),
    agentName: z.string(),
    /** What the issue (or that Agent's part of it) may need. */
    estimate: tokens,
    level: z.enum(capLevelsBySpecificity),
    period: z.enum(capPeriods),
    cap: tokens,
    /** What is left of the cap, less what issues under way may need. */
    left: tokens,
    resetsAt: z.iso.datetime(),
  }),
  z.object({
    lacks: z.literal("account"),
    agentId: z.string(),
    agentName: z.string(),
    /** Its estimate, when there is one. */
    estimate: tokens.nullable(),
    /** What the AI Gateway says of the AI Accounts now. */
    why: z.string(),
    /** When one is next expected; null when not known. */
    until: z.iso.datetime().nullable(),
  }),
]);
export type HeadroomWait = z.infer<typeof headroomWaitSchema>;

/** Whether waiting cannot help: the estimate is more than the whole cap. */
export const neverEnough = (wait: HeadroomWait): boolean =>
  wait.lacks === "tokens" && wait.estimate > wait.cap;

/** The body of `GET` and `PUT /api/office/headroom-check` (FR-235). */
export const headroomSettingsSchema = z.strictObject({
  headroomCheck: z.boolean({ error: "Turn the Headroom Check on or off." }),
});
export type HeadroomSettings = z.infer<typeof headroomSettingsSchema>;

/** On until the Owner turns it off (FR-235). */
export const defaultHeadroomSettings: HeadroomSettings = {
  headroomCheck: true,
};

/** Why queued work waits though nothing else holds it (FR-234, FR-239). */
export const heldWorkSchema = z.discriminatedUnion("by", [
  z.object({
    by: z.literal("work_hours"),
    /** When its Floor's Work Hours next open. */
    opens: z.iso.datetime(),
    /** The Office's time zone, which they are in. */
    timeZone: z.string(),
  }),
  z.object({ by: z.literal("headroom"), wait: headroomWaitSchema }),
]);
export type HeldWork = z.infer<typeof heldWorkSchema>;

/** What the wall board and the work queue say of held work. */
export const heldText = (held: HeldWork, now: Date): string =>
  held.by === "work_hours"
    ? `Waiting for Work Hours: opens ${openingText(new Date(held.opens), now, held.timeZone)}`
    : held.wait.lacks === "account"
      ? "Waiting for headroom: no AI Account can serve it now"
      : neverEnough(held.wait)
        ? "Waiting for headroom: it may need more than a whole Token Cap"
        : `Waiting for headroom: may need ${held.wait.estimate.toLocaleString("en-US")} tokens, ${held.wait.left.toLocaleString("en-US")} left`;
