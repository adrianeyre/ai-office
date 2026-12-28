import { createHmac } from "node:crypto";

import { postgresTest } from "@ai-office/db/testing";
import { describe, expect, it } from "vitest";

import { databaseStores, memoryStores } from "../stores.ts";
import { floorId, secret, setUp, type Setup } from "./webhooks-test-support.ts";
import { signatureOf } from "./webhooks.ts";

// Hooks a signed webhook starts (Webhook Hooks PRD, FR-747 to FR-756; ADR
// 0044): signatures in every form, repeats, what the Agent is given, the
// hourly Notice, the switch and the limit. Every case that keeps something
// runs with the stores in memory and in Postgres 18. The attacks are in
// `webhooks.pen-test.test.ts` and in the server's.

describe("a signature", () => {
  const digest = createHmac("sha256", secret).update("{}").digest();
  it.each([
    digest.toString("hex"),
    digest.toString("hex").toUpperCase(),
    `sha256=${digest.toString("hex")}`,
    `SHA256: ${digest.toString("hex")}`,
    digest.toString("base64"),
    `sha256=${digest.toString("base64")}`,
    `v1=${digest.toString("base64url")}`,
  ])("is read in hex or base64, with or without a prefix: %s", (written) => {
    expect(signatureOf(written)?.equals(digest)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "sha256=",
    digest.toString("hex").slice(2),
    `${digest.toString("hex")}00`,
    // The same header twice, as Node joins them.
    `${digest.toString("hex")}, ${digest.toString("hex")}`,
    "x".repeat(5000),
  ])("is refused as anything else", (written) => {
    expect(signatureOf(written)).toBeUndefined();
  });
});

const cases: Record<string, (setup: Setup) => Promise<void>> = {
  "is given an address and a secret, which only the first answer holds": async (
    setup,
  ) => {
    const { admin, input, card, webhooks, redactor, published } = setup;
    const id = (await admin.create(floorId, input())).hooks[0]?.id ?? 0;
    // Until it has a secret nothing can start it, and it has no address.
    expect((await card(id))?.webhook).toBeNull();
    await expect(
      admin.setWebhook(floorId, id, {
        header: "x-signature",
        secret: { from: "kept" },
      }),
    ).rejects.toThrow("no secret yet");

    const saved = await admin.setWebhook(floorId, id, {
      header: "x-signature",
      secret: { from: "made" },
    });
    expect(saved.secret).toMatch(/^[\w-]{43}$/);
    const first = (await card(id))?.webhook;
    expect(first).toMatchObject({
      header: "x-signature",
      lastDeliveryAt: null,
    });
    expect(first?.url).toMatch(
      /^https:\/\/office\.example\/api\/hooks\/[\w-]{43}$/,
    );
    const kept = JSON.stringify([
      await admin.list(floorId),
      published,
      await setup.stores.hooks.webhooks(),
    ]);
    expect(kept).not.toContain(saved.secret);
    expect(redactor.redactText(`it is ${saved.secret ?? ""}`)).not.toContain(
      saved.secret,
    );

    // Replaced, it keeps its address.
    const next = await admin.setWebhook(floorId, id, {
      header: "x-other",
      secret: { from: "owner", value: secret },
    });
    expect(next.secret).toBeNull();
    expect((await card(id))?.webhook).toMatchObject({
      url: first?.url,
      header: "x-other",
    });
    expect(
      published.filter(({ type }) => type === "hook.changed"),
    ).toHaveLength(2);

    // With another event it has neither, and gets new ones if it goes back.
    await admin.update(floorId, id, input({ trigger: "run_now" }));
    expect(await webhooks.view(id)).toBeUndefined();
    await expect(
      admin.setWebhook(floorId, id, {
        header: "x-other",
        secret: { from: "made" },
      }),
    ).rejects.toThrow("not started by a webhook");
  },

  "runs its Hook once for a right signature, and keeps the answer with one info Notice":
    async (setup) => {
      const { addHook, post, calls, card, notices } = setup;
      const { id, address } = await addHook();
      await setup.admin.create(floorId, setup.input({ name: "Another" }));
      expect(await post(address, '{"job":"nightly"}')).toBe("taken");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ paidFeature: "webhook_hooks" });
      expect(calls[0]).not.toHaveProperty("issue");
      const hook = await card(id);
      expect(hook?.runs).toEqual([
        expect.objectContaining({
          status: "succeeded",
          trigger: "webhook",
          result: "The disk was full.",
          commentUrl: null,
        }),
      ]);
      expect(hook?.webhook).toMatchObject({
        lastDeliveryAt: "2026-12-28T10:00:00.000Z",
        lastRefusedAt: null,
      });
      expect(await notices.open()).toEqual([
        expect.objectContaining({
          kind: "info",
          title: 'The Hook "Nightly job" on web-shop ran once for a webhook',
          links: [
            {
              label: "Open the Hook",
              url: `https://office.example/floor-settings/web-shop#hook-${String(id)}`,
            },
          ],
        }),
      ]);
    },

  "starts nothing more for the same signature within 24 hours, however it is written":
    async ({ addHook, post, calls, advance }) => {
      const { address } = await addHook();
      const other = await addHook({ name: "Another" });
      const body = '{"job":"nightly"}';
      const digest = createHmac("sha256", secret).update(body).digest();
      expect(await post(address, body)).toBe("taken");
      advance(23 * 60 + 59);
      expect(await post(address, body)).toBe("taken");
      expect(await post(address, body, digest.toString("base64"))).toBe(
        "taken",
      );
      expect(calls).toHaveLength(1);
      // Another Hook with the same secret has not had it.
      await post(other.address, body);
      expect(calls).toHaveLength(2);
      advance(2);
      await post(address, body);
      expect(calls).toHaveLength(3);
    },

  "starts one run of the same delivery sent twice at once": async ({
    addHook,
    post,
    calls,
  }) => {
    const { address } = await addHook();
    await Promise.all(Array.from({ length: 5 }, () => post(address, "{}")));
    expect(calls).toHaveLength(1);
  },

  "refuses a wrong signature, and says why in the card alone": async ({
    addHook,
    post,
    calls,
    card,
  }) => {
    const { id, address } = await addHook();
    const wrong = createHmac("sha256", "another").update("{}").digest("hex");
    expect(await post(address, "{}", wrong)).toBe("refused");
    await expect
      .poll(async () => (await card(id))?.webhook?.lastRefusedReason)
      .toBe("Its signature did not match the secret.");
    expect(await post(address, "{}", null)).toBe("refused");
    await expect
      .poll(async () => (await card(id))?.webhook?.lastRefusedReason)
      .toBe("It had no x-signature-256 header.");
    // Rightly signed, and not text.
    expect(await post(address, Buffer.from([0xff, 0xfe, 0x00]))).toBe(
      "not_text",
    );
    expect(calls).toEqual([]);
  },

  "is the same as no address at all while it, its Floor or Webhook Hooks are off":
    async (setup) => {
      const { addHook, post, state, admin, input, calls, stores } = setup;
      const { id, address } = await addHook();
      expect(await post("a".repeat(43), "{}")).toBe("not_here");
      state.on = false;
      expect(await post(address, "{}")).toBe("not_here");
      state.on = true;
      await admin.update(floorId, id, input({ enabled: false }));
      expect(await post(address, "{}")).toBe("not_here");
      await expect
        .poll(async () => (await setup.card(id))?.webhook?.lastRefusedReason)
        .toBe("The Hook was off.");
      await admin.update(floorId, id, input());
      await stores.floors.archive(floorId, setup.clock.now);
      expect(await post(address, "{}")).toBe("not_here");
      expect(calls).toEqual([]);
    },

  "runs up to its limit in a flood, and skips the rest": async ({
    addHook,
    post,
    calls,
    published,
  }) => {
    const { address } = await addHook({ runsPerHour: 3 });
    await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        post(address, `{"event":${String(index)}}`),
      ),
    );
    expect(calls).toHaveLength(3);
    expect(
      published.filter(
        (event) =>
          event.type === "hook.run_skipped" && event.reason === "rate_limited",
      ),
    ).toHaveLength(97);
  },

  "is taken and runs nothing at the monthly limit, and is not turned off for it":
    async ({ addHook, post, calls, state, published, card }) => {
      const { id, address } = await addHook();
      state.refusal = { reason: "limit", message: "At its limit." };
      for (const body of ["1", "2", "3", "4"]) {
        expect(await post(address, body)).toBe("taken");
      }
      expect(calls).toEqual([]);
      expect(
        published.filter(
          (event) =>
            event.type === "hook.run_skipped" &&
            event.reason === "paid_feature",
        ),
      ).toHaveLength(4);
      expect(await card(id)).toMatchObject({ enabled: true, failures: 0 });
    },

  "raises one Notice an hour at most, which says how many runs it covers":
    async ({ addHook, post, notices, advance, runner, state }) => {
      const { address } = await addHook();
      const titles = async () =>
        (await notices.open()).map(({ title }) => title).reverse();
      await post(address, "1");
      advance(10);
      await post(address, "2");
      state.fail = true;
      await post(address, "3");
      state.fail = false;
      await runner.tellOfWebhookRuns();
      expect(await titles()).toHaveLength(1);
      advance(50);
      await runner.tellOfWebhookRuns();
      await runner.tellOfWebhookRuns();
      expect(await titles()).toEqual([
        'The Hook "Nightly job" on web-shop ran once for a webhook',
        'The Hook "Nightly job" on web-shop ran 2 times for a webhook; 1 failed',
      ]);
    },

  "waits for Work Hours, keeping no more than it could run in an hour": async ({
    addHook,
    post,
    calls,
    state,
    runner,
    stores,
  }) => {
    const { address } = await addHook({ runsPerHour: 2 });
    state.opensAt = new Date("2026-12-28T19:00:00.000Z");
    for (const body of ["1", "2", "3"]) {
      await post(address, body);
    }
    expect(calls).toEqual([]);
    expect(await stores.hooks.heldEvents()).toHaveLength(2);
    state.opensAt = undefined;
    await runner.releaseHeld();
    await runner.idle();
    expect(calls).toHaveLength(2);
  },
};

describe("a Hook a webhook starts", () => {
  for (const [name, run] of Object.entries(cases)) {
    it(`${name}, in memory`, async () => {
      const setup = await setUp(memoryStores());
      await run(setup);
      expect(setup.errors).toEqual([]);
    });
    postgresTest(`${name}, in Postgres`, async ({ database }) => {
      const setup = await setUp(databaseStores(database.db));
      await run(setup);
      expect(setup.errors).toEqual([]);
    });
  }
});
