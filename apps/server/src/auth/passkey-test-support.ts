import {
  passkeyInfoSchema,
  passkeyListSchema,
  sessionResponseSchema,
  type PasskeyAssertion,
  type PasskeyInfo,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

import { cookieFrom } from "../pen-test-support.ts";
import {
  SoftwareAuthenticator,
  type CreationOptions,
  type Lies,
  type RequestOptions,
} from "../software-authenticator.ts";
import { testPassword, type SignedIn } from "../test-support.ts";
import { passkeyChallengeCookie } from "./passkey-challenges.ts";
import { sessionCookie } from "./sessions.ts";

// Test-only: the Owner's side of a Passkey, through the API, with a
// software authenticator.

export const publicUrl = "https://office.example";

export const authenticator = (
  options: Partial<ConstructorParameters<typeof SoftwareAuthenticator>[0]> = {},
) => new SoftwareAuthenticator({ origin: publicUrl, ...options });

export const post = (
  server: FastifyInstance,
  url: string,
  payload: object,
  headers: Record<string, string> = {},
) => server.inject({ method: "POST", url, payload, headers });

/** Asks to add a Passkey, with the password (and `code`) as the proof. */
export const askToAdd = (
  server: FastifyInstance,
  owner: SignedIn,
  proof: object = { currentPassword: testPassword },
) => post(server, "/api/passkeys/options", proof, owner.headers);

/** Adds a Passkey made by `device`; resolves with the last answer. */
export async function tryToAdd(
  server: FastifyInstance,
  owner: SignedIn,
  device: SoftwareAuthenticator,
  options: {
    readonly name?: string;
    readonly lies?: Lies;
    readonly proof?: object;
  } = {},
) {
  const asked = await askToAdd(server, owner, options.proof);
  expect(asked.statusCode).toBe(200);
  return post(
    server,
    "/api/passkeys",
    {
      name: options.name ?? "Laptop",
      response: device.create(asked.json<CreationOptions>(), options.lies),
    },
    owner.headers,
  );
}

export async function addPasskey(
  ...args: Parameters<typeof tryToAdd>
): Promise<PasskeyInfo> {
  const added = await tryToAdd(...args);
  expect(added.statusCode).toBe(201);
  return passkeyInfoSchema.parse(added.json());
}

export const listed = async (server: FastifyInstance, owner: SignedIn) =>
  passkeyListSchema.parse(
    (
      await server.inject({
        url: "/api/passkeys",
        headers: { cookie: owner.cookie },
      })
    ).json(),
  );

/** Asks to sign in: the options, and the cookie the challenge is bound by. */
export async function askToSignIn(server: FastifyInstance): Promise<{
  readonly options: RequestOptions;
  readonly cookie: string;
}> {
  const asked = await post(server, "/api/login/passkey/options", {});
  expect(asked.statusCode).toBe(200);
  const cookie = cookieFrom(
    asked.headers["set-cookie"],
    passkeyChallengeCookie,
  );
  return { options: asked.json<RequestOptions>(), cookie: cookie ?? "" };
}

export const answer = (
  server: FastifyInstance,
  cookie: string,
  response: PasskeyAssertion,
) => post(server, "/api/login/passkey", { response }, { cookie });

/** Signs in with `device`; resolves with the last answer. */
export async function tryToSignIn(
  server: FastifyInstance,
  device: SoftwareAuthenticator,
  lies?: Lies,
  credential?: SoftwareAuthenticator["credentials"][number],
) {
  const { options, cookie } = await askToSignIn(server);
  return answer(server, cookie, device.get(options, lies, credential));
}

export async function signInWithPasskey(
  ...args: Parameters<typeof tryToSignIn>
): Promise<SignedIn> {
  const response = await tryToSignIn(...args);
  expect(response.statusCode).toBe(200);
  const cookie =
    cookieFrom(response.headers["set-cookie"], sessionCookie) ?? "";
  const { csrfToken, expiresAt } = sessionResponseSchema.parse(response.json());
  return {
    cookie,
    csrfToken,
    expiresAt,
    headers: { cookie, "x-csrf-token": csrfToken },
  };
}
