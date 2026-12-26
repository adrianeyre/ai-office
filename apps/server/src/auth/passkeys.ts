import { createHash } from "node:crypto";
import { isIP } from "node:net";

import {
  passkeyChallengeLifetimeMs,
  type PasskeyAssertion,
  type PasskeyRegistration,
  type PasskeysUnavailableReason,
} from "@ai-office/shared";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  COSEALG,
  decodeAttestationObject,
  decodeClientDataJSON,
  isoCBOR,
} from "@simplewebauthn/server/helpers";

import type { AuthStore, PasskeyRecord } from "./store.ts";

// Passkeys (FR-323 to FR-333), checked as WebAuthn has a relying party
// check them, by SimpleWebAuthn. The relying party is the host of
// PUBLIC_URL and the only origin accepted is PUBLIC_URL's, never what a
// request says it was sent to (its Host header). The authenticator must
// verify the Owner itself, with a fingerprint, a face or a PIN (FR-328),
// which is why a Passkey needs no second factor.

/** Where Passkeys are made and accepted: PUBLIC_URL's origin and host. */
export interface PasskeyAddress {
  readonly origin: string;
  /** The relying party's id: the host alone. */
  readonly rpId: string;
  /** Why no browser can use Passkeys there (FR-331); null when they can. */
  readonly unavailable: PasskeysUnavailableReason | null;
}

export function passkeyAddress(publicUrl: string): PasskeyAddress {
  const { origin, hostname, protocol } = new URL(publicUrl);
  const isLocalhost =
    hostname === "localhost" || hostname.endsWith(".localhost");
  return {
    origin,
    rpId: hostname,
    unavailable:
      isIP(hostname.replace(/^\[(.*)\]$/, "$1")) !== 0
        ? "ip_address"
        : protocol !== "https:" && !isLocalhost
          ? "insecure"
          : null,
  };
}

/** The signatures accepted: Ed25519, ES256 and RS256. */
const algorithms = [COSEALG.EdDSA, COSEALG.ES256, COSEALG.RS256];

/**
 * How an authenticator knows whose a Passkey is: the first Owner password's
 * person, or a further one's. It says nothing about them, and stays the
 * same, so making another on an authenticator replaces one left there.
 */
const userIdOf = (passwordId: string | null): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    createHash("sha256")
      .update(`ai-office:passkey-user:${passwordId ?? ""}`)
      .digest(),
  );

/** What a browser makes a Passkey from, its challenge among it. */
export const registrationOptions = (options: {
  readonly address: PasskeyAddress;
  readonly passwordId: string | null;
  /** Who the browser says it is for. */
  readonly personName: string;
  readonly passkeys: readonly PasskeyRecord[];
}) =>
  generateRegistrationOptions({
    rpName: "AI Office",
    rpID: options.address.rpId,
    userName: options.personName,
    userDisplayName: options.personName,
    userID: userIdOf(options.passwordId),
    timeout: passkeyChallengeLifetimeMs,
    attestationType: "none",
    // An authenticator already holding one of theirs says so.
    excludeCredentials: options.passkeys
      .filter(
        ({ rpId, passwordId }) =>
          rpId === options.address.rpId && passwordId === options.passwordId,
      )
      .map(({ credentialId, transports }) => ({
        id: credentialId,
        transports: [...transports],
      })),
    authenticatorSelection: {
      // Kept with whose it is, so signing in asks for no name (FR-327).
      residentKey: "required",
      userVerification: "required",
    },
    supportedAlgorithmIDs: algorithms,
  });

/**
 * What a browser signs in with a Passkey from, its challenge among it. It
 * names no Passkey: the page asking is signed out.
 */
export const authenticationOptions = (address: PasskeyAddress) =>
  generateAuthenticationOptions({
    rpID: address.rpId,
    timeout: passkeyChallengeLifetimeMs,
    userVerification: "required",
  });

/** A response that was refused, and why, for the log alone (FR-329). */
export interface Refused {
  readonly refused: string;
}

const refusedBy = (error: unknown): Refused => ({
  refused: (error instanceof Error ? error.message : String(error)).slice(
    0,
    200,
  ),
});

