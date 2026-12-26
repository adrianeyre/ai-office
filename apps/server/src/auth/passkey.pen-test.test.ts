import {
  createdGatewayKeySchema,
  type PasskeyAssertion,
} from "@ai-office/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { probedApp } from "../pen-test-support.ts";
import type { CreationOptions, Lies } from "../software-authenticator.ts";
import { signIn, testPassword } from "../test-support.ts";
import {
  createChallengeBook,
  maxChallenges,
  maxChallengesPerClient,
} from "./passkey-challenges.ts";
import {
  addPasskey,
  answer,
  askToAdd,
  askToSignIn,
  authenticator,
  post,
  publicUrl,
  signInWithPasskey,
  tryToAdd,
  tryToSignIn,
} from "./passkey-test-support.ts";
import { sessionCookie } from "./sessions.ts";

// Probes of Passkey sign-in (passkeys.md §5, FR-329): what an attacker who
// has seen, kept or changed a response could try. Each is refused alike.

const minute = 60_000;

async function office(options: Parameters<typeof probedApp>[0] = {}) {
  const probed = await probedApp({ publicUrl, ...options });
  const owner = await signIn(probed.server);
  const device = authenticator();
  const passkey = await addPasskey(probed.server, owner, device);
  return { ...probed, owner, device, passkey };
}
type Office = Awaited<ReturnType<typeof office>>;

const refused = {
  error: "passkey_refused",
  message: "That passkey cannot sign in here. Use your password.",
};

/** That `response` signed nobody in, and was recorded as a failure. */
function expectRefused(
  { store }: Pick<Office, "store">,
  response: Awaited<ReturnType<typeof tryToSignIn>>,
  body: object = refused,
) {
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual(body);
  expect(String(response.headers["set-cookie"])).not.toContain(sessionCookie);
  expect(store.state.signInEvents.at(-1)).toMatchObject({ outcome: "failed" });
}

const expired = {
  error: "sign_in_expired",
  message: "That took too long. Try the passkey again.",
};

/** `value` with one bit of its last byte changed. */
const flipped = (value: string): string => {
  const data = Buffer.from(value, "base64url");
  const last = data.length - 1;
  data.writeUInt8(data.readUInt8(last) ^ 1, last);
  return data.toString("base64url");
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a response used again", () => {
  it("is refused, with its own cookie or a new challenge's", async () => {
    const probed = await office();
    const { server, device } = probed;
    const { options, cookie } = await askToSignIn(server);
    const response = device.get(options);
    expect((await answer(server, cookie, response)).statusCode).toBe(200);
    expectRefused(probed, await answer(server, cookie, response), expired);
    const next = await askToSignIn(server);
    expectRefused(probed, await answer(server, next.cookie, response));
  });

  it("signs in once, sent many times at once", async () => {
    const { server, device } = await office();
    const { options, cookie } = await askToSignIn(server);
    const response = device.get(options);
    const statuses = await Promise.all(
      Array.from(
        { length: 4 },
        async () => (await answer(server, cookie, response)).statusCode,
      ),
    );
    expect(statuses.sort()).toEqual([200, 401, 401, 401]);
  });

  it("cannot use a challenge a failed, or malformed, attempt used up", async () => {
    const probed = await office();
    const { server, device } = probed;
    for (const spoil of [
      (cookie: string, response: PasskeyAssertion) =>
        answer(server, cookie, {
          ...response,
          response: {
            ...response.response,
            signature: flipped(response.response.signature),
          },
        }),
      (cookie: string) =>
        post(server, "/api/login/passkey", { response: {} }, { cookie }),
    ]) {
      const { options, cookie } = await askToSignIn(server);
      const response = device.get(options);
      expect((await spoil(cookie, response)).statusCode).not.toBe(200);
      expectRefused(probed, await answer(server, cookie, response), expired);
    }
  });
});

