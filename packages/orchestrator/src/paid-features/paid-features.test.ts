import { postgresTest } from "@ai-office/db/testing";
import { memoryEventStore, createEventBus } from "@ai-office/events";
import type { PaidFeature } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import {
  createPaidFeatures,
  PaidFeatureError,
  type PaidFeaturesOptions,
} from "./paid-features.ts";
import {
  databasePaidFeatureStore,
  memoryPaidFeatureStore,
  type PaidFeatureStore,
} from "./store.ts";

// Paid Features (their PRD, FR-696 to FR-704): switches, limits, estimates
// put right later, months in the Office's time zone, and the Notices at 80%
// and 100%. Every case runs with the store in memory and in Postgres 18.

const tokens = (count: number) => ({ unit: "tokens" as const, tokens: count });
const gbp = (amount: number) => ({
  unit: "money" as const,
  amount,
  currency: "GBP" as const,
});

function setUp(store: PaidFeatureStore) {
  const clock = { now: new Date("2026-10-09T15:00:00.000Z") };
  const bus = createEventBus({ store: memoryEventStore() });
  const raised: Parameters<PaidFeaturesOptions["notices"]["raise"]>[0][] = [];
  const rate = { gbp: 1.25 as number | undefined };
  const make = () => {
    const paid = createPaidFeatures({
      store,
      notices: {
        raise: (notice) => {
          raised.push(notice);
          return Promise.resolve({} as never);
        },
      },
      events: bus,
      timeZone: () => Promise.resolve("Europe/London"),
      usdPer: (currency) => Promise.resolve(currency === "USD" ? 1 : rate.gbp),
      publicUrl: "https://office.example",
      now: () => clock.now,
    });
    for (const feature of ["telegram", "texts", "calls", "dictation"] as const)
      paid.register(feature, {
        connectionPath: () =>
          Promise.resolve(
            feature === "telegram" ? undefined : "/connections/phone",
          ),
      });
    return paid;
  };
  const paid = make();
  return {
    paid,
    make,
    clock,
    rate,
    raised,
    use: (feature: PaidFeature, count: number, at = clock.now) =>
      paid.count(feature, { at, tokens: count, usd: 0 }),
    shown: async (feature: PaidFeature) => {
      const found = (await paid.view()).features.find(
        (each) => each.feature === feature,
      );
      if (found === undefined) {
        throw new Error(`${feature} is not shown.`);
      }
      return found;
    },
    changes: async () =>
      (await bus.eventsAfter(0)).flatMap(({ event }) =>
        event.type === "config.changed" ? [event.keys] : [],
      ),
  };
}

const cases: Record<
  string,
  (setup: ReturnType<typeof setUp>) => Promise<void>