/** Refuses a response made in a frame on another site's page. */
function checkNotFramed(clientDataJSON: string): void {
  const { crossOrigin, topOrigin } = decodeClientDataJSON(clientDataJSON);
  if (crossOrigin === true || topOrigin !== undefined) {
    throw new Error("The response was made in another site's page.");
  }
}

/**
 * `attestationObject` without its attestation statement, which AI Office
 * does not ask for (PRD §3) but some authenticators send anyway. Checking
 * one could fetch the addresses its certificates name, which are the
 * sender's to choose.
 */
function withoutAttestation(attestationObject: string): string {
  const authData = decodeAttestationObject(
    new Uint8Array(Buffer.from(attestationObject, "base64url")),
  ).get("authData");
  return Buffer.from(
    isoCBOR.encode(
      new Map<string, string | Uint8Array | Map<string, never>>([
        ["fmt", "none"],
        ["attStmt", new Map<string, never>()],
        ["authData", authData],
      ]),
    ),
  ).toString("base64url");
}

/** The new Passkey `response` holds, once every check of it passes. */
export async function checkRegistration(options: {
  readonly address: PasskeyAddress;
  readonly challenge: string;
  readonly response: PasskeyRegistration;
}): Promise<
  | Pick<
      PasskeyRecord,
      "credentialId" | "publicKey" | "signCount" | "transports" | "rpId"
    >
  | Refused
> {
  const { address, challenge, response } = options;
  try {
    checkNotFramed(response.response.clientDataJSON);
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: {
        ...response,
        response: {
          clientDataJSON: response.response.clientDataJSON,
          attestationObject: withoutAttestation(
            response.response.attestationObject,
          ),
        },
        clientExtensionResults: {},
      },
      expectedChallenge: challenge,
      expectedOrigin: address.origin,
      expectedRPID: address.rpId,
      requireUserVerification: true,
      supportedAlgorithmIDs: algorithms,
    });
    if (!verified) {
      return { refused: "The response did not verify." };
    }
    const { credential } = registrationInfo;
    if (credential.id !== response.id) {
      return { refused: "The response names another credential." };
    }
    return {
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      signCount: credential.counter,
      transports: response.response.transports,
      rpId: address.rpId,
    };
  } catch (error) {
    return refusedBy(error);
  }
}

/**
 * The Passkey that signed `response`, once every check of it passes. Its
 * signature counter, and when it signed in, are then noted: atomically, so
 * of two responses with one counter only one is accepted.
 */
export async function checkAssertion(options: {
  readonly store: Pick<AuthStore, "findPasskey" | "usePasskey">;
  readonly address: PasskeyAddress;
  readonly challenge: string;
  readonly response: PasskeyAssertion;
  readonly now: Date;
}): Promise<PasskeyRecord | Refused> {
  const { store, address, challenge, response, now } = options;
  const passkey = await store.findPasskey(response.id);
  if (passkey === undefined) {
    return { refused: "No Passkey has that credential id." };
  }
  if (passkey.rpId !== address.rpId) {
    return { refused: `The Passkey was made for ${passkey.rpId}.` };
  }
  const userHandle = Buffer.from(userIdOf(passkey.passwordId)).toString(
    "base64url",
  );
  if (response.response.userHandle !== userHandle) {
    return { refused: "The response is for another person's Passkey." };
  }
  let signCount: number;
  try {
    checkNotFramed(response.response.clientDataJSON);
    const { verified, authenticationInfo } = await verifyAuthenticationResponse(
      {
        response: {
          ...response,
          response: { ...response.response, userHandle },
          clientExtensionResults: {},
        },
        expectedChallenge: challenge,
        expectedOrigin: address.origin,
        expectedRPID: address.rpId,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(
            Buffer.from(passkey.publicKey, "base64url"),
          ),
          counter: passkey.signCount,
        },
        requireUserVerification: true,
      },
    );
    if (!verified) {
      return { refused: "The signature is not the Passkey's." };
    }
    signCount = authenticationInfo.newCounter;
  } catch (error) {
    return refusedBy(error);
  }
  return (await store.usePasskey(passkey.id, signCount, now))
    ? passkey
    : {
        refused:
          "The Passkey was removed, or its signature counter did not grow.",
      };
}
