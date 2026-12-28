import { dictationSchema, paidFeaturesSchema } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  dictationOffice,
  wavFile,
  type DictationOffice,
} from "./test-dictation.ts";

// The Dictation API (its PRD, FR-739 to FR-745), from the page's request to
// a fake AI Provider and back.

const offices: DictationOffice[] = [];
afterEach(async () => {
  for (const each of offices.splice(0)) {
    await each.close();
  }
});
const office = async (...options: Parameters<typeof dictationOffice>) => {
  const made = await dictationOffice(...options);
  offices.push(made);
  return made;
};
const view = async ({ call }: DictationOffice) =>
  dictationSchema.parse((await call("GET", "/api/office/dictation")).json());

describe("the Dictation settings", () => {
  it("say what is missing, until a Model is chosen and it is turned on", async () => {
    const made = await office();
    expect(await view(made)).toEqual({
      model: null,
      enabled: false,
      problems: [
        "Choose the Model that turns speech into text.",
        "Turn Dictation on under Paid Features.",
      ],
    });
    // A Paid Feature that cannot be turned on without it.
    const refused = await made.call(
      "PUT",
      "/api/office/paid-features/dictation",
      {
        enabled: true,
        limit: { unit: "money", amount: 5, currency: "USD" },
      },
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({
      problems: [expect.stringContaining("Choose the Model")],
    });

    expect((await made.turnOn()).statusCode).toBe(200);
    expect(await view(made)).toEqual({
      model: "whisper-1",
      enabled: true,
      problems: [],
    });
    const changes = (await made.events.eventsAfter(0)).filter(
      ({ event }) =>
        event.type === "config.changed" &&
        event.keys.includes("dictation.model"),
    );
    expect(changes).toHaveLength(1);
  });

  it("want a price for the Model, 0 if it costs nothing", async () => {
    const made = await office();
    await made.call("PUT", "/api/office/dictation", { model: "my-whisper" });
    expect((await view(made)).problems[0]).toContain(
      "Give my-whisper a price under Model prices",
    );
    await made.call("PUT", "/api/gateway/prices/my-whisper", {
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      audioMinute: 0,
    });
    expect((await made.turnOn("my-whisper")).statusCode).toBe(200);
    expect((await view(made)).problems).toEqual([]);
  });

  it("want a limit in money for a Model billed by the minute, which reports no tokens", async () => {
    const made = await office();
    const tokens = { unit: "tokens", tokens: 100_000 };
    await made.turnOn("whisper-1", tokens);
    expect((await view(made)).problems).toEqual([
      "whisper-1 is billed by the minute, not by tokens: set Dictation's monthly limit in money under Paid Features.",
    ]);
    const refused = await made.dictate(wavFile(2));
    expect(refused.statusCode).toBe(409);
    expect(made.asked()).toBe(0);

    // One billed by tokens may have a limit in tokens.
    await made.turnOn("openai/gpt-4o-transcribe", tokens);
    expect((await view(made)).problems).toEqual([]);
    expect((await made.dictate(wavFile(2))).statusCode).toBe(200);
  });

  it("refuse what is no Model's name", async () => {
    const { call } = await office();
    for (const bad of [{}, { model: 5 }, { model: "" }, { model: "a", x: 1 }]) {
      expect(
        (await call("PUT", "/api/office/dictation", bad)).statusCode,
        JSON.stringify(bad),
      ).toBe(400);
    }
  });
});

describe("a recording", () => {
  it("comes back as text, as the Manager's call, in the history and counted (scenario 1)", async () => {
    const made = await office();
    await made.turnOn();
    const response = await made.dictate(wavFile(60));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ text: "Fix the basket." });
    expect(made.records).toMatchObject([
      {
        endpoint: "transcriptions",
        model: "whisper-1",
        agentId: made.managerId,
        floorId: "web-shop",
        paidFeature: "dictation",
        audioSeconds: 60,
        estimatedCostUsd: 0.006,
      },
    ]);
    const { features } = paidFeaturesSchema.parse(
      (await made.call("GET", "/api/office/paid-features")).json(),
    );
    expect(
      JSON.stringify(features.find(({ feature }) => feature === "dictation")),
    ).toContain("0.006");
  });

  it("can be sent again when the Model fails (scenario 3)", async () => {
    const made = await office({
      answer: (count) =>
        count === 1
          ? Response.json(
              { error: { message: "Overloaded." } },
              { status: 503 },
            )
          : Response.json({ text: "Fix the basket." }),
    });
    await made.turnOn();
    const failed = await made.dictate(wavFile(2));
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({
      error: "dictation_failed",
      message: "Overloaded.",
    });
    expect((await made.dictate(wavFile(2))).json()).toEqual({
      text: "Fix the basket.",
    });
  });

  it("is not waited for for ever", async () => {
    const made = await office({
      answer: () => new Promise<Response>(() => undefined),
      timeoutMs: 50,
    });
    await made.turnOn();
    const response = await made.dictate(wavFile(2));
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      message: "The Model took too long to answer.",
    });
  });

  it("goes nowhere while Dictation is off, or for a Floor there is not", async () => {
    const made = await office();
    const off = await made.dictate(wavFile(2));
    expect(off.statusCode).toBe(409);
    expect(off.body).toContain("Turn Dictation on");
    await made.turnOn();
    expect((await made.dictate(wavFile(2), "no-floor")).statusCode).toBe(404);
    await made.call("PUT", "/api/office/paid-features/dictation", {
      enabled: false,
    });
    expect((await made.dictate(wavFile(2))).statusCode).toBe(409);
    expect(made.asked()).toBe(0);
  });

  it("stops at Dictation's monthly limit", async () => {
    const made = await office();
    await made.turnOn("whisper-1", {
      unit: "money",
      amount: 0.01,
      currency: "USD",
    });
    // $0.006 a minute: the second passes a cent, so the third is refused.
    expect((await made.dictate(wavFile(60))).statusCode).toBe(200);
    expect((await made.dictate(wavFile(60))).statusCode).toBe(200);
    const refused = await made.dictate(wavFile(1));
    expect(refused.statusCode).toBe(409);
    expect(made.asked()).toBe(2);
  });
});
