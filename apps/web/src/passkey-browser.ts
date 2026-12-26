import type { PasskeyAssertion, PasskeyRegistration } from "@ai-office/shared";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

// The browser's side of a Passkey (FR-356, FR-360): it asks the Owner's
// device or security key to make one, or to sign in with one, from the
// options the server sent. The key itself never reaches the page.

/** Whether a page's hostname is an IPv4 or (in brackets) IPv6 address. */
const isIpAddress = (hostname: string): boolean =>
  /^(\d+\.){3}\d+$/.test(hostname) || hostname.startsWith("[");

/** What the browser does with Passkeys; tests replace it. */
export const passkeyBrowser = {
  /**
   * Whether this browser can use Passkeys on this page. It leaves them out
   * over plain HTTP itself; at a bare IP address it only refuses (FR-364).
   */
  supported: (): boolean =>
    browserSupportsWebAuthn() && !isIpAddress(window.location.hostname),
  /** The address this page was opened at. */
  origin: (): string => window.location.origin,
  /** Makes a Passkey from what `POST /api/passkeys/options` answered. */
  create: async (options: unknown): Promise<PasskeyRegistration> => {
    const { id, rawId, type, response } = await startRegistration({
      optionsJSON: options as PublicKeyCredentialCreationOptionsJSON,
    });
    return {
      id,
      rawId,
      type,
      response: {
        clientDataJSON: response.clientDataJSON,
        attestationObject: response.attestationObject,
        transports: response.transports ?? [],
      },
    };
  },
  /** Signs in from what `POST /api/login/passkey/options` answered. */
  get: async (options: unknown): Promise<PasskeyAssertion> => {
    const { id, rawId, type, response } = await startAuthentication({
      optionsJSON: options as PublicKeyCredentialRequestOptionsJSON,
    });
    const { clientDataJSON, authenticatorData, signature, userHandle } =
      response;
    return {
      id,
      rawId,
      type,
      response: {
        clientDataJSON,
        authenticatorData,
        signature,
        ...(userHandle === undefined ? {} : { userHandle }),
      },
    };
  },
};

/** What to tell the Owner when the browser made, or used, no Passkey. */
export function passkeyProblem(
  error: unknown,
  doing: "adding" | "signing in",
): string {
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
        return "This device or security key already holds a passkey of yours for AI Office.";
      case "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT":
      case "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT":
        return "That device or security key cannot keep a passkey that checks it is you. Use one with a fingerprint, a face or a PIN.";
      case "ERROR_INVALID_DOMAIN":
      case "ERROR_INVALID_RP_ID":
        return "Passkeys work only at AI Office's own address. Open it there.";
      default:
        break;
    }
  }
  // A DOMException, or a WebAuthnError passing one's name on.
  if ((error as { name?: unknown } | null)?.name === "NotAllowedError") {
    return doing === "adding"
      ? "No passkey was made: it was cancelled, or took too long. Try again."
      : "No passkey was used: it was cancelled, or took too long. Try again, or use your password.";
  }
  return doing === "adding"
    ? "The browser could not make a passkey."
    : "The browser could not use a passkey. Use your password.";
}