> = {
  "start off, and show only what is built": async (setup) => {
    const { paid } = setup;
    const { features } = await paid.view();
    expect(features.map(({ feature }) => feature)).toEqual([
      "telegram",
      "texts",
      "calls",
      "dictation",
    ]);
    expect(features.every(({ enabled }) => !enabled)).toBe(true);
    expect(await paid.refusal("telegram")).toMatchObject({ reason: "off" });
    await expect(
      paid.set("webhook_hooks", { enabled: true, limit: tokens(10) }),
    ).rejects.toThrow("not available");
  },

  "turn on only with a limit, in their own unit, once nothing is needed":
    async (setup) => {
      const { paid, shown, rate, changes } = setup;
      await expect(paid.set("telegram", { enabled: true })).rejects.toThrow(
        "Give Telegram a monthly limit first.",
      );
      await expect(
        paid.set("telegram", { enabled: true, limit: gbp(5) }),
      ).rejects.toBeInstanceOf(PaidFeatureError);
      await expect(
        paid.set("texts", { enabled: true, limit: tokens(5) }),
      ).rejects.toThrow("Texts and Calls are limited in money.");
      rate.gbp = undefined;
      await expect(
        paid.set("texts", { enabled: true, limit: gbp(5) }),
      ).rejects.toThrow("no exchange rate");
      rate.gbp = 1.25;

      let needs = ["Connect Twilio."];
      paid.register("texts", { needs: () => Promise.resolve(needs) });
      await expect(
        paid.set("texts", { enabled: true, limit: gbp(4) }),
      ).rejects.toThrow("Connect Twilio.");
      expect((await shown("texts")).limit).toBeNull();
      needs = [];
      await paid.set("texts", { enabled: true, limit: gbp(4) });
      // Texts and Calls share one.
      expect(await shown("calls")).toMatchObject({
        enabled: false,
        limit: { unit: "money", amount: 4, currency: "GBP", usd: 5 },
      });
      expect(await changes()).toEqual([
        ["paidFeatures.texts.enabled", "paidFeatures.texts_and_calls.limit"],
      ]);
    },

  "stop at the limit, and carry on once it is raised": async (setup) => {
    const { paid, use } = setup;
    await paid.set("telegram", { enabled: true, limit: tokens(100) });
    await use("telegram", 99);
    expect(await paid.refusal("telegram")).toBeUndefined();
    await use("telegram", 1);
    expect(await paid.refusal("telegram")).toMatchObject({ reason: "limit" });
    // Another feature's limit is its own.
    await paid.set("dictation", { enabled: true, limit: tokens(100) });
    expect(await paid.refusal("dictation")).toBeUndefined();
    await paid.set("telegram", { enabled: true, limit: tokens(200) });
    expect(await paid.refusal("telegram")).toBeUndefined();
  },

  "count an estimate first, and what it cost once that is known": async (
    setup,
  ) => {
    const { paid, shown } = setup;
    await paid.set("texts", {
      enabled: true,
      limit: { unit: "money", amount: 1, currency: "USD" },
    });
    const first = await paid.reserve("texts", 0.6);
    // It would pass the limit, so it is not sent.
    expect(await paid.reserve("texts", 0.6)).toMatchObject({
      ok: false,
      refusal: { reason: "limit" },
    });
    if (!first.ok) {
      throw new Error("The first was refused.");
    }
    await paid.settle(first.id, 0.25);
    expect((await shown("texts")).used.usd).toBeCloseTo(0.25);
    const second = await paid.reserve("texts", 0.75);
    expect(second.ok).toBe(true);
    if (second.ok) {
      await paid.release(second.id);
    }
    expect((await shown("texts")).used.usd).toBeCloseTo(0.25);
    expect(await paid.reserve("texts", undefined)).toMatchObject({
      ok: false,
      refusal: { reason: "no_price" },
    });
  },

  "never pass the limit, however many are sent at once": async (setup) => {
    const { paid, shown } = setup;
    await paid.set("texts", {
      enabled: true,
      limit: { unit: "money", amount: 1, currency: "USD" },
    });
    await paid.set("calls", { enabled: true });
    const sent = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        paid.reserve(index % 2 === 0 ? "texts" : "calls", 0.1),
      ),
    );
    expect(sent.filter(({ ok }) => ok)).toHaveLength(10);
    expect((await shown("texts")).usedOfLimit.usd).toBeCloseTo(1);
  },

  "turned off between queueing and sending, send nothing, and keep their settings":
    async (setup) => {
      const { paid, use, shown } = setup;
      await paid.set("telegram", { enabled: true, limit: tokens(500) });
      await paid.set("texts", { enabled: true, limit: gbp(4) });
      await use("telegram", 50);
      const told: unknown[] = [];
      paid.onSwitch((feature, enabled) => told.push([feature, enabled]));

      await paid.turnAllOff();
      expect(await paid.reserve("texts", 0.1)).toMatchObject({
        ok: false,
        refusal: { reason: "off" },
      });
      expect(await paid.refusal("telegram")).toMatchObject({ reason: "off" });
      expect(told).toEqual(
        expect.arrayContaining([
          ["telegram", false],
          ["texts", false],
        ]),
      );
      // On again without a limit given: it is as it was.
      await paid.set("telegram", { enabled: true });
      expect(await shown("telegram")).toMatchObject({
        enabled: true,
        limit: { unit: "tokens", tokens: 500 },
        used: { tokens: 50 },
      });
    },

  "start again on the first, in the Office's time zone, through a clock change":
    async (setup) => {
      const { paid, use, clock } = setup;
      await paid.set("telegram", { enabled: true, limit: tokens(100) });
      // October ends in winter time, having begun in summer time: the first
      // hour of October in London is still September by UTC.
      await use("telegram", 100, new Date("2026-09-30T23:30:00.000Z"));
      clock.now = new Date("2026-10-31T23:59:00.000Z");
      expect(await paid.refusal("telegram")).toMatchObject({ reason: "limit" });
      clock.now = new Date("2026-11-01T00:00:00.000Z");
      expect(await paid.refusal("telegram")).toBeUndefined();
      expect((await paid.view()).resetsAt).toBe("2026-12-01T00:00:00.000Z");
    },

  "tell the Owner at 80% and at 100%, once each a month": async (setup) => {
    const { paid, use, raised, clock } = setup;
    await paid.set("telegram", { enabled: true, limit: tokens(100) });
    await use("telegram", 79);
    expect(raised).toEqual([]);
    await use("telegram", 1);
    await use("telegram", 5);
    expect(raised.map(({ kind }) => kind)).toEqual(["info"]);
    await use("telegram", 15);
    await use("telegram", 15);
    // Started again, AI Office remembers what it said.
    await setup.make().count("telegram", {
      at: clock.now,
      tokens: 1,
      usd: 0,
    });
    expect(raised.map(({ kind }) => kind)).toEqual(["info", "action"]);
    expect(raised[1]?.title).toContain("reached the monthly limit");

    clock.now = new Date("2026-11-03T12:00:00.000Z");
    await use("telegram", 90);
    expect(raised).toHaveLength(3);
  },

  "link to the Connection of the feature that reached its limit, which is never sent it":
    async (setup) => {
      const { paid, raised } = setup;
      await paid.set("texts", {
        enabled: true,
        limit: { unit: "money", amount: 1, currency: "USD" },
      });
      await paid.reserve("texts", 1);
      expect(raised).toHaveLength(1);
      expect(raised[0]?.links?.map(({ url }) => url)).toEqual([
        "https://office.example/general-settings#paid-features",
        "https://office.example/connections/phone",
      ]);
    },
};

describe("Paid Features", () => {
  for (const [name, run] of Object.entries(cases)) {
    it(`${name}, in memory`, () => run(setUp(memoryPaidFeatureStore())));
    postgresTest(`${name}, in Postgres`, ({ database }) =>
      run(setUp(databasePaidFeatureStore(database.db))),
    );
  }
});
