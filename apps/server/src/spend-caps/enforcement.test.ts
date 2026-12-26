import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createEventBus, memoryEventStore } from "@ai-office/events";
import {
  buildGateway,
  countingSpend,
  createAiAccounts,
  createRequestHistory,
  credentialContext,
  isUncounted,
  memoryAiAccountStore,
  memoryRequestHistoryStore,
  staticKeys,
} from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createFloors,
  createNotices,
  createSpendCaps,
  createWorkQueue,
  memoryStores,
  memoryWorkQueueStore,
} from "@ai-office/orchestrator";
import { spendCapActions } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { testEncryptor } from "../test-support.ts";

// The Capacity and forecasts PRD §5 scenario 5, "A monthly limit", as the
// server wires it: Agents and the Owner's tools call Models through the
// real AI Gateway, from an API key and a Claude subscription. At £80 of the
// Office's £100 the Owner is warned. At £100 the API key is refused, while
// the subscription carries on.

const adasKey = "aio_gk_adasownkeyforhersandboxcalls00000000000";
const ownersKey = "aio_gk_theownersowntoolskey000000000000000000";
const maxId = "00000000-0000-4000-8000-000000000001";
const claudeCode = "claude-cli/2.1.0 (external, sdk-cli)";

let upstream: Server | undefined;
let gateway: FastifyInstance | undefined;
let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stop?.();
  await gateway?.close();
  upstream?.closeAllConnections();
  await new Promise((resolve) => {
    if (upstream === undefined) {
      resolve(undefined);
    } else {
      upstream.close(resolve);
    }
  });
  stop = undefined;
  gateway = undefined;
  upstream = undefined;
});

