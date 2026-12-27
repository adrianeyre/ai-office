import { z } from "zod";

import { subscriptionPlanOf } from "./ai-accounts.ts";
import { currencyCodes } from "./currency.ts";
import { wallClockInstant } from "./recurring-goals.ts";
import { addDays, dayIn } from "./status-update.ts";
import { capPeriods, type CapPeriod } from "./token-caps.ts";

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249): limits in
// money on AI Accounts billed by use, a day and a month, for the Office and
// optionally for each Floor. Both apply: a Floor's covers its own work, the
// Office's everything, the Owner's tools included. Subscriptions never
// count, and are never refused. What counts is each request's estimated
// cost (FR-43), so a cap is as good as the prices known. A cap is given in
// the Office's currency and kept in US dollars at that day's rate, so later
// rates do not move it. Days and months are the Office's, in its time zone.
// The AI Gateway, the orchestrator, the server and the web app share these.

/**
 * Whether an AI Account is billed by use (FR-245): an API key, a cloud
 * platform or a compatible endpoint, unless its key is a subscription's
 * (a coding plan) or it is Ollama, which is the Owner's own or a flat fee.
 */
export const isBilledByUse = (account: {
  readonly aiProvider: string;
  readonly accountType: string;
  readonly endpointUrl: string | null;
}): boolean =>
  account.accountType !== "oauth" &&
  account.aiProvider !== "Ollama" &&
  subscriptionPlanOf(account) === undefined;

/** The actions on a "Spend Cap reached" Notice (FR-246). */
export const spendCapActions = {
  /** Raises the cap, and lets the Agents paused at it carry on. */
  raiseCap: "raise_spend_cap",
  /** Lets them carry on when the daily cap's day is over. */
  resumeTomorrow: "resume_spend_tomorrow",
  /** Lets them carry on when the monthly cap's month is over. */
  resumeNextMonth: "resume_spend_next_month",
} as const;

/**
 * When the day or month that holds `at` starts and ends (exclusive) in
 * `timeZone`: at midnight there, or at the first moment after it on a day
 * whose clocks skip midnight.
 */
export function spendPeriodBounds(
  period: CapPeriod,
  at: Date,
  timeZone: string,
): { readonly from: Date; readonly to: Date } {
  const today = dayIn(at, timeZone);
  const first = period === "daily" ? today : `${today.slice(0, 7)}-01`;
  const next =
    period === "daily"
      ? addDays(today, 1)
      : // The 1st and 31 days is always in the next month.
        `${addDays(first, 31).slice(0, 7)}-01`;
  const midnight = (day: string) => {
    let start = wallClockInstant(day, "00:00", timeZone);
    // Skipped, it may be put before the change, on the day before.
    while (dayIn(start, timeZone) < day) {
      start = new Date(start.getTime() + 15 * 60_000);
    }
    return start;
  };
  return { from: midnight(first), to: midnight(next) };
}

/** The most a Spend Cap may be, in any currency. */
export const maxSpendCapAmount = 1_000_000_000_000;

const amountSchema = z
  .number({ error: "A Spend Cap is an amount of money." })
  .positive({ error: "A Spend Cap must be more than 0." })
  .max(maxSpendCapAmount, { error: "That Spend Cap is too high." });

/** An amount the Owner gives a Spend Cap, in the currency they gave it in. */
export const spendAmountSchema = z.strictObject({
  amount: amountSchema,
  currency: z.enum(currencyCodes, {
    error: "Give the Spend Cap in a currency AI Office knows.",
  }),
});
export type SpendAmount = z.infer<typeof spendAmountSchema>;

/** The body of `PUT /api/floors/:floorId/spend-caps`: null for no cap. */
export const floorSpendCapsRequestSchema = z.strictObject({
  daily: spendAmountSchema.nullable(),
  monthly: spendAmountSchema.nullable(),
});
export type FloorSpendCapsRequest = z.infer<typeof floorSpendCapsRequestSchema>;

/** The body of `PUT /api/office/spend-caps`. */
export const officeSpendCapsRequestSchema = floorSpendCapsRequestSchema.extend({
  /** Whether Models with no known price may be used (FR-247). */
  unpricedModels: z.boolean(),
});
export type OfficeSpendCapsRequest = z.infer<
  typeof officeSpendCapsRequestSchema
>;

/** A Spend Cap as configuration export has it: its limit does not move. */
export const configurationSpendCapSchema = z.strictObject({
  period: z.enum(capPeriods),
  ...spendAmountSchema.shape,
  /** What it was worth in US dollars on the day it was set. */
  limitUsd: amountSchema,
});
export type ConfigurationSpendCap = z.infer<typeof configurationSpendCapSchema>;

/** What was spent in a period so far. */
export const spentSchema = z.object({
  /** The estimated cost of requests billed by use, in US dollars. */
  usd: z.number().min(0),
  /**
   * Requests billed by use whose cost is not known: their Model has no
   * price, or their answer did not say what it used (FR-247).
   */
  uncounted: z.number().int().min(0),
});
export type Spent = z.infer<typeof spentSchema>;

export const nothingSpent: Spent = { usd: 0, uncounted: 0 };

/** One Spend Cap, with what was spent against it so far (FR-249). */
export const spendCapUseSchema = z.object({
  /** The Floor it is for; null for the Office's. */
  floorId: z.string().nullable(),
  period: z.enum(capPeriods),
  /** As the Owner gave it, and what it was worth that day. */
  amount: z.number(),
  currency: z.string(),
  limitUsd: z.number(),
  setAt: z.iso.datetime({ offset: true }),
  spent: spentSchema,
  /** When its period is over, and it starts again from nothing. */
  resetsAt: z.iso.datetime({ offset: true }),
  /** How many Agents are paused at it. */
  pausedAgents: z.number().int().min(0),
});
export type SpendCapUse = z.infer<typeof spendCapUseSchema>;

/** The body of `GET /api/office/spend-caps`, and of each `PUT`'s answer. */
export const spendCapsSchema = z.object({
  /** The Office's first, then each Floor's; daily before monthly. */
  caps: z.array(spendCapUseSchema),
  /** What the whole Office spent, capped or not. */
  spent: z.object({ daily: spentSchema, monthly: spentSchema }),
  unpricedModels: z.boolean(),
  /** The Office's time zone, whose days and months they are. */
  timeZone: z.string(),
});
export type SpendCaps = z.infer<typeof spendCapsSchema>;

/** `amount` as money: `£100.00`. */
export const moneyText = (amount: number, currency: string): string =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(
    amount,
  );

/** An amount in both currencies: `£100.00 (US$125.00)`; US dollars once. */
export const moneyInBoth = (
  amount: number,
  currency: string,
  usd: number,
): string =>
  currency === "USD"
    ? moneyText(usd, "USD")
    : `${moneyText(amount, currency)} (${moneyText(usd, "USD")})`;

/**
 * A cap raised for the work that reached it, as a Token Cap is: doubled, or
 * by as much again as is spent, whichever is more, in its own currency at
 * the rate of the day it was set.
 */
export function raisedSpendCap(
  cap: { readonly amount: number; readonly limitUsd: number },
  spentUsd: number,
): { readonly amount: number; readonly limitUsd: number } {
  const usdPer = cap.limitUsd / cap.amount;
  const more = Math.max(cap.amount * 2, cap.amount + spentUsd / usdPer);
  const amount = Math.min(
    // Up to a whole hundredth, so what it says is what it is.
    Math.ceil(more * 100 - 1e-6) / 100,
    maxSpendCapAmount,
  );
  return { amount, limitUsd: Math.round(amount * usdPer * 1e8) / 1e8 };
}