describe("a challenge", () => {
  it("is refused after five minutes, and not a moment before", async () => {
    const probed = await office();
    const { server, device } = probed;
    const early = await askToSignIn(server);
    probed.wait(5 * minute - 1);
    expect(
      (await answer(server, early.cookie, device.get(early.options)))
        .statusCode,
    ).toBe(200);
    const late = await askToSignIn(server);
    probed.wait(5 * minute);
    expectRefused(
      probed,
      await answer(server, late.cookie, device.get(late.options)),
      expired,
    );
  });

  it("AI Office did not make, or made for another browser, is refused", async () => {
    const probed = await office();
    const { server, device } = probed;
    const mine = await askToSignIn(server);
    const theirs = await askToSignIn(server);
    expectRefused(
      probed,
      await answer(server, theirs.cookie, device.get(mine.options)),
    );
    expectRefused(
      probed,
      await answer(server, "", device.get(mine.options)),
      expired,
    );
    expectRefused(
      probed,
      await tryToSignIn(server, device, {
        challenge: Buffer.alloc(32).toString("base64url"),
      }),
    );
  });

  it("for adding cannot sign in, nor one for signing in add", async () => {
    const probed = await office();
    const { server, device, owner } = probed;
    const adding = (await askToAdd(server, owner)).json<CreationOptions>();
    const request = { challenge: adding.challenge, rpId: "office.example" };
    // With no cookie of its own, then under one made for signing in.
    expectRefused(
      probed,
      await answer(server, owner.cookie, device.get(request)),
      expired,
    );
    const signingIn = await askToSignIn(server);
    expectRefused(
      probed,
      await answer(server, signingIn.cookie, device.get(request)),
    );

    const other = authenticator();
    const added = await post(
      server,
      "/api/passkeys",
      {
        name: "Planted",
        response: other.create({
          ...adding,
          challenge: signingIn.options.challenge,
        }),
      },
      owner.headers,
    );
    expect(added.statusCode).toBe(422);
    // A response made to add one is not one to sign in with.
    expectRefused(
      probed,
      await tryToSignIn(server, device, { type: "webauthn.create" }),
    );
  });

  it("for adding is the proving session's own, used once, for five minutes", async () => {
    const probed = await office();
    const { server, owner } = probed;
    const finish = (creation: CreationOptions, by: typeof owner) =>
      post(
        server,
        "/api/passkeys",
        { name: "Planted", response: authenticator().create(creation) },
        by.headers,
      );
    const other = await signIn(server);
    const creation = (await askToAdd(server, owner)).json<CreationOptions>();
    const byAnother = await finish(creation, other);
    expect(byAnother.statusCode).toBe(422);
    expect(byAnother.json()).toMatchObject({ error: "passkey_expired" });
    expect((await finish(creation, owner)).statusCode).toBe(201);
    expect((await finish(creation, owner)).statusCode).toBe(422);
    const late = (await askToAdd(server, owner)).json<CreationOptions>();
    probed.wait(5 * minute);
    expect((await finish(late, owner)).statusCode).toBe(422);
    expect(await probed.store.passkeys()).toHaveLength(2);
  });

  it("is kept in bounds however many are asked for, without spoiling another client's", async () => {
    const book = createChallengeBook<number>({ now: () => new Date(0) });
    book.open("owner", 1, "the Owner");
    for (let asked = 0; asked < 100; asked += 1) {
      book.open(`a${String(asked)}`, asked, "one attacker");
    }
    expect(book.size).toBe(1 + maxChallengesPerClient);
    expect(book.take("a0")).toBeUndefined();
    expect(book.take("a99")).toBe(99);
    expect(book.take("owner")).toBe(1);
    for (let asked = 0; asked < 2 * maxChallenges; asked += 1) {
      book.open(`b${String(asked)}`, asked, `client ${String(asked)}`);
    }
    expect(book.size).toBe(maxChallenges);
  });
});

