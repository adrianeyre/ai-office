import { describe, expect, it } from "vitest";

import { subscriptionPlans } from "./ai-accounts.ts";
import { historyKindRetention } from "./retention.ts";
import {
  isBilledByUse,
  moneyText,
  officeSpendCapsRequestSchema,
  raisedSpendCap,
  spendPeriodBounds,
} from "./spend-caps.ts";

const account = (
  aiProvider: string,
  accountType: string,
  endpointUrl: string | null = null,
) => ({ aiProvider, accountType, endpointUrl });

describe("AI Accounts billed by use (FR-245)", () => {
  it("are API keys, cloud platforms and compatible endpoints", () => {
    expect(isBilledByUse(account("Claude", "api_key"))).toBe(true);
    expect(isBilledByUse(account("Claude", "bedrock"))).toBe(true);
    expect(isBilledByUse(account("Claude", "vertex"))).toBe(true);
    expect(
      isBilledByUse(
        account("OpenAI-compatible", "endpoint", "https://llm.example"),
      ),
    ).toBe(true);
    expect(isBilledByUse(account("Z.ai", "api_key"))).toBe(true);
  });

  it("are never subscriptions, coding plans' keys or Ollama", () => {
    expect(isBilledByUse(account("Claude", "oauth"))).toBe(false);
    expect(isBilledByUse(account("ChatGPT", "oauth"))).toBe(false);
    expect(isBilledByUse(account("Ollama", "api_key"))).toBe(false);
    expect(isBilledByUse(account("Ollama", "endpoint"))).toBe(false);
    const plans = subscriptionPlans.filter(
      ({ endpointUrl }) => endpointUrl !== null,
    );
    expect(plans.length).toBeGreaterThan(0);
    for (const { aiProvider, endpointUrl } of plans) {
      expect(isBilledByUse(account(aiProvider, "api_key", endpointUrl))).toBe(
        false,
      );
    }
  });
});

describe("the days and months Spend Caps count over", () => {
  const bounds = (period: "daily" | "monthly", at: string, zone: string) => {
    const { from, to } = spendPeriodBounds(period, new Date(at), zone);
    return [from.toISOString(), to.toISOString()];
  };

  it("start at midnight, and on the first, in the Office's time zone", () => {
    // 01:30 on 1 July in London is still 30 June in UTC.
    expect(bounds("daily", "2026-06-30T23:30:00Z", "Europe/London")).toEqual([
      "2026-06-30T23:00:00.000Z",
      "2026-07-01T23:00:00.000Z",
    ]);
    expect(bounds("monthly", "2026-06-30T23:30:00Z", "Europe/London")).toEqual([
      "2026-06-30T23:00:00.000Z",
      "2026-07-31T23:00:00.000Z",
    ]);
    expect(bounds("monthly", "2026-12-31T14:00:00Z", "Asia/Tokyo")).toEqual([
      "2026-11-30T15:00:00.000Z",
      "2026-12-31T15:00:00.000Z",
    ]);
    expect(bounds("monthly", "2028-02-10T12:00:00Z", "UTC")).toEqual([
      "2028-02-01T00:00:00.000Z",
      "2028-03-01T00:00:00.000Z",
    ]);
  });

  it("are a day of 23 or 25 hours as the clocks change", () => {
    expect(bounds("daily", "2026-03-29T12:00:00Z", "Europe/London")).toEqual([
      "2026-03-29T00:00:00.000Z",
      "2026-03-29T23:00:00.000Z",
    ]);
    expect(bounds("daily", "2026-10-25T12:00:00Z", "Europe/London")).toEqual([
      "2026-10-24T23:00:00.000Z",
      "2026-10-26T00:00:00.000Z",
    ]);
    // March starts in winter time and ends in summer time.
    expect(bounds("monthly", "2026-03-29T12:00:00Z", "Europe/London")).toEqual([
      "2026-03-01T00:00:00.000Z",
      "2026-03-31T23:00:00.000Z",
    ]);
    // Chile's clocks skip midnight itself: the day starts at 01:00.
    expect(bounds("daily", "2026-09-06T12:00:00Z", "America/Santiago")).toEqual(
      ["2026-09-06T04:00:00.000Z", "2026-09-07T03:00:00.000Z"],
    );
  });

  it("hold every moment of a year, each day after the last", () => {
    for (const zone of ["Europe/London", "America/Santiago", "Asia/Kolkata"]) {
      for (const period of ["daily", "monthly"] as const) {
        let { from, to } = spendPeriodBounds(
          period,
          new Date("2026-01-01T12:00:00Z"),
          zone,
        );
        while (to < new Date("2027-01-01T00:00:00Z")) {
          expect(from < to).toBe(true);
          const next = spendPeriodBounds(period, to, zone);
          expect(next.from).toEqual(to);
          ({ from, to } = next);
        }
      }
    }
  }, 60_000);

  it("are never longer than requests' records are kept", () => {
    // A month of 31 days, and an hour as the clocks go back.
    expect(historyKindRetention.requests.minDays).toBeGreaterThan(31);
  });
});

describe("raising a Spend Cap", () => {
  it("doubles it at the rate of the day it was set", () => {
    expect(raisedSpendCap({ amount: 100, limitUsd: 125 }, 125.4)).toEqual({
      amount: 200.32,
      limitUsd: 250.4,
    });
    expect(raisedSpendCap({ amount: 100, limitUsd: 125 }, 125)).toEqual({
      amount: 200,
      limitUsd: 250,
    });
  });

  it("leaves a cap's worth of room when far past it", () => {
    expect(raisedSpendCap({ amount: 1, limitUsd: 1 }, 5)).toEqual({
      amount: 6,
      limitUsd: 6,
    });
  });
});

describe("setting Spend Caps", () => {
  const request = { daily: null, monthly: null, unpricedModels: false };

  it("takes an amount of money, more than nothing, or none", () => {
    expect(officeSpendCapsRequestSchema.safeParse(request).success).toBe(true);
    expect(
      officeSpendCapsRequestSchema.safeParse({
        ...request,
        monthly: { amount: 100, currency: "GBP" },
      }).success,
    ).toBe(true);
    for (const amount of [0, -1, Number.NaN, 1e15]) {
      expect(
        officeSpendCapsRequestSchema.safeParse({
          ...request,
          daily: { amount, currency: "GBP" },
        }).success,
      ).toBe(false);
    }
    expect(
      officeSpendCapsRequestSchema.safeParse({
        ...request,
        daily: { amount: 1, currency: "XXX" },
      }).success,
    ).toBe(false);
  });

  it("shows money in its own currency", () => {
    expect(moneyText(100, "GBP")).toBe("£100.00");
  });
});
