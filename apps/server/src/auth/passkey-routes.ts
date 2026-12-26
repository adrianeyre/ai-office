import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  addPasskeyRequestSchema,
  apiErrorCodes,
  maxPasskeys,
  passkeyLoginRequestSchema,
  passkeyOptionsRequestSchema,
  passkeysUnavailableText,
  removePasskeyRequestSchema,
  renamePasskeyRequestSchema,
  type ApiError,
  type OwnerProfile,
  type PasskeyInfo,
  type PasskeyList,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { clientOf, recordAttempt } from "./attempts.ts";
import { firstPasswordLabel } from "./changed-by.ts";
import { clientKey, type LoginLimiter } from "./login-limiter.ts";
import type { ProveOwner } from "./owner-proof.ts";
import {
  createChallengeBook,
  createPasskeySignInChallenges,
} from "./passkey-challenges.ts";
import {
  authenticationOptions,
  checkAssertion,
  checkRegistration,
  registrationOptions,
  type PasskeyAddress,
} from "./passkeys.ts";
import { sendInvalidRequest, sendTooManyAttempts } from "./responses.ts";
import { sessionResponse } from "./routes.ts";
import { sessionOf, type Sessions } from "./sessions.ts";
import { passkeyChanged } from "./sign-in-changes.ts";
import type { AuthStore, PasskeyRecord } from "./store.ts";

// The Owner's Passkeys (FR-323 to FR-333). Adding one takes two requests:
// the first gives a fresh proof of the Owner and gets a challenge, bound to
// its session; the second brings what the authenticator made of it. Signing
// in takes two as well, the challenge bound to the browser. A Passkey is
// already two factors, so it signs in without the authenticator app's code,
// but it is limited, recorded and answered as a password is. It belongs to
// whoever's password confirmed it: it signs in as them, and goes when their
// password is removed. Passwords always work, so removing the last Passkey
// locks nobody out (FR-333).

const refuse = (
  reply: FastifyReply,
  status: number,
  error: string,
  message: string,
) => reply.code(status).send({ error, message } satisfies ApiError);

