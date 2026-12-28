import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createPaidFeatures, memoryStores } from "@ai-office/orchestrator";
import { paidFeaturesSchema } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// The Paid Features API (their PRD, FR-696 to FR-704).

async function setUp() {
  const bus = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  const paidFeatures = createPaidFeatures({
    store: stores.paidFeatures,
    notices: { raise: () => Promise.resolve({} as never) },
    events: bus,
    timeZone: () => Promise.resolve("Europe/London"),
    usdPer: () => Promise.resolve(1),
    publicUrl: "https://office.example",
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    stores,
    paidFeatures,
  });
  paidFeatures.register("telegram", {});
  paidFeatures.register("texts", {
    needs: () => Promise.resolve(["Connect Twilio."]),
  });
  const owner = await signIn(server);
  const call = (method: "GET" | "PUT" | "POST", path = "", payload?: object) =>
    server.inject({
      method,
      url: `/api/office/paid-features${path}`,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  return { server, call };
}

const limit = { unit: "tokens", tokens: 1000 };

describe("the Paid Features API", () => {
  it("shows each built one, off, with what it still needs", async () => {
    const { call } = await setUp();
    const { features } = paidFeaturesSchema.parse((await call("GET")).json());
    const shown = Object.fromEntries(
      features.map(({ feature, enabled, needs }) => [
        feature,
        { enabled, needs },
      ]),
    );
    expect(shown).toMatchObject({
      telegram: { enabled: false, needs: [] },
      texts: { enabled: false, needs: ["Connect Twilio."] },
    });
  });

  it("turns one on with a limit, and all of them off", async () => {
    const { call } = await setUp();
    const unlimited = await call("PUT", "/telegram", { enabled: true });
    expect(unlimited.statusCode).toBe(400);
    expect(unlimited.json()).toMatchObject({
      problems: ["Give Telegram a monthly limit first."],
    });
    const on = await call("PUT", "/telegram", { enabled: true, limit });
    expect(on.statusCode).toBe(200);
    expect(
      paidFeaturesSchema
        .parse(on.json())
        .features.find(({ feature }) => feature === "telegram"),
    ).toMatchObject({ enabled: true, limit });
    const off = await call("POST", "/turn-all-off", {});
    expect(off.statusCode).toBe(200);
    expect(
      paidFeaturesSchema
        .parse(off.json())
        .features.some(({ enabled }) => enabled),
    ).toBe(false);
  });

  it("refuses one that still needs something, one it does not know, and a bad limit", async () => {
    const { call } = await setUp();
    const money = { unit: "money", amount: 5, currency: "USD" };
    expect(
      (await call("PUT", "/texts", { enabled: true, limit: money })).json(),
    ).toMatchObject({
      problems: ["Texts cannot be turned on yet. Connect Twilio."],
    });
    expect(
      (await call("PUT", "/faxes", { enabled: true, limit })).statusCode,
    ).toBe(404);
    for (const bad of [{ unit: "tokens", tokens: 0 }, { tokens: 5 }, null]) {
      expect(
        (await call("PUT", "/telegram", { enabled: true, limit: bad }))
          .statusCode,
      ).toBe(400);
    }
  });

  it("answers nobody without a session", async () => {
    const { server } = await setUp();
    for (const [method, url] of [
      ["GET", "/api/office/paid-features"],
      ["PUT", "/api/office/paid-features/telegram"],
      ["POST", "/api/office/paid-features/turn-all-off"],
    ] as const) {
      expect((await server.inject({ method, url })).statusCode).toBe(401);
    }
  });
});
