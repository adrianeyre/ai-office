import { z } from "zod";

import { nextRecurringRun, timeOfDaySchema } from "./recurring-goals.ts";

// When each Floor's weekly run over its Corrections comes round (Learning
// from corrections PRD, FR-223): a day and a time in the Floor's settings,
// in the Office's time zone, as a weekly Recurring Goal's are.

/** The day the weekly run comes round: 0 for Sunday to 6 for Saturday. */
export const correctionsDaySchema = z
  .number({ error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .int({ error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .min(0, { error: "The day is a number from 0 (Sunday) to 6 (Saturday)." })
  .max(6, { error: "The day is a number from 0 (Sunday) to 6 (Saturday)." });
export const correctionsTimeSchema = timeOfDaySchema;

/** Mondays at 09:00, in the Office's time zone. */
export const defaultCorrectionsDay = 1;
export const defaultCorrectionsTime = "09:00";

const weekly = (day: number, time: string) => ({
  frequency: "weekly" as const,
  days: [day],
  time,
});

/** When the weekly run next comes round after `after`, in `timeZone`. */
export const nextCorrectionsRun = (
  day: number,
  time: string,
  after: Date,
  timeZone: string,
): Date => nextRecurringRun(weekly(day, time), after, timeZone);
