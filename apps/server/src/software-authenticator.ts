import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

import type { PasskeyAssertion, PasskeyRegistration } from "@ai-office/shared";
import { isoCBOR } from "@simplewebauthn/server/helpers";

// Test-only: an authenticator in software, with the browser in front of it.
// It makes real ES256 Passkeys and signs real responses, as WebAuthn lays
// them out, so the server's own checks are what a test exercises. A probe
// may have it lie: about the origin, the relying party, the challenge,
// whether it verified the Owner, or how often it has signed.

/** What a browser is asked to make a Passkey from. */
export interface CreationOptions {
  readonly challenge: string;
  readonly rp: { readonly id?: string };
  readonly user: { readonly id: string };
}

/** What a browser is asked to sign in from. */
export interface RequestOptions {
  readonly challenge: string;
  readonly rpId?: string;
}

/** What to say instead of the truth. */
export interface Lies {
  readonly challenge?: string;
  readonly origin?: string;
  readonly rpId?: string;
  readonly type?: string;
  readonly userVerified?: boolean;
  readonly userPresent?: boolean;
  readonly signCount?: number;
  readonly userHandle?: string;
  /** More of the client data, such as `crossOrigin`. */
  readonly clientData?: Readonly<Record<string, unknown>>;
  /** An attestation nobody asked for, when registering. */
  readonly attestation?: {
    readonly fmt: string;
    readonly attStmt: Map<string, unknown>;
  };
}

interface Credential {
  readonly id: Buffer;
  readonly rpId: string;
  readonly userHandle: string;
  readonly privateKey: KeyObject;
  signCount: number;
}

const base64url = (data: Uint8Array): string =>
  Buffer.from(data).toString("base64url");
const sha256 = (data: string | Uint8Array): Buffer =>
  createHash("sha256").update(data).digest();

const cbor = (value: unknown): Buffer =>
  Buffer.from(isoCBOR.encode(value as Parameters<typeof isoCBOR.encode>[0]));

export class SoftwareAuthenticator {
  readonly #origin: string;
  /** Whether it counts its signatures; many keep the counter at 0. */
  readonly #counts: boolean;
  readonly #transports: string[];
  readonly credentials: Credential[] = [];

  constructor(options: {
    /** The page's origin, as the browser says it. */
    readonly origin: string;
    readonly counts?: boolean;
    readonly transports?: readonly string[];
  }) {
    this.#origin = options.origin;
    this.#counts = options.counts ?? true;
    this.#transports = [...(options.transports ?? ["internal"])];
  }

  #clientData(type: string, challenge: string, lies: Lies): Buffer {
    return Buffer.from(
      JSON.stringify({
        type: lies.type ?? type,
        challenge: lies.challenge ?? challenge,
        origin: lies.origin ?? this.#origin,
        crossOrigin: false,
        ...lies.clientData,
      }),
    );
  }

  #authenticatorData(
    rpId: string,
    signCount: number,
    lies: Lies,
    attested?: Buffer,
  ): Buffer {
    const flags =
      (lies.userPresent === false ? 0 : 0x01) |
      (lies.userVerified === false ? 0 : 0x04) |
      (attested === undefined ? 0 : 0x40);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(lies.signCount ?? signCount);
    return Buffer.concat([
      sha256(lies.rpId ?? rpId),
      Buffer.from([flags]),
      counter,
      ...(attested === undefined ? [] : [attested]),
    ]);
  }

  /** Makes a Passkey, as `navigator.credentials.create` does. */
  create(options: CreationOptions, lies: Lies = {}): PasskeyRegistration {
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const { x = "", y = "" } = publicKey.export({ format: "jwk" });
    const id = randomBytes(32);
    const credential: Credential = {
      id,
      rpId: options.rp.id ?? "",
      userHandle: options.user.id,
      privateKey,
      signCount: 0,
    };
    this.credentials.push(credential);
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(id.length);
    const attested = Buffer.concat([
      Buffer.alloc(16), // The AAGUID: it does not say what it is.
      idLength,
      id,
      // The COSE key: EC2, ES256, P-256, x and y.
      cbor(
        new Map<number, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, new Uint8Array(Buffer.from(x, "base64url"))],
          [-3, new Uint8Array(Buffer.from(y, "base64url"))],
        ]),
      ),
    ]);
    const authData = this.#authenticatorData(
      credential.rpId,
      0,
      lies,
      attested,
    );
    return {
      id: base64url(id),
      rawId: base64url(id),
      type: "public-key",
      response: {
        clientDataJSON: base64url(
          this.#clientData("webauthn.create", options.challenge, lies),
        ),
        attestationObject: base64url(
          cbor(
            new Map<string, unknown>([
              ["fmt", lies.attestation?.fmt ?? "none"],
              ["attStmt", lies.attestation?.attStmt ?? new Map()],
              ["authData", new Uint8Array(authData)],
            ]),
          ),
        ),
        transports: this.#transports,
      },
    };
  }

  /**
   * Signs in, as `navigator.credentials.get` does: with its newest Passkey
   * for the relying party, or `credential`.
   */
  get(
    options: RequestOptions,
    lies: Lies = {},
    credential = this.credentials.findLast(({ rpId }) => rpId === options.rpId),
  ): PasskeyAssertion {
    if (credential === undefined) {
      throw new Error(`No Passkey here is for ${options.rpId ?? "nowhere"}.`);
    }
    if (this.#counts) {
      credential.signCount += 1;
    }
    const clientData = this.#clientData(
      "webauthn.get",
      options.challenge,
      lies,
    );
    const authData = this.#authenticatorData(
      credential.rpId,
      credential.signCount,
      lies,
    );
    return {
      id: base64url(credential.id),
      rawId: base64url(credential.id),
      type: "public-key",
      response: {
        clientDataJSON: base64url(clientData),
        authenticatorData: base64url(authData),
        signature: base64url(
          sign(
            "sha256",
            Buffer.concat([authData, sha256(clientData)]),
            credential.privateKey,
          ),
        ),
        userHandle: lies.userHandle ?? credential.userHandle,
      },
    };
  }
}
