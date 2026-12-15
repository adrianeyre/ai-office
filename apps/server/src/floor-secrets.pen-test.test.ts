import {
  createCommunications,
  defaultTransports,
  memoryCommunicationsStore,
  webhookTransport,
} from "@ai-office/communications";
import {
  serveFakeWebhook,
  type FakeWebhook,
} from "@ai-office/communications/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import {
  bodyContext,
  createRequestHistory,
  memoryRequestHistoryStore,
} from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createFloors,
  createFloorSecrets,
  createNotices,
  memoryStores,
} from "@ai-office/orchestrator";
import { createRedactor } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createLogger } from "./logger.ts";
import { testEncryptor } from "./test-support.ts";

// Floor Secrets (Steering work in flight PRD, FR-194; ADR 0023): an
// Agent at a ticked Stage can read them, so a value can turn up anywhere
// it writes. Wired as `server.ts` wires it: one redactor for everything AI
// Office writes, each Floor Secret registered with it as it is added,
// changed or opened (`onSecret`), every Floor's at start. These probes
// show a value written to a log line, the Activity Feed, a Notice-bound
// message, a Connection's message and a stored Gateway body never leaves
// unredacted, nor does an old value after its secret is changed or
// deleted. A value written to a commit is the push guard's
// (`packages/orchestrator/src/floor-secrets/push-guard.pen-test.test.ts`).

/** A test database's address: no credential pattern knows its shape. */
const databaseUrl =
  "mysql+tcp://db.example.test:3306/app?sslmode=off&x=Q7mZt2Rx";
/** A provider's test key of no known shape. */
const testKey = "pk.test.4f9c2a1b7d6e";
const leak = (value: string) => `the fixture says ${value} here`;

const webhooks: FakeWebhook[] = [];
afterEach(async () => {
  await Promise.all(webhooks.splice(0).map((server) => server.close()));
});

async function office() {
  const redactor = createRedactor();
  const lines: string[] = [];
  const logger = createLogger({
    level: "debug",
    secrets: [],
    redactor,
    destination: { write: (line) => lines.push(line) },
  });
  const eventStore = memoryEventStore();
  const bus = createEventBus({ store: eventStore, redactor });
  const stores = memoryStores();
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  await createFloors({ store: stores.floors, github, events: bus }).add(
    "adrianeyre/web-shop",
  );
  const floorSecrets = createFloorSecrets({
    store: stores.floorSecrets,
    floors: stores.floors,
    encryptor: testEncryptor,
    events: bus,
    onSecret: (value) => {
      redactor.register(value);
    },
  });
  const notices = createNotices({
    store: stores.notices,
    events: bus,
    redactor,
  });
  return {
    redactor,
    lines,
    logger,
    bus,
    eventStore,
    stores,
    floorSecrets,
    notices,
  };
}

