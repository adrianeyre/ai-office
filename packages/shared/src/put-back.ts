import { z } from "zod";

import { apiErrorSchema } from "./auth.ts";

// Putting back a settings change from the Activity Feed (Undo a settings
// change PRD, FR-216 to FR-220): `POST /api/events/:eventId/put-back`.

/** `POST` here puts back settings the event `eventId` changed. */
export const putBackPath = (eventId: number | string): string =>
  `/api/events/${String(eventId)}/put-back`;

const settingKeys = z
  .array(z.string().min(1).max(500))
  .min(1, { error: "Name at least one setting to put back." })
  .max(200);

export const putBackRequestSchema = z.strictObject({
  /** The settings to put back; every one that can be when absent. */
  keys: settingKeys.optional(),
  /**
   * The Owner's yes to settings that changed since (FR-217): each with the
   * current value they were shown. One that has changed again asks again.
   */
  confirmed: z
    .array(z.strictObject({ key: z.string().min(1), current: z.json() }))
    .max(200)
    .optional(),
});
export type PutBackRequest = z.infer<typeof putBackRequestSchema>;

/** What was put back; none when each had its earlier value already. */
export const putBackResponseSchema = z.object({
  putBack: z.array(z.string()),
});
export type PutBackResponse = z.infer<typeof putBackResponseSchema>;

export const putBackErrorCodes = {
  /** No `config.changed` event has that id, or it holds no values. */
  eventNotFound: "event_not_found",
  /** A setting that cannot be put back (FR-215). */
  notPossible: "put_back_not_possible",
  /** What the setting was of is no longer there. */
  gone: "put_back_gone",
  /** A setting has changed since: confirm it (FR-217). */
  changedSince: "put_back_changed_since",
} as const;

/** A setting that changed since the event: what it is, and would be. */
export const changedSinceSchema = z.object({
  key: z.string(),
  current: z.json(),
  earlier: z.json(),
});
export type ChangedSince = z.infer<typeof changedSinceSchema>;

/** The 409 that asks the Owner to confirm. */
export const putBackConflictSchema = apiErrorSchema.extend({
  error: z.literal(putBackErrorCodes.changedSince),
  settings: z.array(changedSinceSchema).min(1),
});
export type PutBackConflict = z.infer<typeof putBackConflictSchema>;
