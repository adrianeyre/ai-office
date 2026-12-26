import { z } from "zod";

import { ownerProofShape } from "./auth.ts";

// The Owner's Passkeys (docs/product-requirements-document/passkeys.md,
// FR-323 to FR-333). The server and the web app share these. What a browser
// sends is checked here for its shape and size only; whether it was signed
// by the Passkey, for this address and this challenge, is the server's to
// check (`apps/server/src/auth/passkeys.ts`).

/** How many Passkeys the Owner may have (FR-323), every address's counted. */
export const maxPasskeys = 20;

/** How long a Passkey's challenge may be answered for (FR-329). */
export const passkeyChallengeLifetimeMs = 5 * 60_000;

export const passkeyNameSchema = z
  .string()
  .trim()
  .min(1, { error: "Give the passkey a name." })
  .max(60, { error: "Use at most 60 characters for the name." });

/** Why no browser can use Passkeys at AI Office's address (FR-331). */
export const passkeysUnavailableReasons = ["insecure", "ip_address"] as const;
export type PasskeysUnavailableReason =
  (typeof passkeysUnavailableReasons)[number];

/** `reason`, in words, for the address `origin` (PUBLIC_URL's). */
export const passkeysUnavailableText = (
  reason: PasskeysUnavailableReason,
  origin: string,
): string =>
  reason === "insecure"
    ? `Browsers allow passkeys only over HTTPS, or at localhost, and AI Office's address is ${origin}. Serve it over HTTPS (PUBLIC_URL) to use them.`
    : `Browsers tie a passkey to a name, never an IP address, and AI Office's address is ${origin}. Give it a name (PUBLIC_URL) to use them.`;

/** One of the Owner's Passkeys: never its key, or its credential's id. */
export const passkeyInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  /** When it last signed in; null if never. */
  lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
  /** The host it was made for: it signs in there and nowhere else. */
  madeFor: z.string(),
  /** Whether that is AI Office's address now (FR-332). */
  madeForThisAddress: z.boolean(),
  /**
   * The Owner password that confirmed it, whose person it signs in as and
   * with which it is removed; null for the first.
   */
  passwordId: z.string().nullable(),
});
export type PasskeyInfo = z.infer<typeof passkeyInfoSchema>;

/** `GET /api/passkeys`. */
export const passkeyListSchema = z.object({
  passkeys: z.array(passkeyInfoSchema),
  /** The only address Passkeys are made and accepted at: PUBLIC_URL's. */
  origin: z.string(),
  /** Why Passkeys cannot be used at that address; null when they can. */
  unavailable: z.enum(passkeysUnavailableReasons).nullable(),
});
export type PasskeyList = z.infer<typeof passkeyListSchema>;

/**
 * `POST /api/passkeys/options`: starts adding one, with a fresh proof of the
 * Owner (FR-325). It answers with the options for the browser's
 * `navigator.credentials.create`.
 */
export const passkeyOptionsRequestSchema = z.object(ownerProofShape);
export type PasskeyOptionsRequest = z.infer<typeof passkeyOptionsRequestSchema>;

/** `POST /api/passkeys/:id/remove`: needs a fresh proof too (FR-325). */
export const removePasskeyRequestSchema = z.object(ownerProofShape);
export type RemovePasskeyRequest = z.infer<typeof removePasskeyRequestSchema>;

/** `PUT /api/passkeys/:id`: needs only the session (FR-325). */
export const renamePasskeyRequestSchema = z.object({ name: passkeyNameSchema });
export type RenamePasskeyRequest = z.infer<typeof renamePasskeyRequestSchema>;

/** Base64url without padding, as browsers send bytes, of a bounded length. */
const bytes = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, { error: "This must be base64url." });

/** A credential's id is at most 1023 bytes. */
const credentialId = bytes(1364);
const clientData = bytes(8192);

const credentialShape = {
  id: credentialId,
  rawId: credentialId,
  type: z.literal("public-key"),
};

/** What a browser's authenticator answers a challenge for adding with. */
export const passkeyRegistrationSchema = z.object({
  ...credentialShape,
  response: z.object({
    clientDataJSON: clientData,
    attestationObject: bytes(65_536),
    /** How the authenticator is reached: `internal`, `usb`, `hybrid`… */
    transports: z.array(z.string().min(1).max(32)).max(10).default([]),
  }),
});
export type PasskeyRegistration = z.infer<typeof passkeyRegistrationSchema>;

/** `POST /api/passkeys`: finishes adding one. */
export const addPasskeyRequestSchema = z.object({
  name: passkeyNameSchema,
  response: passkeyRegistrationSchema,
});
export type AddPasskeyRequest = z.infer<typeof addPasskeyRequestSchema>;

/** What a browser's authenticator answers a challenge for signing in with. */
export const passkeyAssertionSchema = z.object({
  ...credentialShape,
  response: z.object({
    clientDataJSON: clientData,
    authenticatorData: bytes(8192),
    signature: bytes(8192),
    /** Whose Passkey it says it is, as AI Office named them to it. */
    userHandle: bytes(128).optional(),
  }),
});
export type PasskeyAssertion = z.infer<typeof passkeyAssertionSchema>;

/** `POST /api/login/passkey`: finishes signing in with one. */
export const passkeyLoginRequestSchema = z.object({
  response: passkeyAssertionSchema,
});
export type PasskeyLoginRequest = z.infer<typeof passkeyLoginRequestSchema>;
