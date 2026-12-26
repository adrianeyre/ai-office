import { z } from "zod";

import {
  timeOfDaySchema,
  wallClockInstant,
  weekdayNames,
} from "./recurring-goals.ts";
import { addDays, dayIn, weekdayOf } from "./status-update.ts";

// Work Hours (Capacity and forecasts PRD, FR-236 to FR-239): the hours in
// which a Floor's Agents may start work, by day of the week, in the
// Office's time zone. Hours that end at or before their start run past
// midnight, and belong to the day they start on. Outside them no Stage's
// work starts and scheduled runs wait; a Stage already running finishes.
// A Floor without them (the default) works at any time. The orchestrator,
// the server and the web app share these.

/** One day's hours: from `from` until `to`, the next day when not later. */
export const workHoursDaySchema = z.strictObject({
  /** The day of the week they start on: 0 for Sunday to 6 for Saturday. */
  day: z.number().int().min(0).max(6),
  from: timeOfDaySchema,
  /** Until then; at or before `from`, on the day after. */
  to: timeOfDaySchema,
});
export type WorkHoursDay = z.infer<typeof workHoursDaySchema>;

/** A Floor's Work Hours: at most one opening a day; null for any time. */
export const workHoursSchema = z
  .array(workHoursDaySchema)
  .min(1, {
    error: "Choose at least one day, or turn Work Hours off.",
  })
  .max(7, { error: "Give each day of the week its hours once." })
  .refine((days) => new Set(days.map(({ day }) => day)).size === days.length, {
    error: "Give each day of the week its hours once.",
  })
  .transform((days) => days.toSorted((a, b) => a.day - b.day))
  .nullable();
export type WorkHours = z.infer<typeof workHoursSchema>;

/** One opening: from `opens` until `closes` (exclusive). */
export interface WorkOpening {
  readonly opens: Date;
  readonly closes: Date;
}

/** Whether the hours run past midnight, into the day after. */
const pastMidnight = ({ from, to }: Pick<WorkHoursDay, "from" | "to">) =>
  to <= from;

/**
 * The openings that end after `at`, from the one open then or the next,
 * in order, those that touch or overlap joined: at least a week and a day
 * of them, so there is always one. A time the clocks skip opens (or
 * closes) at the same time after the change; of a time they repeat, hours
 * open at the first and close at the first.
 */
export function openingsFrom(
  hours: NonNullable<WorkHours>,
  at: Date,
  timeZone: string,
): WorkOpening[] {
  const today = dayIn(at, timeZone);
  const openings: WorkOpening[] = [];
  // Yesterday's may still be open, past midnight.
  for (let ahead = -1; ahead <= 8; ahead += 1) {
    const day = addDays(today, ahead);
    const own = hours.find((each) => each.day === weekdayOf(day));
    if (own === undefined) {
      continue;
    }
    const opens = wallClockInstant(day, own.from, timeZone);
    const closes = wallClockInstant(
      pastMidnight(own) ? addDays(day, 1) : day,
      own.to,
      timeZone,
    );
    if (closes <= opens) {
      // Both fell in the hour the clocks skipped.
      continue;
    }
    const last = openings.at(-1);
    if (last !== undefined && opens <= last.closes) {
      openings[openings.length - 1] = {
        opens: last.opens,
        closes: closes > last.closes ? closes : last.closes,
      };
    } else {
      openings.push({ opens, closes });
    }
  }
  return openings.filter(({ closes }) => closes > at);
}

/** Whether work may start at `at`: always, with no Work Hours. */
export const isWorkTime = (
  hours: WorkHours,
  at: Date,
  timeZone: string,
): boolean => nextOpening(hours, at, timeZone) === undefined;

/** When work next starts; undefined while it may start now. */
export function nextOpening(
  hours: WorkHours,
  at: Date,
  timeZone: string,
): Date | undefined {
  if (hours === null) {
    return undefined;
  }
  const next = openingsFrom(hours, at, timeZone)[0];
  return next === undefined || next.opens <= at ? undefined : next.opens;
}

/** The time of day at `at` in `timeZone`, as "19:00". */
export const timeIn = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);

/**
 * When work next starts, as the wall board says it: "19:00" today,
 * "tomorrow at 19:00", or "Monday at 19:00".
 */
export function openingText(opens: Date, now: Date, timeZone: string): string {
  const time = timeIn(opens, timeZone);
  const day = dayIn(opens, timeZone);
  const today = dayIn(now, timeZone);
  if (day === today) {
    return time;
  }
  return day === addDays(today, 1)
    ? `tomorrow at ${time}`
    : `${weekdayNames[weekdayOf(day)] ?? ""} at ${time}`;
}

/** "Mon 19:00–07:00 (next day)", one per day, or "Any time". */
export const workHoursText = (hours: WorkHours): string =>
  hours === null
    ? "Any time"
    : hours
        .map(
          (each) =>
            `${(weekdayNames[each.day] ?? "").slice(0, 3)} ${each.from}–${each.to}${pastMidnight(each) ? " (next day)" : ""}`,
        )
        .join(", ");
