import { createHmac } from "node:crypto";
import { connect, type AddressInfo } from "node:net";

import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createHookWebhooks,
  memoryStores,
  type ModelClient,
  type ModelRequest,
} from "@ai-office/orchestrator";
import {
  hookListSchema,
  maxHookWebhookBytes,
  savedHookWebhookSchema,
} from "@ai-office/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { probedApp, type ProbedApp } from "../pen-test-support.ts";
import { signIn, type SignedIn } from "../test-support.ts";
import {
  hookWebhookRequestLimits,
  registerHookWebhookRoutes,
} from "./webhook-routes.ts";

// Anyone against `POST /api/hooks/<address>` (Webhook Hooks PRD, FR-748 to
// FR-752 and FR-755, §7; ADR 0044), on the real app. It needs no session, so
// all that is proved is what a signature proves. Every secret is a fake.
// What a believed body can do is probed in the orchestrator's
// `hooks/webhooks.pen-test.test.ts`.

const secret = "fake-webhook-hook-secret-0123456789";
const hooksUrl = "/api/floors/web-shop/hooks";

let current: ProbedApp | undefined;
afterEach(async () => {
  await current?.server.close();
  current = undefined;
});

async function setUp() {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const stores = memoryStores();
  const calls: ModelRequest[] = [];
  const models: ModelClient = {
    complete(request) {
      calls.push(request);
      return Promise.resolve({
        text: "The disk was full.",
        stopReason: "end_turn",
      });
    },
    stream: () => Promise.reject(new Error("Hooks do not stream.")),
  };
  const probed = await probedApp({
    stores,
    github,
    models,
    publicUrl: "http://localhost:3045",
  });
  current = probed;
  const { server } = probed;
  const owner: SignedIn = await signIn(server);
  const send = (method: "GET" | "POST" | "PUT", url: string, body?: object) =>
    server.inject({
      method,
      url,
      headers: owner.headers,
      ...(body === undefined ? {} : { payload: body }),
    });
  await send("POST", "/api/floors", { repository: "adrianeyre/web-shop" });
  const now = new Date();
  await stores.skills.add({
    id: "skill-1",
    name: "explain-failure",
    description: "Explains why a job failed.",
    source: "editor",
    origin: null,
    files: [
      {
        path: "SKILL.md",
        content:
          "---\nname: explain-failure\ndescription: Explains.\n---\n\nSay why.\n",
      },
    ],
    digest: "a".repeat(64),
    enabled: true,
    reviewedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  const turn = (enabled: boolean) =>
    stores.paidFeatures.putFeature(
      { feature: "webhook_hooks", enabled, importedOn: false },
      now,
    );
  await turn(true);
  await stores.paidFeatures.putLimit(
    {
      group: "webhook_hooks",
      tokens: 1_000_000,
      amount: null,
      currency: null,
      usd: null,
      warnedMonth: null,
      warnedPercent: 0,
    },
    now,
  );
  const input = {
    name: "Nightly job",
    trigger: "webhook",
    role: "reviewer",
    skillName: "explain-failure",
  };
  const added = hookListSchema.parse(
    (await send("POST", hooksUrl, input)).json(),
  );
  const id = String(added.hooks[0]?.id);
  const saved = await send("PUT", `${hooksUrl}/${id}/webhook`, {
    header: "X-Nightly-Signature",
    secret: { from: "owner", value: secret },
  });
  expect(saved.headers["cache-control"]).toBe("no-store");
  const webhook = savedHookWebhookSchema.parse(saved.json()).hooks.hooks[0]
    ?.webhook;
  const path = new URL(webhook?.url ?? "").pathname;
  const post = (
    options: {
      path?: string;
      body?: string | Buffer;
      headers?: Record<string, string | string[]>;
      from?: string;
    } = {},
  ) => {
    const body = options.body ?? '{"job":"nightly"}';
    return server.inject({
      method: "POST",
      url: options.path ?? path,
      headers: {
        "content-type": "application/json",
        ...(options.headers ?? {
          "x-nightly-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        }),
      },
      payload: body,
      ...(options.from === undefined ? {} : { remoteAddress: options.from }),
    });
  };
  return {
    ...probed,
    owner,
    send,
    post,
    path,
    calls,
    turn,
    input,
    hookUrl: `${hooksUrl}/${id}`,
    card: async () =>
      hookListSchema.parse((await send("GET", hooksUrl)).json()).hooks[0],
  };
}

const guessed = `/api/hooks/${"A".repeat(43)}`;

describe("a webhook posted to a Hook's address", () => {
  it("rightly signed is answered 202 with nothing of the run, and starts it", async () => {
    const { post, calls, card } = await setUp();
    const answer = await post();
    expect(answer.statusCode).toBe(202);
    expect(answer.json()).toEqual({ accepted: true });
    await expect.poll(() => calls.length).toBe(1);
    // Sent again, it is answered alike and starts nothing.
    const again = await post();
    expect([again.statusCode, again.body]).toEqual([202, answer.body]);
    expect((await card())?.runs).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("unsigned, wrongly signed, signed twice, altered or in another header is refused", async () => {
    const { post, calls, card } = await setUp();
    const body = '{"job":"nightly"}';
    const right = createHmac("sha256", secret).update(body).digest("hex");
    const attempts = [
      {},
      { "x-nightly-signature": "" },
      { "x-nightly-signature": "0".repeat(64) },
      { "x-nightly-signature": [right, right] },
      { "x-hub-signature-256": `sha256=${right}` },
      { authorization: `Bearer ${secret}` },
    ];
    for (const headers of attempts) {
      expect((await post({ headers })).statusCode).toBe(401);
    }
    const altered = await post({
      body: '{"job":"weekly"}',
      headers: { "x-nightly-signature": right },
    });
    expect(altered.statusCode).toBe(401);
    expect(calls).toEqual([]);
    await expect
      .poll(async () => (await card())?.webhook?.lastRefusedReason)
      .toBe("Its signature did not match the secret.");
  });

  it("is checked before its body is read as anything: broken JSON unsigned is only unsigned", async () => {
    const { post } = await setUp();
    for (const body of ["{", '{"__proto__":{"a":1}}', Buffer.from([0xff])]) {
      expect((await post({ body, headers: {} })).statusCode).toBe(401);
    }
    // Rightly signed, broken JSON is text all the same, and bytes are not.
    expect((await post({ body: "{" })).statusCode).toBe(202);
    expect((await post({ body: Buffer.from([0xff]) })).statusCode).toBe(400);
  });

  it("to an unknown address, an off Hook, or while Webhook Hooks are off is answered alike", async () => {
    const { post, send, hookUrl, input, turn, calls } = await setUp();
    const seen = async (options: Parameters<typeof post>[0] = {}) => {
      const { statusCode, body, headers } = await post(options);
      return { statusCode, body, names: Object.keys(headers).sort() };
    };
    const unknown = await seen({ path: guessed });
    expect(unknown.statusCode).toBe(404);
    await turn(false);
    expect(await seen()).toEqual(unknown);
    expect(await seen({ headers: {} })).toEqual(unknown);
    await turn(true);
    await send("PUT", hookUrl, { ...input, enabled: false });
    expect(await seen()).toEqual(unknown);
    expect(await seen({ headers: {} })).toEqual(unknown);
    // Too large, it is refused before either is looked for.
    const large = { body: "x".repeat(maxHookWebhookBytes + 1) };
    expect(await seen({ ...large, path: guessed })).toEqual(await seen(large));
    expect(calls).toEqual([]);
  });

  it("over 64 KB is refused, however well signed; 64 KB is not", async () => {
    const { post, card } = await setUp();
    const most = await post({ body: "x".repeat(maxHookWebhookBytes) });
    expect(most.statusCode).toBe(202);
    const over = await post({ body: "x".repeat(maxHookWebhookBytes + 1) });
    expect(over.statusCode).toBe(413);
    // Noted without holding the answer up.
    await expect
      .poll(async () => (await card())?.webhook?.lastRefusedReason)
      .toBe("Its body was larger than 64 KB.");
  });

  it("guessed at or forged too often is refused for a while, from that sender only", async () => {
    const app = await setUp();
    const { post, send, hookUrl } = app;
    const attacker = "203.0.113.9";
    const codes: number[] = [];
    for (let index = 0; index < 25; index += 1) {
      const answer = await post({
        from: attacker,
        headers: {},
        ...(index % 2 === 0 ? { path: guessed } : {}),
      });
      codes.push(answer.statusCode);
    }
    expect(codes.slice(0, 20).every((code) => code !== 429)).toBe(true);
    expect(codes.slice(20)).toEqual([429, 429, 429, 429, 429]);
    // Even rightly signed: it is not looked at.
    const right = await post({ from: attacker });
    expect(right.statusCode).toBe(429);
    expect(Number(right.headers["retry-after"])).toBeGreaterThan(0);
    expect((await post({ from: "198.51.100.7" })).statusCode).toBe(202);
    // A secret put right lets the service in at once; so does time.
    await send("PUT", `${hookUrl}/webhook`, {
      header: "x-nightly-signature",
      secret: { from: "kept" },
    });
    expect((await post({ from: attacker, body: "2" })).statusCode).toBe(202);
    app.wait(11 * 60_000);
    expect((await post({ from: attacker, body: "3" })).statusCode).toBe(202);
  });

  it("in a flood is refused past the sender's bound, signed or not", async () => {
    const app = await setUp();
    const { post } = app;
    const most = hookWebhookRequestLimits.freeFailures;
    const codes: number[] = [];
    for (let index = 0; index <= most; index += 1) {
      codes.push((await post({ body: String(index) })).statusCode);
    }
    expect(codes.filter((code) => code === 202)).toHaveLength(most);
    expect(codes.at(-1)).toBe(429);
    app.wait(61_000);
    expect((await post({ body: "later" })).statusCode).toBe(202);
  });

  it("is never logged: not its body, its signature, its secret or its address", async () => {
    const { post, path, lines } = await setUp();
    await post({ body: "a-word-only-the-body-has" });
    for (let index = 0; index < 22; index += 1) {
      await post({ body: "a-word-only-the-body-has", headers: {} });
    }
    const log = lines.join("\n");
    expect(log).not.toContain("a-word-only-the-body-has");
    expect(log).not.toContain(secret);
    expect(log).not.toContain(path.split("/").at(-1));
    expect(log).toContain("Webhooks to Hooks are refused from this sender");
  });

  it("gives no other method anything, nor changes a Hook without the Owner's session", async () => {
    const { server, path, hookUrl } = await setUp();
    expect(
      (await server.inject({ method: "GET", url: path })).statusCode,
    ).not.toBe(200);
    const change = await server.inject({
      method: "PUT",
      url: `${hookUrl}/webhook`,
      payload: { header: "x-mine", secret: { from: "made" } },
    });
    expect(change.statusCode).toBe(401);
  });

  it("that never finishes is hung up on", async () => {
    const app = Fastify();
    const received: unknown[] = [];
    const webhooks: ReturnType<typeof createHookWebhooks> = {
      receive: (delivery) => {
        received.push(delivery);
        return Promise.resolve({ status: "not_here" });
      },
      tooLarge: () => Promise.resolve(),
      set: () => Promise.resolve("no_secret"),
      view: () => Promise.resolve(undefined),
      registerSecrets: () => Promise.resolve(),
    };
    await registerHookWebhookRoutes(app, {
      webhooks,
      now: () => new Date(),
      bodyTimeoutMs: 100,
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const { port } = app.server.address() as AddressInfo;
      const closed = new Promise<void>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(
            `POST ${guessed} HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\nContent-Length: 1000\r\n\r\nslow`,
          );
        });
        socket.on("close", () => {
          resolve();
        });
        socket.on("error", () => undefined);
        setTimeout(() => {
          reject(new Error("It was still waited for."));
        }, 5000).unref();
      });
      await closed;
      expect(received).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
