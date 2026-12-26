import { AsyncResource } from "node:async_hooks";

import { changedBy, type ChangedBy } from "@ai-office/events";
import type { OwnerProfile } from "@ai-office/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { Session } from "./sessions.ts";
import type { AuthStore } from "./store.ts";

// Who changes settings through a request (PRD FR-179): the label of the
// Owner password its session signed in with, or the name of the API key
// that did. Each request runs as changes by its session's owner, looked up
// only when a request changes a setting; a request without a session
// changes them as `system`.

/** The label of the first Owner password: the Owner's name. */
export const firstPasswordLabel = (profile: OwnerProfile): string =>
  `${profile.forename} ${profile.surname}`.trim() || "Owner";

/**
 * Who a session is, as `by` names it. One a Passkey began is whoever's
 * password confirmed the Passkey.
 */
export async function changedByOfSession(
  session: Session,
  find: {
    readonly store: Pick<AuthStore, "ownerPasswords">;
    readonly ownerProfile: () => Promise<OwnerProfile>;
    /** Every API key, by name: never the key. */
    readonly apiKeys: () => Promise<
      readonly { readonly id: string; readonly name: string }[]
    >;
  },
): Promise<ChangedBy> {
  const keyId = session.gatewayKeyId ?? null;
  if (keyId !== null) {
    const key = (await find.apiKeys()).find(({ id }) => id === keyId);
    return { kind: "api_key", name: key?.name ?? keyId };
  }
  const passwordId = session.passwordId ?? null;
  if (passwordId !== null) {
    const password = (await find.store.ownerPasswords()).find(
      ({ id }) => id === passwordId,
    );
    return { kind: "password", name: password?.name ?? "Owner" };
  }
  return {
    kind: "password",
    name: firstPasswordLabel(await find.ownerProfile()),
  };
}

/**
 * Runs each request as changes by its session's owner. The context is
 * entered as the request arrives, and entered again before its handler:
 * reading a body can lose it.
 */
export function registerChangedBy(
  app: FastifyInstance,
  of: (session: Session) => Promise<ChangedBy>,
): void {
  const scopes = new WeakMap<FastifyRequest, AsyncResource>();
  app.addHook("onRequest", (request, _reply, done) => {
    changedBy(
      async () => (request.session === null ? undefined : of(request.session)),
      () => {
        const scope = new AsyncResource("ai-office.changed-by");
        scopes.set(request, scope);
        scope.runInAsyncScope(done);
      },
    );
  });
  app.addHook("preValidation", (request, _reply, done) => {
    const scope = scopes.get(request);
    if (scope === undefined) {
      done();
    } else {
      scope.runInAsyncScope(done);
    }
  });
}
