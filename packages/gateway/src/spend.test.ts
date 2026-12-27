import type { ServerResponse } from "node:http";

import { createEventBus, memoryEventStore } from "@ai-office/events";
import type { AddAiAccountRequest } from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAiAccounts, type AiAccounts } from "./accounts/accounts.ts";
import { startFakeOAuthServer } from "./accounts/fake-oauth.ts";
import { memoryAiAccountStore } from "./accounts/store.ts";
import { createCombos } from "./combos/combos.ts";
import { memoryComboStore } from "./combos/store.ts";
import { staticKeys } from "./keys/keys.ts";
import { memoryRequestLog } from "./request-log.ts";
import { countingSpend, type GatewaySpendCaps } from "./spend.ts";
import {
  gatewayKey,
  startFakeUpstream,
  startGateway,
  testCaller,
} from "./test-support.ts";

// Spend Caps at the Gateway (Capacity and forecasts PRD, FR-245 to FR-247):
// at one, a subscription serves where it can, and otherwise the request is
// refused in the format it came in. Subscriptions are never counted and
// never refused, and requests already running finish.

const agentKey = "aio_gk_adasownkeyforhersandboxcalls00000000000";
const receptionKey = "aio_gk_thecommunicationsagentsdigestkey000000000";
const keys = staticKeys({
  [gatewayKey]: testCaller,
  [agentKey]: {
    kind: "agent",
    keyId: "ada-key",
    agentId: "ada",
    floorId: "web-shop",
    name: "Ada",
    aiProvider: "Claude",
  },
  [receptionKey]: {
    kind: "communications",
    keyId: "communications-key",
    name: "Reception",
  },
});

const reachedMessage =
  "The Office's daily Spend Cap ($10.00) is reached, so AI Accounts billed by use serve nothing more.";
const unpricedMessage = "AI Office knows no price for this Model: add one.";
const claudeCode = { "user-agent": "claude-cli/2.1.0 (external, cli)" };
const haiku = {
  model: "claude-haiku-5-5",
  max_tokens: 16,
  messages: [{ role: "user", content: "Hi" }],
};

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

const message = (response: ServerResponse) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: "Hello." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 3, output_tokens: 4 },
    }),
  );
};

