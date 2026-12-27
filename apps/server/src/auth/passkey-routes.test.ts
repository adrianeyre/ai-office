import {
  maxPasskeys,
  ownerPasswordInfoSchema,
  sessionLifetimeMs,
  signedOutEverywhereSchema,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { codeAt, enableTotp, probedApp } from "../pen-test-support.ts";
import type { CreationOptions } from "../software-authenticator.ts";
import { signIn, testPassword } from "../test-support.ts";
import { passkeyAddress } from "./passkeys.ts";
import {
  addPasskey,
  askToAdd,
  askToSignIn,
  authenticator,
  listed,
  post,
  publicUrl,
  signInWithPasskey,
  tryToAdd,
  tryToSignIn,
} from "./passkey-test-support.ts";

// The Owner's Passkeys (FR-394 to FR-404), through the whole app, with a
// software authenticator that signs real responses.

const samsPassword = "Correct-Horse-Battery-9";

async function office(options: Parameters<typeof probedApp>[0] = {}) {
  const probed = await probedApp({ publicUrl, ...options });
  return { ...probed, owner: await signIn(probed.server) };
}

/** The Passkey changes in the Activity Feed, oldest first. */
const changes = (feed: Awaited<ReturnType<typeof office>>["feed"]) =>
  feed.flatMap(({ event }) =>
    event.type === "config.changed" && event.scope === "security"
      ? (event.changes ?? []).filter(({ key }) => key.startsWith("passkeys."))
      : [],
  );

const sessionStatus = async (
  server: Awaited<ReturnType<typeof office>>["server"],
  cookie: string,
) =>
  (await server.inject({ url: "/api/session", headers: { cookie } }))
    .statusCode;

describe("adding, naming and removing Passkeys", () => {
  it("adds several, on a platform authenticator and a security key, and lists each (FR-394, FR-395)", async () => {
    const { server, owner, clock } = await office();
    expect(await listed(server, owner)).toEqual({
      passkeys: [],
      origin: publicUrl,
      unavailable: null,
    });
    const laptop = await addPasskey(server, owner, authenticator(), {
      name: "  Laptop ",
    });
    const key = await addPasskey(
      server,
      owner,
      authenticator({ transports: ["usb"] }),
      { name: "Security key" },
    );
    expect(laptop).toEqual({
      id: laptop.id,
      name: "Laptop",
      createdAt: clock.now.toISOString(),
      lastUsedAt: null,
      madeFor: "office.example",
      madeForThisAddress: true,
      passwordId: null,
    });
    expect((await listed(server, owner)).passkeys).toEqual([laptop, key]);
  });

  it("asks for one kept on the authenticator that verifies the Owner, not one it holds already (FR-398, FR-399)", async () => {
    const { server, owner, store } = await office();
    await addPasskey(server, owner, authenticator());
    const [kept] = await store.passkeys();
    const asked = await askToAdd(server, owner);
    expect(asked.headers["cache-control"]).toBe("no-store");
    expect(asked.json()).toMatchObject({
      rp: { id: "office.example", name: "AI Office" },
      user: { name: "Owner" },
      attestation: "none",
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
      excludeCredentials: [
        { id: kept?.credentialId, transports: ["internal"] },
      ],
    });
  });

  it("needs a fresh proof to add or remove, and only the session to rename (FR-396)", async () => {
    const { server, owner } = await office();
    const laptop = await addPasskey(server, owner, authenticator());
    const remove = `/api/passkeys/${laptop.id}/remove`;
    for (const url of ["/api/passkeys/options", remove]) {
      const without = await post(server, url, {}, owner.headers);
      expect(without.statusCode).toBe(403);
      expect(without.json()).toMatchObject({ error: "proof_required" });
      const wrong = await post(
        server,
        url,
        { currentPassword: "Not-The-Password-1" },
        owner.headers,
      );
      expect(wrong.statusCode).toBe(422);
      expect(wrong.json()).toMatchObject({ error: "wrong_password" });
    }
    const renamed = await server.inject({
      method: "PUT",
      url: `/api/passkeys/${laptop.id}`,
      headers: owner.headers,
      payload: { name: "Old laptop" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ ...laptop, name: "Old laptop" });
    const removed = await post(
      server,
      remove,
      { currentPassword: testPassword },
      owner.headers,
    );
    expect(removed.statusCode).toBe(204);
    expect((await listed(server, owner)).passkeys).toEqual([]);
  });

  it("asks for the authenticator app's code too when TOTP is on (FR-396)", async () => {
    const probed = await office();
    const { server, owner, clock } = probed;
    const { secret } = await enableTotp(probed, owner);
    expect((await askToAdd(server, owner)).statusCode).toBe(403);
    probed.wait(30_000);
    await addPasskey(server, owner, authenticator(), {
      proof: {
        currentPassword: testPassword,
        code: await codeAt(secret, clock.now),
      },
    });
  });

  it("refuses a name that is empty or too long, and a Passkey there is not", async () => {
    const { server, owner } = await office();
    const { id } = await addPasskey(server, owner, authenticator());
    const rename = (of: string, name: string) =>
      server.inject({
        method: "PUT",
        url: `/api/passkeys/${of}`,
        headers: owner.headers,
        payload: { name },
      });
    expect((await rename(id, "  ")).statusCode).toBe(400);
    expect((await rename(id, "x".repeat(61))).statusCode).toBe(400);
    const missing = await rename("nope", "Laptop");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: "passkey_not_found" });
    expect(
      (
        await post(
          server,
          "/api/passkeys/nope/remove",
          { currentPassword: testPassword },
          owner.headers,
        )
      ).statusCode,
    ).toBe(404);
  });

  it(`keeps at most ${String(maxPasskeys)}, however many are being added (FR-394)`, async () => {
    const { server, owner, store } = await office();
    for (let made = 1; made < maxPasskeys; made += 1) {
      await addPasskey(server, owner, authenticator(), {
        name: `Passkey ${String(made)}`,
      });
    }
    // Two sessions ask while there is room for one.
    const other = await signIn(server);
    const [first, second] = [
      await askToAdd(server, owner),
      await askToAdd(server, other),
    ];
    const finish = (asked: typeof first, by: typeof owner) =>
      post(
        server,
        "/api/passkeys",
        {
          name: "Last",
          response: authenticator().create(asked.json<CreationOptions>()),
        },
        by.headers,
      );
    expect((await finish(first, owner)).statusCode).toBe(201);
    const refused = await finish(second, other);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "too_many_passkeys" });
    expect((await askToAdd(server, owner)).statusCode).toBe(409);
    expect(await store.passkeys()).toHaveLength(maxPasskeys);
  });

  it("is in the Activity Feed by name, never by key (FR-397)", async () => {
    const { server, owner, feed, lines, store } = await office();
    const { id } = await addPasskey(server, owner, authenticator());
    const [kept] = await store.passkeys();
    const rename = () =>
      server.inject({
        method: "PUT",
        url: `/api/passkeys/${id}`,
        headers: owner.headers,
        payload: { name: "Old laptop" },
      });
    await rename();
    // Renaming it to the name it has changes nothing.
    await rename();
    await post(
      server,
      `/api/passkeys/${id}/remove`,
      { currentPassword: testPassword },
      owner.headers,
    );
    expect(changes(feed)).toEqual([
      { key: "passkeys.added", before: null, after: "Laptop" },
      { key: "passkeys.renamed", before: "Laptop", after: "Old laptop" },
      { key: "passkeys.removed", before: "Old laptop", after: null },
    ]);
    for (const secret of [kept?.publicKey, kept?.credentialId]) {
      expect(secret).toMatch(/^[\w-]{20,}$/);
      expect(JSON.stringify(feed)).not.toContain(secret);
      expect(lines.join("\n")).not.toContain(secret);
    }
  });

  it("removing one ends the sessions it began and no others, this one's cookie included", async () => {
    const { server, owner } = await office();
    const device = authenticator();
    const { id } = await addPasskey(server, owner, device);
    const byPasskey = await signInWithPasskey(server, device);
    const removed = await post(
      server,
      `/api/passkeys/${id}/remove`,
      { currentPassword: testPassword },
      byPasskey.headers,
    );
    expect(removed.statusCode).toBe(204);
    expect(String(removed.headers["set-cookie"])).toContain("Max-Age=0");
    expect(await sessionStatus(server, byPasskey.cookie)).toBe(401);
    expect(await sessionStatus(server, owner.cookie)).toBe(200);
  });

  it("removing the last one leaves the password signing in (FR-404)", async () => {
    const { server, owner } = await office();
    const device = authenticator();
    const { id } = await addPasskey(server, owner, device);
    expect((await signIn(server)).cookie).not.toBe("");
    await post(
      server,
      `/api/passkeys/${id}/remove`,
      { currentPassword: testPassword },
      owner.headers,
    );
    expect((await tryToSignIn(server, device)).statusCode).toBe(401);
    expect((await signIn(server)).cookie).not.toBe("");
  });
});