describe("Floor Secrets never leave unredacted (FR-194)", () => {
  it("a value written to a log line, the Activity Feed or a Notice-bound message is redacted, as are old values once changed or deleted", async () => {
    const { lines, logger, bus, eventStore, floorSecrets, notices } =
      await office();
    await floorSecrets.add("web-shop", {
      name: "TEST_DATABASE_URL",
      value: databaseUrl,
      stages: ["work", "qa"],
    });
    await floorSecrets.add("web-shop", {
      name: "PROVIDER_TEST_KEY",
      value: testKey,
      stages: ["work"],
    });
    // The first value is replaced, and the second secret deleted: both
    // old values stay redacted.
    await floorSecrets.update("web-shop", "TEST_DATABASE_URL", {
      value: `${databaseUrl}-rotated`,
    });
    await floorSecrets.remove("web-shop", "PROVIDER_TEST_KEY");
    for (const value of [databaseUrl, testKey, `${databaseUrl}-rotated`]) {
      logger.warn(
        { err: new Error(leak(value)), detail: { output: leak(value) } },
        `The coder's test failed: ${leak(value)}`,
      );
      // An Agent's report, as the flows raise it.
      await notices.raise({
        kind: "action",
        title: `Agent blocked: ${leak(value)}`,
        floorId: "web-shop",
      });
      await bus.publish({
        type: "sandbox.text",
        version: 1,
        floorId: "web-shop",
        agentId: "ada",
        issue: 1,
        sandboxId: "sbx-1",
        text: leak(value),
      });
    }
    const written = [
      ...lines,
      JSON.stringify(eventStore.events),
      JSON.stringify(await notices.open()),
    ].join("\n");
    expect(written).toContain("[REDACTED]");
    expect(written).not.toContain(databaseUrl);
    expect(written).not.toContain(testKey);
    // Nor did any config.changed carry one.
    expect(written).toContain("config.changed");
  });

  it("a secret saved before AI Office started is redacted once it starts and reads every Floor's", async () => {
    const before = await office();
    await before.floorSecrets.add("web-shop", {
      name: "TEST_DATABASE_URL",
      value: databaseUrl,
      stages: ["work"],
    });
    // A new process: its own redactor, the same stores.
    const redactor = createRedactor();
    const restarted = createFloorSecrets({
      store: before.stores.floorSecrets,
      floors: before.stores.floors,
      encryptor: testEncryptor,
      events: before.bus,
      onSecret: (value) => {
        redactor.register(value);
      },
    });
    expect(redactor.redactText(leak(databaseUrl))).toContain(databaseUrl);
    await restarted.allValues();
    expect(redactor.redactText(leak(databaseUrl))).toBe(leak("[REDACTED]"));
  });

  it("a value in a Gateway request is redacted in the bodies stored, sealed", async () => {
    const { redactor, floorSecrets } = await office();
    await floorSecrets.add("web-shop", {
      name: "PROVIDER_TEST_KEY",
      value: testKey,
      stages: ["work"],
    });
    const store = memoryRequestHistoryStore();
    const history = createRequestHistory({
      store,
      encryptor: testEncryptor,
      redactor,
    });
    await history.record({
      startedAt: new Date(),
      account: "Team endpoint",
      accountId: null,
      gatewayKeyId: "ada-key",
      agentId: "ada",
      floorId: "web-shop",
      ownerTool: null,
      issue: 1,
      pullRequest: null,
      endpoint: "messages",
      model: "claude-haiku-5-5",
      streamed: false,
      status: 200,
      latencyMs: 3,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      upstreamRequestId: null,
      estimatedCostUsd: null,
      timeToFirstByteMs: null,
      requestHeaders: {},
      responseHeaders: {},
      bodies: {
        request: leak(testKey),
        response: leak(testKey),
        truncated: false,
      },
    });
    const [listed] = (await history.list({ limit: 10 })).requests;
    const id = listed?.id ?? 0;
    const sealed = store.bodies.get(id);
    const opened = [
      testEncryptor.decrypt(sealed?.request ?? "", bodyContext(id, "request")),
      testEncryptor.decrypt(
        sealed?.response ?? "",
        bodyContext(id, "response"),
      ),
    ];
    expect(opened).toEqual([leak("[REDACTED]"), leak("[REDACTED]")]);
    expect(JSON.stringify(await history.get(id))).not.toContain(testKey);
  });

  it("a value in what a Connection is sent is redacted", async () => {
    const { redactor, bus, floorSecrets } = await office();
    await floorSecrets.add("web-shop", {
      name: "TEST_DATABASE_URL",
      value: databaseUrl,
      stages: ["qa"],
    });
    const webhook = await serveFakeWebhook();
    webhooks.push(webhook);
    const communications = createCommunications({
      store: memoryCommunicationsStore(),
      events: bus,
      encryptor: testEncryptor,
      transports: {
        ...defaultTransports(),
        webhook: webhookTransport({ timeoutMs: 2000 }),
      },
      publicUrl: "https://office.example.com",
      floorName: () => Promise.resolve("Web shop"),
      // The Notice as a store that did not redact it would give it.
      notice: (id) =>
        Promise.resolve({
          id,
          kind: "action" as const,
          title: `QA blocked: ${leak(databaseUrl)}`,
          floorId: "web-shop",
          issue: null,
          pullRequest: null,
          ciRunUrl: null,
          links: [],
        }),
      raiseNotice: () => Promise.resolve({ id: "n-failing" }),
      defaultModels: () => Promise.resolve({ Claude: "claude-opus-5-5" }),
      agentName: () => "Grace",
      redactor,
    });
    await communications.add({
      type: "webhook",
      name: "Team chat",
      credentials: { url: webhook.url },
    });
    await bus.publish({
      type: "notice.raised",
      version: 1,
      noticeId: "n-1",
      kind: "action",
      title: `QA blocked: ${leak(databaseUrl)}`,
      floorId: "web-shop",
    });
    await communications.takeIn();
    await communications.takeIn();
    expect(await communications.deliverDue()).toBe(1);
    const sent = JSON.stringify(webhook.received.map(({ body }) => body));
    expect(sent).toContain("[REDACTED]");
    expect(sent).not.toContain(databaseUrl);
  });
});