/** An office whose use-billed requests cost $1 each, capped at `limitUsd`. */
async function office() {
  const bus = createEventBus({ store: memoryEventStore() });
  const oauth = await startFakeOAuthServer();
  closers.push(() => oauth.close());
  const store = memoryAiAccountStore();
  let id = 0;
  const newId = () =>
    `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`;
  const combos = createCombos({
    store: memoryComboStore(),
    accounts: store,
    events: bus,
    settings: () => ({ enabled: true }),
    newId,
  });
  const accounts = createAiAccounts({
    store,
    encryptor: encryptorFromKey(Buffer.alloc(32, 12)),
    events: bus,
    oauth: oauth.provider,
    newId,
    combos,
  });
  const state: {
    limitUsd: number | undefined;
    spentUsd: number;
    unpriced: Set<string>;
    allowUnpriced: boolean;
    unread: boolean;
    answer: (response: ServerResponse) => void | Promise<void>;
  } = {
    limitUsd: undefined,
    spentUsd: 0,
    /** Models with no price are refused while a cap applies. */
    unpriced: new Set(),
    allowUnpriced: false,
    /** Whether Spend Caps cannot be read. */
    unread: false,
    /** How an AI Provider answers. */
    answer: message,
  };
  const asked: (string | null)[] = [];
  const paused: unknown[] = [];
  const spendCaps: GatewaySpendCaps = {
    gate(floorId) {
      asked.push(floorId);
      const { limitUsd } = state;
      if (state.unread) {
        return () => ({ kind: "unread", message: "Not checked." });
      }
      return limitUsd === undefined
        ? undefined
        : (model) =>
            state.spentUsd >= limitUsd
              ? { kind: "reached", message: reachedMessage }
              : model !== null &&
                  state.unpriced.has(model) &&
                  !state.allowUnpriced
                ? { kind: "unpriced", message: unpricedMessage }
                : undefined;
    },
    refused(subject) {
      paused.push(subject);
      return Promise.resolve();
    },
  };
  const upstream = await startFakeUpstream((_request, response) =>
    state.answer(response),
  );
  closers.push(() => upstream.close());
  // The fake AI Provider stands in for every account's.
  const throughFake: AiAccounts = {
    ...accounts,
    async select(request) {
      const chosen = await accounts.select(request);
      return chosen && { ...chosen, baseUrl: upstream.url };
    },
  };
  const requestLog = memoryRequestLog();
  const gateway = await startGateway({
    accounts: throughFake,
    keys,
    spendCaps,
    requestLog: countingSpend(requestLog, (request) => {
      if (request.billedByUse === true && request.status < 400) {
        state.spentUsd += 1;
      }
    }),
    sleep: () => Promise.resolve(),
  });
  closers.push(() => gateway.close());
  const add = (
    name: string,
    more: Partial<AddAiAccountRequest> & { priority?: number } = {},
  ) =>
    accounts.add({
      name,
      aiProvider: "Claude",
      accountType: "api_key",
      credential: `sk-ant-api03-${name.toLowerCase()}-spendcaps-0123456789`,
      ...more,
    } as AddAiAccountRequest);
  return {
    accounts,
    combos,
    state,
    asked,
    paused,
    upstream,
    records: requestLog.records,
    add,
    /** Adds a Claude subscription through its login. */
    async subscribe(name = "Claude Max") {
      const login = await accounts.startLogin({
        name,
        aiProvider: "Claude",
        acceptedTerms: true,
      });
      const pasted = await oauth.signIn(login.authorizeUrl);
      return (await accounts.completeLogin(login.loginId, pasted)).account;
    },
    call: async (
      key: string,
      body: unknown = haiku,
      headers: Record<string, string> = {},
      path = "/v1/messages",
    ) => {
      const response = await fetch(`${gateway.url}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          authorization: `Bearer ${key}`,
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        refusal: response.headers.get("x-ai-office-refusal"),
        body: (await response.json()) as {
          type?: string;
          error?: { type?: string; message?: string };
        },
      };
    },
  };
}

const servedBy = (setup: Awaited<ReturnType<typeof office>>) =>
  setup.records.map(({ account }) => account);

describe("Spend Caps at the Gateway", () => {
  it.each([
    ["/v1/messages", haiku, "anthropic"],
    ["/v1/messages/count_tokens", haiku, "anthropic"],
    ["/v1/chat/completions", haiku, "openai"],
    ["/v1/responses", { model: haiku.model, input: "Hi" }, "openai"],
    ["/v1/responses/compact", { model: haiku.model, input: "Hi" }, "openai"],
  ] as const)(
    "refuses a request to %s at a cap, in its own format, sending nothing on",
    async (path, body, format) => {
      const setup = await office();
      await setup.add("Console");
      setup.state.limitUsd = 10;
      setup.state.spentUsd = 10;

      const response = await setup.call(agentKey, body, {}, path);
      expect(response.status).toBe(403);
      expect(response.refusal).toBe("spend_cap");
      expect(response.body.error?.message).toBe(reachedMessage);
      expect(response.body.error?.type).toBe("permission_error");
      expect(response.body.type).toBe(
        format === "anthropic" ? "error" : undefined,
      );
      expect(setup.upstream.received).toEqual([]);
      // The Agent is paused; its refused call is recorded, and counts nothing.
      expect(setup.paused).toEqual([
        { floorId: "web-shop", agentId: "ada", issue: undefined },
      ]);
      await vi.waitFor(() => {
        expect(setup.records).toEqual([
          expect.objectContaining({
            agentId: "ada",
            status: 403,
            account: null,
            billedByUse: false,
          }),
        ]);
      });
    },
  );

  it("refuses the Decision Model's typed questions at a cap too", async () => {
    const setup = await office();
    await setup.add("OpenRouter", { aiProvider: "OpenRouter" });
    setup.state.limitUsd = 10;
    setup.state.spentUsd = 10;
    const response = await setup.call(
      agentKey,
      { model: "tinyhumansai/jev-1.0", input: "Hi" },
      {},
      "/v1/systemone",
    );
    expect(response).toMatchObject({ status: 403, refusal: "spend_cap" });
    expect(setup.upstream.received).toEqual([]);
  });

  it("serves from a subscription at a cap, though an API key comes first, and never counts or refuses one", async () => {
    const setup = await office();
    await setup.add("Console");
    await setup.subscribe();
    setup.state.limitUsd = 1;

    const statuses: number[] = [];
    for (let call = 0; call < 4; call += 1) {
      statuses.push((await setup.call(agentKey, haiku, claudeCode)).status);
      await vi.waitFor(() => {
        expect(setup.records).toHaveLength(call + 1);
      });
    }
    expect(statuses).toEqual([200, 200, 200, 200]);
    expect(
      setup.records.map(({ account, billedByUse }) => [account, billedByUse]),
    ).toEqual([
      ["Console", true],
      ["Claude Max", false],
      ["Claude Max", false],
      ["Claude Max", false],
    ]);
    expect(setup.state.spentUsd).toBe(1);
    expect(setup.paused).toEqual([]);

    // Another tool's request is not one the subscription may serve.
    expect(await setup.call(agentKey)).toMatchObject({
      status: 403,
      refusal: "spend_cap",
    });
  });

  it("refuses at a cap while the only subscription is held back, and serves once it can again", async () => {
    const setup = await office();
    await setup.add("Console");
    const max = await setup.subscribe();
    setup.state.limitUsd = 1;
    setup.state.spentUsd = 1;
    const opened = await setup.accounts.select({ agentTool: "Claude Code" });
    if (opened?.name !== "Console") {
      throw new Error("Console comes first.");
    }
    await setup.accounts.report(
      { ...opened, id: max.id, name: max.name },
      {
        kind: "rate_limited",
        until: new Date(Date.now() + 1000),
      },
    );
    expect(await setup.call(agentKey, haiku, claudeCode)).toMatchObject({
      status: 403,
      refusal: "spend_cap",
    });
    await vi.waitFor(
      async () => {
        expect((await setup.call(agentKey, haiku, claudeCode)).status).toBe(
          200,
        );
      },
      { timeout: 5000 },
    );
  });

  it("refuses a request forced to an account billed by use at a cap, but not one forced to a subscription", async () => {
    const setup = await office();
    await setup.add("Console");
    await setup.subscribe();
    setup.state.limitUsd = 1;
    setup.state.spentUsd = 1;
    const forced = (account: string) =>
      setup.call(gatewayKey, haiku, {
        ...claudeCode,
        "x-ai-office-account": account,
      });
    expect(await forced("Console")).toMatchObject({
      status: 403,
      refusal: "spend_cap",
    });
    expect((await forced("Claude Max")).status).toBe(200);
  });

  it("skips a Combo's slots billed by use at a cap", async () => {
    const setup = await office();
    const console_ = await setup.add("Console");
    const max = await setup.subscribe();
    await setup.combos.add({
      name: "Haiku chain",
      modelFamilies: ["claude-haiku"],
      slots: [
        { aiAccountId: console_.id, model: "claude-opus-5-5" },
        { aiAccountId: max.id, model: "claude-sonnet-5-5" },
      ],
      enabled: true,
    });
    setup.state.limitUsd = 1;
    setup.state.spentUsd = 1;
    expect((await setup.call(agentKey, haiku, claudeCode)).status).toBe(200);
    await vi.waitFor(() => {
      expect(setup.records).toEqual([
        expect.objectContaining({
          account: "Claude Max",
          model: "claude-sonnet-5-5",
        }),
      ]);
    });
    // Any other tool has only the first slot.
    expect(await setup.call(agentKey)).toMatchObject({
      status: 403,
      refusal: "spend_cap",
    });
  });

  it("refuses a Model with no known price on an account billed by use while a cap applies, unless the Owner allows it", async () => {
    const setup = await office();
    await setup.add("Console");
    setup.state.unpriced.add("claude-haiku-5-5");
    // No cap applies: it is served.
    expect((await setup.call(agentKey)).status).toBe(200);

    setup.state.limitUsd = 100;
    const refused = await setup.call(agentKey);
    expect(refused).toMatchObject({ status: 403, refusal: "spend_cap" });
    expect(refused.body.error?.message).toBe(unpricedMessage);
    // Nothing is spent up, so nobody is paused.
    expect(setup.paused).toEqual([]);

    setup.state.allowUnpriced = true;
    expect((await setup.call(agentKey)).status).toBe(200);
    setup.state.allowUnpriced = false;

    // A subscription costs nothing by use, so it needs no price.
    await setup.subscribe();
    expect((await setup.call(agentKey, haiku, claudeCode)).status).toBe(200);
    await vi.waitFor(() => {
      expect(servedBy(setup).at(-1)).toBe("Claude Max");
    });
  });

  it("serves only from subscriptions while Spend Caps cannot be read, refusing the rest with a 503 and pausing nobody", async () => {
    const setup = await office();
    await setup.add("Console");
    setup.state.unread = true;
    expect(await setup.call(agentKey)).toMatchObject({
      status: 503,
      refusal: null,
      body: { error: { message: "Not checked." } },
    });
    expect(setup.paused).toEqual([]);
    await setup.subscribe();
    expect((await setup.call(agentKey, haiku, claudeCode)).status).toBe(200);
  });

  it("asks for an Agent's Floor, and for the Office alone for the Owner's tools and the Communications Agent, pausing neither", async () => {
    const setup = await office();
    await setup.add("Console");
    setup.state.limitUsd = 1;
    setup.state.spentUsd = 1;
    for (const key of [agentKey, gatewayKey, receptionKey]) {
      expect(await setup.call(key)).toMatchObject({
        status: 403,
        refusal: "spend_cap",
      });
    }
    expect(setup.asked).toEqual(["web-shop", null, null]);
    expect(setup.paused).toHaveLength(1);
  });

  it("finishes requests already running, and passes a cap by no more than those", async () => {
    const setup = await office();
    await setup.add("Console");
    setup.state.limitUsd = 10;
    setup.state.spentUsd = 9;
    const waiting: ServerResponse[] = [];
    setup.state.answer = (response) => {
      waiting.push(response);
    };
    // Many at once, by the Owner's tools, a dollar below the cap.
    const running = Array.from({ length: 8 }, () => setup.call(gatewayKey));
    await vi.waitFor(() => {
      expect(waiting).toHaveLength(8);
    });
    // The first to finish reaches it.
    const [first, ...others] = waiting;
    if (first === undefined) {
      throw new Error("None was sent.");
    }
    message(first);
    await vi.waitFor(() => {
      expect(setup.state.spentUsd).toBe(10);
    });
    // No more are let through, though 7 still run.
    const late = await Promise.all(
      Array.from({ length: 5 }, () => setup.call(gatewayKey)),
    );
    expect(late.map(({ status }) => status)).toEqual([403, 403, 403, 403, 403]);
    expect(waiting).toHaveLength(8);
    others.forEach(message);
    expect((await Promise.all(running)).map(({ status }) => status)).toEqual(
      Array.from({ length: 8 }, () => 200),
    );
    await vi.waitFor(() => {
      expect(setup.state.spentUsd).toBe(17);
    });
    expect(setup.upstream.received).toHaveLength(8);
  });
});

describe("countingSpend", () => {
  it("counts a request before it is stored, and though storing it fails", async () => {
    const counted: unknown[] = [];
    const log = countingSpend(
      { record: () => Promise.reject(new Error("The database is down.")) },
      (request) => counted.push(request.account),
    );
    const stored = log.record({ account: "Console" } as never);
    expect(counted).toEqual(["Console"]);
    await expect(stored).rejects.toThrow("The database is down.");
  });
});