describe("signing in with a Passkey", () => {
  it("starts a session as a password does, with no name, password or code asked for (FR-398, FR-401)", async () => {
    const probed = await office();
    const { server, owner, clock, store, feed } = probed;
    const device = authenticator();
    const { id } = await addPasskey(server, owner, device);
    // It replaces the second factor (PRD §2.1).
    await enableTotp(probed, owner);
    probed.wait(60_000);

    const { options } = await askToSignIn(server);
    expect(options).toMatchObject({
      rpId: "office.example",
      userVerification: "required",
    });
    // Nothing says which Passkeys there are.
    expect(options).not.toHaveProperty("allowCredentials");

    const response = await tryToSignIn(server, device);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      passkeyId: id,
      passwordId: null,
      gatewayKeyId: null,
      expiresAt: new Date(
        clock.now.getTime() + sessionLifetimeMs,
      ).toISOString(),
    });
    expect(String(response.headers["set-cookie"])).toMatch(
      /ai_office_session=[\w-]{43}; Path=\/; Max-Age=604800; HttpOnly; SameSite=Strict/,
    );
    expect((await listed(server, owner)).passkeys[0]?.lastUsedAt).toBe(
      clock.now.toISOString(),
    );
    expect(store.state.signInEvents.at(-1)).toMatchObject({
      outcome: "succeeded",
    });
    expect(feed.at(-1)?.event).toMatchObject({ type: "sign_in.succeeded" });
  });

  it("works again and again, for an authenticator that counts and one that does not", async () => {
    const { server, owner } = await office();
    for (const counts of [true, false]) {
      const device = authenticator({ counts });
      await addPasskey(server, owner, device);
      await signInWithPasskey(server, device);
      await signInWithPasskey(server, device);
    }
  });

  it("ends with sign out everywhere, which says the Passkey still signs in (FR-401)", async () => {
    const { server, owner } = await office();
    const device = authenticator();
    const { id } = await addPasskey(server, owner, device);
    const byPasskey = await signInWithPasskey(server, device);
    const everywhere = await post(
      server,
      "/api/logout/everywhere",
      {},
      owner.headers,
    );
    expect(
      signedOutEverywhereSchema.parse(everywhere.json()).stillSignIn.passkeys,
    ).toEqual([{ id, name: "Laptop" }]);
    expect(await sessionStatus(server, byPasskey.cookie)).toBe(401);
  });

  it("signs in as whoever's password confirmed it, and goes when their password is removed", async () => {
    const { server, owner, feed } = await office();
    const sam = ownerPasswordInfoSchema.parse(
      (
        await post(
          server,
          "/api/owner-passwords",
          {
            name: "Sam",
            password: samsPassword,
            currentPassword: testPassword,
          },
          owner.headers,
        )
      ).json(),
    );
    const device = authenticator();
    const samsSession = await signIn(server, samsPassword);
    await addPasskey(server, samsSession, device, {
      name: "Sam's phone",
      proof: { currentPassword: samsPassword },
    });
    const byPasskey = await signInWithPasskey(server, device);
    expect(
      (
        await server.inject({
          url: "/api/session",
          headers: { cookie: byPasskey.cookie },
        })
      ).json(),
    ).toMatchObject({ passwordId: sam.id });

    await server.inject({
      method: "DELETE",
      url: `/api/owner-passwords/${sam.id}`,
      headers: owner.headers,
    });
    expect(await sessionStatus(server, byPasskey.cookie)).toBe(401);
    expect((await tryToSignIn(server, device)).statusCode).toBe(401);
    expect((await listed(server, owner)).passkeys).toEqual([]);
    expect(changes(feed).at(-1)).toEqual({
      key: "passkeys.removed",
      before: "Sam's phone",
      after: null,
    });
  });
});

