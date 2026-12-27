import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import { spendCapsSchema } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import type { ExchangeRates } from "../office/exchange-rates.ts";
import { signIn, testAuth } from "../test-support.ts";

// The Spend Caps API (Capacity and forecasts PRD, FR-244 to FR-249).

async function setUp() {
  const day = { gbp: 0.8 as number | undefined };
  const exchangeRates: ExchangeRates = {
    current: () =>
      Promise.resolve(
        day.gbp === undefined
          ? undefined
          : {
              rates: { USD: 1, GBP: day.gbp },
              updatedAt: new Date("2026-11-12T00:00:00.000Z"),
            },
      ),
  };
  const bus = createEventBus({ store: memoryEventStore() });
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    stores: memoryStores(),
    github,
    exchangeRates,
  });
  const owner = await signIn(server);
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  return {
    server,
    day,
    call: (
      method: "GET" | "PUT",
      payload?: object,
      url = "/api/office/spend-caps",
    ) =>
      server.inject({
        method,
        url,
        headers: owner.headers,
        ...(payload === undefined ? {} : { payload }),
      }),
    changes: async () =>
      (await bus.eventsAfter(0)).flatMap(({ event }) =>
        event.type === "config.changed" &&
        event.keys.some((key) => key.startsWith("spendCaps"))
          ? [event]
          : [],
      ),
  };
}

const gbp = (amount: number) => ({ amount, currency: "GBP" });
const floorUrl = "/api/floors/web-shop/spend-caps";

describe("the Spend Caps API", () => {
  it("answers no caps, and nothing spent, until the Owner sets one", async () => {
    const { call } = await setUp();
    const response = await call("GET");
    expect(response.statusCode).toBe(200);
    expect(spendCapsSchema.parse(response.json())).toMatchObject({
      caps: [],
      spent: {
        daily: { usd: 0, uncounted: 0 },
        monthly: { usd: 0, uncounted: 0 },
      },
      unpricedModels: false,
    });
  });

  it("sets the Office's and a Floor's, fixed at the day's rate, in config.changed events", async () => {
    const { call, day, changes } = await setUp();
    const set = await call("PUT", {
      daily: null,
      monthly: gbp(100),
      unpricedModels: true,
    });
    expect(set.statusCode).toBe(200);
    expect(spendCapsSchema.parse(set.json())).toMatchObject({
      caps: [
        {
          floorId: null,
          period: "monthly",
          amount: 100,
          currency: "GBP",
          limitUsd: 125,
        },
      ],
      unpricedModels: true,
    });
    // The pound falls: the Office's cap stays, a new one is at that rate.
    day.gbp = 1;
    const floor = await call("PUT", { daily: gbp(5), monthly: null }, floorUrl);
    expect(floor.statusCode).toBe(200);
    expect(spendCapsSchema.parse((await call("GET")).json()).caps).toEqual([
      expect.objectContaining({ floorId: null, amount: 100, limitUsd: 125 }),
      expect.objectContaining({
        floorId: "web-shop",
        period: "daily",
        amount: 5,
        limitUsd: 5,
      }),
    ]);
    expect(await changes()).toEqual([
      expect.objectContaining({
        scope: "office",
        keys: ["spendCaps.monthly", "spendCaps.unpricedModels"],
      }),
      expect.objectContaining({
        floorId: "web-shop",
        keys: ["spendCaps.daily"],
      }),
    ]);
  });

  it("refuses what is no amount, an unknown Floor, and an amount with no rate to fix it at", async () => {
    const { call, day } = await setUp();
    for (const daily of [gbp(0), gbp(-1), { amount: 5 }, "5"]) {
      expect(
        (await call("PUT", { daily, monthly: null, unpricedModels: false }))
          .statusCode,
      ).toBe(400);
      expect(
        (await call("PUT", { daily, monthly: null }, floorUrl)).statusCode,
      ).toBe(400);
    }
    expect(
      (
        await call(
          "PUT",
          { daily: gbp(5), monthly: null },
          "/api/floors/no-such-floor/spend-caps",
        )
      ).statusCode,
    ).toBe(404);
    day.gbp = undefined;
    const unknown = await call(
      "PUT",
      { daily: gbp(5), monthly: null },
      floorUrl,
    );
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({
      error: "invalid_request",
      problems: [expect.stringContaining("exchange rate")],
    });
    expect((await call("GET")).json()).toMatchObject({ caps: [] });
  });

  it("is the signed-in Owner's alone", async () => {
    const { server } = await setUp();
    for (const [method, url] of [
      ["GET", "/api/office/spend-caps"],
      ["PUT", "/api/office/spend-caps"],
      ["PUT", floorUrl],
    ] as const) {
      expect((await server.inject({ method, url })).statusCode).toBe(401);
    }
  });
});
