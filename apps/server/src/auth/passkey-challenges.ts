import { createHash, randomBytes } from "node:crypto";

import { passkeyChallengeLifetimeMs } from "@ai-office/shared";
import type { FastifyReply, FastifyRequest } from "fastify";

import { clientKey } from "./login-limiter.ts";
import { readCookie } from "./sessions.ts";

// The challenges a Passkey signs (FR-400). Each is random, kept here alone,
// and taken the first time it is answered, whatever comes of the answer; an
// unanswered one is forgotten after five minutes, or by a restart. Those for
// adding a Passkey and those for signing in with one are kept apart, so
// neither can stand in for the other. One for adding belongs to the session
// that proved the Owner; one for signing in to the browser that asked, by a
// random token in an HttpOnly cookie, of which only the SHA-256 is kept.
//
// Anyone may ask to sign in, so what is kept is bounded: each client's
// newest few, and so many in all. Whoever loses one asks again.

export const passkeyChallengeCookie = "ai_office_passkey";

/** Kept for one client (from `clientKey`), its oldest going first. */
export const maxChallengesPerClient = 20;
/** Kept in all, the oldest going first. */
export const maxChallenges = 1000;

/** Open challenges, each by a key, taken once. */
export interface ChallengeBook<Challenge> {
  /** Keeps `challenge` by `key`, in place of any there. */
  open(key: string, challenge: Challenge, client: string): void;
  /** Takes the challenge kept by `key`, if it has not expired. */
  take(key: string): Challenge | undefined;
  readonly size: number;
}

export function createChallengeBook<Challenge>(options: {
  readonly now: () => Date;
}): ChallengeBook<Challenge> {
  // A Map keeps the order entries were added in: the oldest is first.
  const open = new Map<
    string,
    {
      readonly challenge: Challenge;
      readonly client: string;
      readonly expiresAt: number;
    }
  >();
  return {
    open(key, challenge, client) {
      const at = options.now().getTime();
      open.delete(key);
      const ofClient: string[] = [];
      for (const [each, entry] of open) {
        if (entry.expiresAt <= at) {
          open.delete(each);
        } else if (entry.client === client) {
          ofClient.push(each);
        }
      }
      const [clientsOldest] = ofClient;
      if (
        clientsOldest !== undefined &&
        ofClient.length >= maxChallengesPerClient
      ) {
        open.delete(clientsOldest);
      }
      const [oldest] = open.keys();
      if (oldest !== undefined && open.size >= maxChallenges) {
        open.delete(oldest);
      }
      open.set(key, {
        challenge,
        client,
        expiresAt: at + passkeyChallengeLifetimeMs,
      });
    },
    take(key) {
      const entry = open.get(key);
      open.delete(key);
      return entry !== undefined && entry.expiresAt > options.now().getTime()
        ? entry.challenge
        : undefined;
    },
    get size() {
      return open.size;
    },
  };
}

/** The challenges for signing in, each bound to a browser by its cookie. */
export interface PasskeySignInChallenges {
  /** Keeps `challenge` for the request's browser, in place of its last. */
  start(request: FastifyRequest, reply: FastifyReply, challenge: string): void;
  /** Takes the request's challenge, if it has one, and clears its cookie. */
  take(request: FastifyRequest, reply: FastifyReply): string | undefined;
}

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export function createPasskeySignInChallenges(options: {
  readonly secureCookie: boolean;
  readonly now: () => Date;
}): PasskeySignInChallenges {
  const book = createChallengeBook<string>(options);

  const cookie = (value: string, maxAgeSeconds: number): string =>
    [
      `${passkeyChallengeCookie}=${value}`,
      "Path=/api/login/passkey",
      `Max-Age=${String(maxAgeSeconds)}`,
      "HttpOnly",
      "SameSite=Strict",
      ...(options.secureCookie ? ["Secure"] : []),
    ].join("; ");

  const takeOf = (request: FastifyRequest): string | undefined => {
    const token = readCookie(request.headers.cookie, passkeyChallengeCookie);
    return token === undefined || token === ""
      ? undefined
      : book.take(sha256(token));
  };

  return {
    start(request, reply, challenge) {
      takeOf(request);
      const token = randomBytes(32).toString("base64url");
      book.open(sha256(token), challenge, clientKey(request.ip));
      void reply.header(
        "set-cookie",
        cookie(token, passkeyChallengeLifetimeMs / 1000),
      );
    },
    take(request, reply) {
      void reply.header("set-cookie", cookie("", 0));
      return takeOf(request);
    },
  };
}
