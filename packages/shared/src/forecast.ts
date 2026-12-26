import { z } from "zod";

import { maxIssueNumber } from "./manager-chat.ts";
import { issueSizes } from "./triage.ts";

// Forecasts (Capacity and forecasts PRD, FR-240 to FR-243): about how long
// a Batch's Plan takes and how many tokens it uses, before the Owner
// approves it, and what is left as it runs. Each is a range, from the
// middle to the 80% level of what finished issues of each Size took. The
// orchestrator, the server and the web app share these.

/** The furthest ahead a Forecast looks, in days. */
export const forecastDays = 90;

const count = z.number().int().min(0);
const issueNumber = z.number().int().positive().max(maxIssueNumber);

/** From what the middle issue takes to what 80% stay within. */
export const forecastRangeSchema = z.object({ low: count, high: count });
export type ForecastRange = z.infer<typeof forecastRangeSchema>;

/** What makes a Forecast's time longer than the work (FR-241). */
export const forecastDelays = ["work_hours", "token_cap"] as const;
export type ForecastDelay = (typeof forecastDelays)[number];

export const forecastSchema = z.discriminatedUnion("known", [
  z.object({
    known: z.literal(true),
    /** Milliseconds from the start of the work to its end. */
    time: forecastRangeSchema,
    tokens: forecastRangeSchema,
    /** What its time allows for besides the work, if anything. */
    delays: z.array(z.enum(forecastDelays)),
    /** The issues with no Size yet, counted as medium. */
    unsized: z.array(issueNumber),
  }),
  z.object({
    known: z.literal(false),
    /**
     * `little_history`: too few finished issues of `sizes` (FR-243).
     * `too_long`: Token Caps or Work Hours leave so little room that it
     * would take more than `forecastDays`.
     */
    why: z.enum(["little_history", "too_long"]),
    sizes: z.array(z.enum(issueSizes)),
  }),
]);
export type Forecast = z.infer<typeof forecastSchema>;

/** A Batch's Forecast now, as its whiteboard shows it (FR-240, FR-242). */
export const batchForecastSchema = z.object({
  /** Of the whole Plan before the work starts; of what is left after. */
  forecast: forecastSchema,
  /**
   * How long issues have waited for the Owner since the work started,
   * which no Forecast counts, and those that wait now.
   */
  owner: z.object({ waitedMs: count, waiting: z.array(issueNumber) }),
});
export type BatchForecast = z.infer<typeof batchForecastSchema>;

/** The first Forecast beside what happened, in a Wrap-up (FR-242). */
export const forecastResultSchema = z.object({
  /** As the work started; null when there was too little history. */
  first: z
    .object({ time: forecastRangeSchema, tokens: forecastRangeSchema })
    .nullable(),
  /** How long at least one of its issues was at an Agent's Stage. */
  timeMs: count,
  tokens: count,
  /** How long issues waited for the Owner, not counted in `timeMs`. */
  ownerMs: count,
});
export type ForecastResult = z.infer<typeof forecastResultSchema>;

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** Up to an hour in minutes, by fives; then hours; from two days, days. */
const unitOf = (ms: number): { ms: number; step: number; name: string } =>
  ms < 57.5 * minute
    ? { ms: minute, step: 5, name: "minute" }
    : ms < 47.5 * hour
      ? { ms: hour, step: 1, name: "hour" }
      : { ms: day, step: 1, name: "day" };

const inUnit = (ms: number, unit: ReturnType<typeof unitOf>): number =>
  Math.max(unit.step, Math.round(ms / unit.ms / unit.step) * unit.step);

const plural = (amount: number, name: string): string =>
  `${String(amount)} ${name}${amount === 1 ? "" : "s"}`;

/** "about 1 hour", "25 minutes", "3 days". */
export function durationText(ms: number): string {
  const unit = unitOf(ms);
  return ms < minute
    ? "less than a minute"
    : plural(
        unit.name === "minute" && ms < 10 * minute
          ? Math.round(ms / minute)
          : inUnit(ms, unit),
        unit.name,
      );
}

/** "3 to 5 hours", "30 minutes to 2 hours", or "about 1 hour". */
export function timeRangeText({ low, high }: ForecastRange): string {
  const from = unitOf(low);
  const to = unitOf(high);
  const first = inUnit(low, from);
  const last = inUnit(high, to);
  if (from.name !== to.name) {
    return `${plural(first, from.name)} to ${plural(last, to.name)}`;
  }
  return first === last
    ? `about ${plural(last, to.name)}`
    : `${String(first)} to ${plural(last, to.name)}`;
}

/** Tokens to two figures: "2M", "1.2M", "450k", "900". */
export function tokensShort(tokens: number): string {
  const digits =
    tokens < 100 ? 0 : Math.max(0, Math.floor(Math.log10(tokens)) - 1);
  const rounded = Math.round(tokens / 10 ** digits) * 10 ** digits;
  return rounded >= 1_000_000
    ? `${String(Math.round(rounded / 100_000) / 10)}M`
    : rounded >= 1000
      ? `${String(Math.round(rounded / 100) / 10)}k`
      : String(rounded);
}

/** "2M to 4M tokens", or "about 2M tokens". */
export function tokenRangeText({ low, high }: ForecastRange): string {
  const from = tokensShort(low);
  const to = tokensShort(high);
  return from === to ? `about ${to} tokens` : `${from} to ${to} tokens`;
}

/**
 * A Forecast in a line: "3 to 5 hours of work, 2M to 4M tokens" before the
 * work starts, "about 1 hour left, 400k to 700k tokens" as it runs, or
 * why there is none.
 */
export function forecastText(forecast: Forecast, started: boolean): string {
  if (!forecast.known) {
    return forecast.why === "little_history"
      ? "Not enough history yet"
      : `More than ${String(forecastDays)} days: its Token Caps or Work Hours leave too little room.`;
  }
  const { time, tokens, delays } = forecast;
  if (started && time.high === 0) {
    return "No work left";
  }
  return `${timeRangeText(time)}${started ? " left" : delays.length === 0 ? " of work" : ""}, ${tokenRangeText(tokens)}`;
}