describe("the address (FR-402, FR-403)", () => {
  it.each([
    ["https://office.example", "office.example", null],
    ["https://office.example:8443/", "office.example", null],
    ["http://localhost:3045", "localhost", null],
    ["http://office.localhost:3045", "office.localhost", null],
    ["http://office.example", "office.example", "insecure"],
    ["https://192.168.1.20", "192.168.1.20", "ip_address"],
    ["http://127.0.0.1:3045", "127.0.0.1", "ip_address"],
    ["https://[::1]:3045", "[::1]", "ip_address"],
  ])("%s is %s, unavailable: %s", (url, rpId, unavailable) => {
    expect(passkeyAddress(url)).toEqual({
      origin: new URL(url).origin,
      rpId,
      unavailable,
    });
  });

  it("says why Passkeys cannot be used there, before asking for a proof", async () => {
    const { server, owner } = await office({
      publicUrl: "http://office.example",
    });
    expect((await listed(server, owner)).unavailable).toBe("insecure");
    for (const answer of [
      await post(server, "/api/passkeys/options", {}, owner.headers),
      await post(server, "/api/login/passkey/options", {}),
    ]) {
      expect(answer.statusCode).toBe(409);
      expect(answer.json()).toMatchObject({
        error: "passkeys_unavailable",
        message: expect.stringContaining("only over HTTPS") as string,
      });
    }
  });

  it("keeps a Passkey made for another address, which works again when the address returns", async () => {
    const before = await office();
    const device = authenticator();
    await addPasskey(before.server, before.owner, device);

    const moved = await office({
      publicUrl: "https://new.example",
      store: before.store,
    });
    expect((await listed(moved.server, moved.owner)).passkeys).toMatchObject([
      { name: "Laptop", madeFor: "office.example", madeForThisAddress: false },
    ]);
    const everywhere = await post(
      moved.server,
      "/api/logout/everywhere",
      {},
      moved.owner.headers,
    );
    expect(everywhere.json()).toMatchObject({ stillSignIn: { passkeys: [] } });
    // A new one is made for the new address, on the same authenticator.
    const again = await signIn(moved.server);
    const there = authenticator({ origin: "https://new.example" });
    expect((await askToAdd(moved.server, again)).json()).toMatchObject({
      excludeCredentials: [],
    });
    await addPasskey(moved.server, again, there, { name: "New laptop" });
    await signInWithPasskey(moved.server, there);

    const returned = await office({ store: before.store });
    await signInWithPasskey(returned.server, device);
  });
});

it("drops an attestation nobody asked for, never fetching what it names (PRD §3)", async () => {
  const { server, owner } = await office();
  const device = authenticator();
  const added = await tryToAdd(server, owner, device, {
    lies: {
      attestation: {
        fmt: "packed",
        attStmt: new Map<string, unknown>([
          ["alg", -7],
          ["sig", new Uint8Array([1])],
          ["x5c", [new Uint8Array([48, 0])]],
        ]),
      },
    },
  });
  expect(added.statusCode).toBe(201);
  await signInWithPasskey(server, device);
});