describe("a response changed on its way, or made elsewhere", () => {
  const lies: [string, Lies][] = [
    ["another origin", { origin: "https://office.example.evil.example" }],
    ["the right host over plain HTTP", { origin: "http://office.example" }],
    ["another port", { origin: "https://office.example:8443" }],
    ["another relying party", { rpId: "evil.example" }],
    ["no user verification", { userVerified: false }],
    ["nobody present", { userPresent: false, userVerified: false }],
    ["a frame on another site", { clientData: { crossOrigin: true } }],
    [
      "a frame on another site, by name",
      { clientData: { topOrigin: "https://evil.example" } },
    ],
  ];

  it.each(lies)("is refused when signing in: %s", async (_what, lie) => {
    const probed = await office();
    expectRefused(probed, await tryToSignIn(probed.server, probed.device, lie));
  });

  it.each(lies)("is refused when adding: %s", async (_what, lie) => {
    const { server, owner, store } = await office();
    const added = await tryToAdd(server, owner, authenticator(), { lies: lie });
    expect(added.statusCode).toBe(422);
    expect(added.json()).toMatchObject({ error: "passkey_refused" });
    expect(await store.passkeys()).toHaveLength(1);
  });

  it.each(["signature", "authenticatorData", "clientDataJSON"] as const)(
    "is refused when its %s is changed after signing",
    async (part) => {
      const probed = await office();
      const { options, cookie } = await askToSignIn(probed.server);
      const signed = probed.device.get(options);
      const changed =
        part === "clientDataJSON"
          ? // Still JSON, and still every value the server compares.
            Buffer.from(
              `${Buffer.from(signed.response.clientDataJSON, "base64url").toString()} `,
            ).toString("base64url")
          : flipped(signed.response[part]);
      expectRefused(
        probed,
        await answer(probed.server, cookie, {
          ...signed,
          response: { ...signed.response, [part]: changed },
        }),
      );
    },
  );

  it("is refused under another Passkey's id, or for another person", async () => {
    const probed = await office();
    const { server, owner, device } = probed;
    const other = authenticator();
    await addPasskey(server, owner, other);
    const { options, cookie } = await askToSignIn(server);
    const { id, rawId } = other.get(options);
    expectRefused(
      probed,
      await answer(server, cookie, { ...device.get(options), id, rawId }),
    );
    expectRefused(
      probed,
      await tryToSignIn(server, device, {
        userHandle: Buffer.from("somebody else").toString("base64url"),
      }),
    );
  });

  it("the Host header never says which origin is right", async () => {
    const probed = await office();
    const { server, device } = probed;
    const evil = { host: "evil.example" };
    const asked = await post(server, "/api/login/passkey/options", {}, evil);
    expect(asked.json()).toMatchObject({ rpId: "office.example" });
    const { options, cookie } = await askToSignIn(server);
    expectRefused(
      probed,
      await post(
        server,
        "/api/login/passkey",
        {
          response: device.get(options, {
            origin: "https://evil.example",
            rpId: "evil.example",
          }),
        },
        { ...evil, cookie },
      ),
    );
  });

  it("another site's page cannot ask or answer", async () => {
    const { server } = await office();
    for (const url of ["/api/login/passkey/options", "/api/login/passkey"]) {
      const response = await post(
        server,
        url,
        {},
        { origin: "https://evil.example" },
      );
      expect(response.statusCode).toBe(403);
    }
  });
});

describe("a Passkey that should no longer sign in", () => {
  it("one removed, one never added and one made for another address are refused alike", async () => {
    const probed = await office();
    const { server, owner, device, passkey, store } = probed;
    const stranger = authenticator();
    stranger.create({
      challenge: "",
      rp: { id: "office.example" },
      user: { id: "AAAA" },
    });
    expectRefused(probed, await tryToSignIn(server, stranger));

    // The address moved and the browser lied about it: still refused.
    const moved = await probedApp({ publicUrl: "https://new.example", store });
    const { options, cookie } = await askToSignIn(moved.server);
    expectRefused(
      moved,
      await answer(
        moved.server,
        cookie,
        device.get(
          { ...options, rpId: "office.example" },
          { origin: "https://new.example", rpId: "new.example" },
        ),
      ),
    );

    await post(
      server,
      `/api/passkeys/${passkey.id}/remove`,
      { currentPassword: testPassword },
      owner.headers,
    );
    expectRefused(probed, await tryToSignIn(server, device));
  });

  it("a copy, whose signature counter went backwards or stood still, is refused", async () => {
    const probed = await office();
    const { server, device } = probed;
    await signInWithPasskey(server, device, { signCount: 7 });
    for (const signCount of [6, 7, 0]) {
      expectRefused(probed, await tryToSignIn(server, device, { signCount }));
    }
    await signInWithPasskey(server, device, { signCount: 8 });
  });

  it("of two responses with one counter at once, one signs in", async () => {
    const { server, device } = await office();
    const asked = [await askToSignIn(server), await askToSignIn(server)];
    const statuses = await Promise.all(
      asked.map(
        async ({ options, cookie }) =>
          (await answer(server, cookie, device.get(options, { signCount: 9 })))
            .statusCode,
      ),
    );
    expect(statuses.sort()).toEqual([200, 401]);
  });
});