export function registerPasskeyRoutes(
  app: FastifyInstance,
  options: {
    readonly store: AuthStore;
    /** The first Owner password's name, for the browser to show. */
    readonly ownerProfile: () => Promise<OwnerProfile>;
    /** Where Passkeys are made and accepted (FR-331). */
    readonly address: PasskeyAddress;
    /** Mark the challenge's cookie `Secure` (when `PUBLIC_URL` is https). */
    readonly secureCookie: boolean;
    /** The sign-in limiter: a refused Passkey counts as a password does. */
    readonly loginLimiter: LoginLimiter;
    readonly now: () => Date;
    /** Checks a fresh proof of the Owner (A1-3). */
    readonly proveOwner: ProveOwner;
    /** Where changes and sign-ins are published, for the Activity Feed. */
    readonly events: EventBus;
    readonly sessions: Pick<Sessions, "start" | "clearCookie">;
  },
): void {
  const { store, address, loginLimiter, now, events, sessions } = options;
  /** Challenges for adding one, by the session that proved the Owner. */
  const adding = createChallengeBook<{
    readonly challenge: string;
    readonly passwordId: string | null;
  }>({ now });
  const signingIn = createPasskeySignInChallenges({
    secureCookie: options.secureCookie,
    now,
  });

  const infoOf = (passkey: PasskeyRecord): PasskeyInfo => ({
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.createdAt.toISOString(),
    lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
    madeFor: passkey.rpId,
    madeForThisAddress: passkey.rpId === address.rpId,
    passwordId: passkey.passwordId,
  });

  /** Says why no Passkey works at this address; false when they do. */
  const refusedHere = (reply: FastifyReply): boolean => {
    if (address.unavailable === null) {
      return false;
    }
    void refuse(
      reply,
      409,
      apiErrorCodes.passkeysUnavailable,
      passkeysUnavailableText(address.unavailable, address.origin),
    );
    return true;
  };

  const tooMany = (reply: FastifyReply) =>
    refuse(
      reply,
      409,
      apiErrorCodes.tooManyPasskeys,
      `There are ${String(maxPasskeys)} passkeys already, the most there may be. Remove one first.`,
    );

  const notFound = (reply: FastifyReply, id: string) =>
    refuse(
      reply,
      404,
      apiErrorCodes.passkeyNotFound,
      `There is no passkey "${id}".`,
    );

  const personName = async (passwordId: string | null): Promise<string> =>
    (passwordId === null
      ? undefined
      : (await store.ownerPasswords()).find(({ id }) => id === passwordId)
          ?.name) ?? firstPasswordLabel(await options.ownerProfile());

  app.get("/api/passkeys", { config: { access: "owner" } }, async () => {
    return {
      passkeys: (await store.passkeys()).map(infoOf),
      origin: address.origin,
      unavailable: address.unavailable,
    } satisfies PasskeyList;
  });

  // Starts adding one, with a fresh proof of the Owner (FR-325): a Passkey
  // signs in after sign-out-everywhere, as a further password does.
  app.post(
    "/api/passkeys/options",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = passkeyOptionsRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      // Both said before the proof, which may use up a recovery code.
      if (refusedHere(reply)) {
        return reply;
      }
      const passkeys = await store.passkeys();
      if (passkeys.length >= maxPasskeys) {
        return tooMany(reply);
      }
      const proof = await options.proveOwner(request, reply, parsed.data);
      if (proof === false) {
        return reply;
      }
      const { passwordId } = proof;
      const creation = await registrationOptions({
        address,
        passwordId,
        personName: await personName(passwordId),
        passkeys,
      });
      adding.open(
        sessionOf(request).id,
        { challenge: creation.challenge, passwordId },
        clientKey(request.ip),
      );
      return reply.header("cache-control", "no-store").send(creation);
    },
  );

  app.post(
    "/api/passkeys",
    { config: { access: "owner" } },
    async (request, reply) => {
      // Taken before anything is checked, so it is used once whatever
      // comes of it (FR-329).
      const open = adding.take(sessionOf(request).id);
      const parsed = addPasskeyRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      if (open === undefined) {
        return refuse(
          reply,
          422,
          apiErrorCodes.passkeyExpired,
          "That took too long. Start adding the passkey again.",
        );
      }
      const checked = await checkRegistration({
        address,
        challenge: open.challenge,
        response: parsed.data.response,
      });
      if ("refused" in checked) {
        request.log.warn(
          { reason: checked.refused },
          "A Passkey was not added: its response was refused.",
        );
        return refuse(
          reply,
          422,
          apiErrorCodes.passkeyRefused,
          "That passkey could not be checked, so it was not added. It must verify you, with a fingerprint, a face or a PIN.",
        );
      }
      const record: PasskeyRecord = {
        id: randomUUID(),
        name: parsed.data.name,
        ...checked,
        passwordId: open.passwordId,
        createdAt: now(),
        lastUsedAt: null,
      };
      const added = await store.addPasskey(record, maxPasskeys);
      if (added === "full") {
        return tooMany(reply);
      }
      if (added === "exists") {
        return refuse(
          reply,
          409,
          apiErrorCodes.passkeyExists,
          "That passkey was already added.",
        );
      }
      await passkeyChanged(events, null, record.name);
      request.log.info({ passkeyId: record.id }, "A Passkey was added.");
      return reply.code(201).send(infoOf(record));
    },
  );

  // Renaming adds and takes away nothing, so the session is enough (FR-325).
  app.put<{ Params: { readonly passkeyId: string } }>(
    "/api/passkeys/:passkeyId",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = renamePasskeyRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { passkeyId } = request.params;
      const before = (await store.passkeys()).find(
        ({ id }) => id === passkeyId,
      );
      const renamed = await store.renamePasskey(passkeyId, parsed.data.name);
      if (before === undefined || renamed === undefined) {
        return notFound(reply, passkeyId);
      }
      if (before.name !== renamed.name) {
        await passkeyChanged(events, before.name, renamed.name);
      }
      return infoOf(renamed);
    },
  );

  // A POST, as it carries a proof (FR-325) and a DELETE's body may be
  // dropped on its way. It ends every session the Passkey began, this one
  // too if it did, as removing an Owner password does.
  app.post<{ Params: { readonly passkeyId: string } }>(
    "/api/passkeys/:passkeyId/remove",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = removePasskeyRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { passkeyId } = request.params;
      const passkey = (await store.passkeys()).find(
        ({ id }) => id === passkeyId,
      );
      if (passkey === undefined) {
        return notFound(reply, passkeyId);
      }
      if ((await options.proveOwner(request, reply, parsed.data)) === false) {
        return reply;
      }
      if (!(await store.deletePasskey(passkeyId))) {
        return notFound(reply, passkeyId);
      }
      await passkeyChanged(events, passkey.name, null);
      if (sessionOf(request).passkeyId === passkeyId) {
        sessions.clearCookie(reply);
      }
      request.log.info(
        { passkeyId },
        "A Passkey was removed; its sessions ended.",
      );
      return reply.code(204).send();
    },
  );

  // Starts signing in with one (FR-327). It is answered alike whatever
  // Passkeys there are, and names none.
  app.post(
    "/api/login/passkey/options",
    { config: { access: "sign-in" } },
    async (request, reply) => {
      if (refusedHere(reply)) {
        return reply;
      }
      const retryAfterSeconds = loginLimiter.lockedOutFor(
        clientKey(request.ip),
      );
      if (retryAfterSeconds > 0) {
        return sendTooManyAttempts(reply, retryAfterSeconds);
      }
      const asked = await authenticationOptions(address);
      signingIn.start(request, reply, asked.challenge);
      return reply.header("cache-control", "no-store").send(asked);
    },
  );

  app.post(
    "/api/login/passkey",
    { config: { access: "sign-in" } },
    async (request, reply) => {
      // Taken before anything is checked, so it is used once whatever
      // comes of it (FR-329).
      const challenge = signingIn.take(request, reply);
      const parsed = passkeyLoginRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const client = clientKey(request.ip);
      const attempt = loginLimiter.attempt(client);
      if (!attempt.allowed) {
        return sendTooManyAttempts(reply, attempt.retryAfterSeconds);
      }
      const event = clientOf(request, now);
      const checked =
        challenge === undefined
          ? { refused: "It answers no open challenge." }
          : await checkAssertion({
              store,
              address,
              challenge,
              response: parsed.data.response,
              now: event.occurredAt,
            });
      if ("refused" in checked) {
        await recordAttempt(
          { store, events },
          { ...event, outcome: "failed" },
          { lockoutMs: attempt.lockoutMs },
        );
        request.log.warn(
          { client, reason: checked.refused },
          "A sign-in with a Passkey failed.",
        );
        if (attempt.lockoutMs > 0) {
          request.log.warn(
            { client, lockoutSeconds: attempt.lockoutMs / 1000 },
            "Sign-ins from this client are locked out after repeated failures.",
          );
        }
        return challenge === undefined
          ? refuse(
              reply,
              401,
              apiErrorCodes.signInExpired,
              "That took too long. Try the passkey again.",
            )
          : refuse(
              reply,
              401,
              apiErrorCodes.passkeyRefused,
              "That passkey cannot sign in here. Use your password.",
            );
      }
      attempt.succeeded();
      await recordAttempt(
        { store, events },
        { ...event, outcome: "succeeded" },
      );
      const session = await sessions.start(reply, {
        passwordId: checked.passwordId,
        passkeyId: checked.id,
      });
      request.log.info(
        { client, passkeyId: checked.id },
        "The Owner signed in with a Passkey.",
      );
      return sessionResponse(session);
    },
  );
}
