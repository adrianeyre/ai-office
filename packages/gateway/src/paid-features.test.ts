import type { PaidFeature } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { GatewayOptions } from "./gateway.ts";
import { staticKeys } from "./keys/keys.ts";
import { memoryRequestLog } from "./request-log.ts";
import { startFakeUpstream, startGateway } from "./test-support.ts";
import { createAgentWork } from "./work.ts";

// Paid Features at the Gateway (their PRD, FR-698 to FR-700): a call made
// for one is asked about just before it goes, whoever makes it, and counted
// before the feature's next one. Token Caps apply to it as well.

const key = "aio_gk_adasownkeyforherpaidfeaturecalls0000000";
const keys = staticKeys({
  [key]: {
    kind: "agent",
    keyId: "ada-key",
    agentId: "ada",
    floorId: "web-shop",
    name: "Ada",
    aiProvider: "Claude",
  },
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

async function setUp(
  options: { capCheck?: NonNullable<GatewayOptions["capCheck"]> } = {},
) {
  const upstream = await startFakeUpstream((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text: "Hello." }],
        stop_reason: "end_turn",
        usage: { input_tokens: 30, output_tokens: 20 },
      }),
    );
  });
  closers.push(() => upstream.close());
  const state = { on: true, limit: Infinity, unread: false };
  const counted: { feature: PaidFeature; tokens: number }[] = [];
  const work = createAgentWork();
  const requestLog = memoryRequestLog();
  const gateway = await startGateway({
    upstream,
    keys,
    work,
    requestLog,
    ...(options.capCheck === undefined ? {} : { capCheck: options.capCheck }),
    paidFeatures: {
      refusal: () => {
        if (state.unread) {
          return Promise.reject(new Error("The database is away."));
        }
        const used = counted.reduce((sum, { tokens }) => sum + tokens, 0);
        return Promise.resolve(
          !state.on
            ? { message: "Telegram is off." }
            : used >= state.limit
              ? { message: "Telegram would pass the monthly limit." }
              : undefined,
        );
      },
      count: async (feature, { tokens }) => {
        // As slow as a database.
        await new Promise((resolve) => setTimeout(resolve, 5));
        counted.push({ feature, tokens });
      },
    },
  });
  closers.push(() => gateway.close());
  const call = async (paidFeature?: PaidFeature) => {
    const opened = work.open("ada", {
      ...(paidFeature === undefined ? {} : { paidFeature }),
    });
    try {
      const response = await fetch(`${gateway.url}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          authorization: `Bearer ${key}`,
          "x-ai-office-work": opened.token,
        },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          max_tokens: 16,
          messages: [{ role: "user", content: "Hi" }],
        }),
      });
      return {
        status: response.status,
        refusal: response.headers.get("x-ai-office-refusal"),
        text: await response.text(),
      };
    } finally {
      opened.close();
    }
  };
  return { state, counted, upstream, call, records: requestLog.records };
}

describe("Paid Features at the Gateway", () => {
  it("serve and count a call made for one that is on", async () => {
    const { call, counted, records } = await setUp();
    expect((await call("telegram")).status).toBe(200);
    await expect
      .poll(() => counted)
      .toEqual([{ feature: "telegram", tokens: 50 }]);
    expect(records[0]).toMatchObject({ paidFeature: "telegram" });
  });

  it("send nothing on for one that is off, while other work goes on", async () => {
    const { call, state, upstream, counted } = await setUp();
    state.on = false;
    const refused = await call("telegram");
    expect(refused).toMatchObject({ status: 403, refusal: "paid_feature" });
    expect(refused.text).toContain("Telegram is off.");
    expect(upstream.received).toEqual([]);
    expect((await call()).status).toBe(200);
    expect(counted.filter(({ tokens }) => tokens > 0)).toEqual([]);
  });

  it("stop within one call of the limit, however many are made at once", async () => {
    const { call, state, upstream } = await setUp();
    state.limit = 100;
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => call("telegram")),
    );
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(2);
    expect(upstream.received).toHaveLength(2);
  });

  it("are refused while their switch cannot be read", async () => {
    const { call, state, upstream } = await setUp();
    state.unread = true;
    expect((await call("telegram")).status).toBe(503);
    expect(upstream.received).toEqual([]);
  });

  it("stop at a Token Cap too, when that is the lower one", async () => {
    const { call, upstream } = await setUp({
      capCheck: () => Promise.resolve({ message: "Ada is at a Token Cap." }),
    });
    const refused = await call("telegram");
    expect(refused.status).toBe(403);
    expect(refused.text).toContain("Ada is at a Token Cap.");
    expect(upstream.received).toEqual([]);
  });
});