describe("the limits (FR-330)", () => {
  it("failed Passkeys and wrong passwords share one count, and one lockout", async () => {
    const probed = await office();
    const { server, device, feed } = probed;
    const wrongPassword = () =>
      post(server, "/api/login", { password: "Not-The-Password-1" });
    for (let failure = 0; failure < 2; failure += 1) {
      await wrongPassword();
      await tryToSignIn(server, device, { userVerified: false });
    }
    const open = await askToSignIn(server);
    expectRefused(
      probed,
      await tryToSignIn(server, device, { userVerified: false }),
    );
    expect(feed.at(-1)?.event).toMatchObject({
      type: "sign_in.locked_out",
      lockoutSeconds: 60,
    });

    // Locked out: a right Passkey, a right password and asking, alike.
    const right = await answer(server, open.cookie, device.get(open.options));
    expect(right.statusCode).toBe(429);
    expect(right.headers["retry-after"]).toBe("60");
    expect(
      (await post(server, "/api/login", { password: testPassword })).statusCode,
    ).toBe(429);
    expect(
      (await post(server, "/api/login/passkey/options", {})).statusCode,
    ).toBe(429);

    // The attempt refused by the limit used its challenge up too.
    probed.wait(minute);
    expectRefused(
      probed,
      await answer(server, open.cookie, device.get(open.options)),
      expired,
    );
    probed.wait(2 * minute);
    await signInWithPasskey(server, device);
  });

  it("a stolen session learns nothing of the password faster by adding or removing one", async () => {
    const { server, owner, passkey } = await office();
    const guess = { currentPassword: "Not-The-Password-1" };
    const statuses: number[] = [];
    for (let guesses = 0; guesses < 3; guesses += 1) {
      statuses.push(
        (await askToAdd(server, owner, guess)).statusCode,
        (
          await post(
            server,
            `/api/passkeys/${passkey.id}/remove`,
            guess,
            owner.headers,
          )
        ).statusCode,
      );
    }
    expect(statuses).toEqual([422, 422, 422, 422, 422, 429]);
  });
});

describe("a session begun with an API key", () => {
  it("can neither add nor remove one, even with the password (FR-325)", async () => {
    const { server, owner, passkey, store } = await office();
    const { key } = createdGatewayKeySchema.parse(
      (
        await post(
          server,
          "/api/gateway-keys",
          {
            name: "Laptop",
            access: "proxy_and_ui",
            currentPassword: testPassword,
          },
          owner.headers,
        )
      ).json(),
    );
    const signedIn = await post(server, "/api/login/api-key", { key });
    const headers = {
      cookie: String(signedIn.headers["set-cookie"]).split(";", 1)[0] ?? "",
      "x-csrf-token": signedIn.json<{ csrfToken: string }>().csrfToken,
    };
    for (const url of [
      "/api/passkeys/options",
      `/api/passkeys/${passkey.id}/remove`,
    ]) {
      const response = await post(
        server,
        url,
        { currentPassword: testPassword },
        headers,
      );
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: "proof_required" });
    }
    expect(await store.passkeys()).toHaveLength(1);
  });
});

it("no page but AI Office's own may use Passkeys, and the challenge's cookie is out of scripts' reach", async () => {
  const { server } = await office({ secureCookie: true });
  const asked = await post(server, "/api/login/passkey/options", {});
  expect(asked.headers["permissions-policy"]).toBe(
    "publickey-credentials-create=(self), publickey-credentials-get=(self)",
  );
  expect(asked.headers["cache-control"]).toBe("no-store");
  expect(String(asked.headers["set-cookie"])).toMatch(
    /^ai_office_passkey=[\w-]{43}; Path=\/api\/login\/passkey; Max-Age=300; HttpOnly; SameSite=Strict; Secure$/,
  );
});

it("a certificate sent with a new Passkey makes AI Office fetch nothing", async () => {
  const { server, owner } = await office();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await tryToAdd(server, owner, authenticator(), {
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
  expect(fetch).not.toHaveBeenCalled();
});