describe("the Capacity and forecasts PRD §5 scenario 5: a monthly limit", () => {
  it("warns at £80 and refuses the API key at £100, while the subscription carries on", async () => {
    const events = createEventBus({ store: memoryEventStore() });
    const stores = memoryStores();
    const github = createFakeGitHub();
    github.installRepository("adrianeyre/web-shop");
    await createFloors({ store: stores.floors, github, events }).add(
      "adrianeyre/web-shop",
    );
    const coder = (await stores.agents.list("web-shop")).find(
      ({ role }) => role === "coder",
    );
    if (coder === undefined) {
      throw new Error("web-shop has no coder.");
    }

    // One AI Provider, answering for both accounts.
    const servedWith: ("API key" | "subscription")[] = [];
    upstream = createServer((request, response) => {
      servedWith.push(
        request.headers["x-api-key"] === undefined ? "subscription" : "API key",
      );
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            type: "message",
            model: "claude-opus-5-5",
            content: [],
            usage: { input_tokens: 300, output_tokens: 125 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) =>
      upstream?.listen(0, "127.0.0.1", resolve),
    );
    const { port } = upstream.address() as AddressInfo;
    const provider = `http://127.0.0.1:${String(port)}`;

    const accountStore = memoryAiAccountStore();
    const accounts = createAiAccounts({
      store: accountStore,
      encryptor: testEncryptor,
      events,
    });
    const console_ = await accounts.add({
      name: "Console",
      aiProvider: "Claude",
      accountType: "api_key",
      credential: "sk-ant-api03-thescenariosaccountkey-0000000000",
      endpointUrl: provider,
      priority: 1,
    });
    const record = await accountStore.get(console_.id);
    if (record === undefined) {
      throw new Error("Console was not added.");
    }
    const addSubscription = () =>
      accountStore.add({
        ...record,
        id: maxId,
        name: "Claude Max",
        accountType: "oauth",
        credential: testEncryptor.encrypt(
          "sk-ant-oat01-thescenariossubscription-00000",
          credentialContext(maxId),
        ),
        tokenExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
        priority: 2,
      });

    // Wired as the server wires it. Every request costs $25: £20.
    const requestHistory = createRequestHistory({
      store: memoryRequestHistoryStore(),
      encryptor: testEncryptor,
    });
    const notices = createNotices({ store: stores.notices, events });
    let wake = (): void => undefined;
    const spendCaps = createSpendCaps({
      store: stores.spendCaps,
      floors: stores.floors,
      notices,
      events,
      spending: () => Promise.resolve([]),
      hasPrice: (model) => model === "claude-opus-5-5",
      timeZone: () => Promise.resolve("Europe/London"),
      currency: () => Promise.resolve({ currency: "GBP", rate: 0.8 }),
      onResume: () => {
        wake();
      },
    });
    const started: number[] = [];
    const queue = createWorkQueue({
      store: memoryWorkQueueStore(stores.floors),
      agents: stores.agents,
      events,
      limit: () => Promise.resolve(3),
      execute: (work) => {
        started.push(work.issue);
        return Promise.resolve("finished");
      },
      pausedAgents: () => spendCaps.pausedAgents(),
    });
    wake = () => {
      queue.wake();
    };
    gateway = await buildGateway({
      logger: pino({ level: "silent" }),
      accounts: {
        ...accounts,
        async select(request) {
          const chosen = await accounts.select(request);
          return chosen && { ...chosen, baseUrl: provider };
        },
      },
      keys: staticKeys({
        [adasKey]: {
          kind: "agent",
          keyId: "ada-key",
          agentId: coder.id,
          floorId: "web-shop",
          name: coder.name,
          aiProvider: "Claude",
        },
        [ownersKey]: { kind: "owner_tool", keyId: "tool", name: "laptop" },
      }),
      requestLog: countingSpend(requestHistory, (request) => {
        if (request.billedByUse === true) {
          spendCaps.record({
            at: request.startedAt,
            floorId: request.floorId,
            usd: request.estimatedCostUsd ?? 0,
            uncounted: isUncounted(request) ? 1 : 0,
          });
        }
      }),
      pricing: { estimate: () => 25 },
      spendCaps,
    });
    await spendCaps.start();
    const url = await gateway.listen({ port: 0, host: "127.0.0.1" });
    await queue.start();
    stop = async () => {
      await queue.stop();
      spendCaps.stop();
    };
    await spendCaps.setOffice({
      daily: null,
      monthly: { amount: 100, currency: "GBP" },
      unpricedModels: false,
    });

    let recorded = 0;
    const call = async (key: string, userAgent = "a-script/1.0") => {
      const response = await fetch(`${url}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          authorization: `Bearer ${key}`,
          "user-agent": userAgent,
        },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 64,
          messages: [{ role: "user", content: "Work." }],
        }),
      });
      await response.arrayBuffer();
      recorded += 1;
      await vi.waitFor(async () => {
        expect(
          (await requestHistory.list({ limit: 200 })).requests,
        ).toHaveLength(recorded);
      });
      return response;
    };
    const titles = async () =>
      (await notices.open()).map(({ title }) => title).sort();

    // The Owner's tool and the Agent both count: £60, and nothing is said.
    for (const key of [ownersKey, adasKey, ownersKey]) {
      expect((await call(key)).status).toBe(200);
    }
    expect(await titles()).toEqual([]);
    // £80.
    expect((await call(adasKey)).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await titles()).toEqual([
        "Spend Cap warning: 80% of The Office's monthly Spend Cap is spent (about £80.00 of £100.00)",
      ]);
    });
    // £100: the call that reaches it is served; the next are refused.
    expect((await call(adasKey)).status).toBe(200);
    for (const key of [ownersKey, adasKey]) {
      const refused = await call(key, claudeCode);
      expect(refused.status).toBe(403);
      expect(refused.headers.get("x-ai-office-refusal")).toBe("spend_cap");
    }
    expect(servedWith).toEqual(Array.from({ length: 5 }, () => "API key"));
    await vi.waitFor(async () => {
      expect(await titles()).toHaveLength(2);
    });
    // The Agent is paused, so its work waits.
    expect(spendCaps.isPaused(coder.id)).toBe(true);
    await queue.enqueue({ floorId: "web-shop", issue: 5, stage: "needs-work" });
    await queue.idle();
    expect(started).toEqual([]);

    // A subscription carries on, uncounted and unrefused.
    await addSubscription();
    for (const key of [ownersKey, adasKey, adasKey]) {
      expect((await call(key, claudeCode)).status).toBe(200);
    }
    expect(servedWith.slice(5)).toEqual([
      "subscription",
      "subscription",
      "subscription",
    ]);
    expect((await spendCaps.view()).spent.monthly).toEqual({
      usd: 125,
      uncounted: 0,
    });
    // Each Notice was raised once.
    expect(await titles()).toHaveLength(2);

    // Raise cap: the Agent's work starts, and the API key serves again.
    const reached = (await notices.open()).find(({ title }) =>
      title.startsWith("Spend Cap reached"),
    );
    await notices.act(reached?.id ?? "", spendCapActions.raiseCap);
    await vi.waitFor(() => {
      expect(started).toEqual([5]);
    });
    expect((await call(ownersKey)).status).toBe(200);
    expect(servedWith.at(-1)).toBe("API key");
  });
});
