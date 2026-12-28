import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import {
  createRedactor,
  hookWebhookPath,
  maxHookWebhookBytes,
  maxHookWebhookCharacters,
  type HookWebhook,
  type HookWebhookInput,
  type Redactor,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import type { FloorStore } from "../floors/store.ts";
import type { PaidFeatures } from "../paid-features/paid-features.ts";
import type { HookRunner } from "./runner.ts";
import type { HookStore, HookWebhookRecord } from "./store.ts";

// The signed webhooks that start a Hook (Webhook Hooks PRD, FR-748 to
// FR-752 and FR-755; ADR 0044). Each such Hook has an address nobody can
// guess, and a secret its sender signs with. Anyone can post to it, so:
//
// - an address nobody has, a Hook that is off, one on an archived Floor, and
//   every one while Webhook Hooks are off, are told apart by nothing in the
//   answer. The card alone says why.
// - a delivery is believed only for the HMAC-SHA256 of its bytes exactly as
//   sent, in the header the Owner named, in hex or base64, with or without a
//   prefix, compared in constant time. That comes before the body is read
//   as anything, text included.
// - the same signature within 24 hours starts nothing more, however it is
//   written.
//
// What is believed is given to the Hook's runner as text, redacted and then
// cut short, and is still nobody's instructions. No header is given on, and
// no body is logged, or kept but in an event waiting for Work Hours.

/** What a secret is sealed for: it opens only in its Hook's row. */
export const hookWebhookSecretContext = (hookId: string): string =>
  `hook_webhooks.${hookId}.secret`;

/** How long a signature is remembered (FR-751). */
const rememberMs = 24 * 60 * 60 * 1000;

/** What came of a delivery; `off` and `unknown` are answered alike. */
export type HookWebhookOutcome =
  /** Believed: it may have started a run, which its sender is not told. */
  | { readonly status: "taken"; readonly hookId: number }
  /** Nothing is here, or nothing that is on. */
  | { readonly status: "not_here" }
  /** Its signature is missing or wrong. */
  | { readonly status: "refused"; readonly hookId: number }
  /** Rightly signed, and not text. */
  | { readonly status: "not_text"; readonly hookId: number };

export interface HookWebhooks {
  /** A delivery to `address`, its body as the bytes that came. */
  receive(delivery: {
    readonly address: string;
    readonly header: (name: string) => string | undefined;
    readonly body: Buffer;
  }): Promise<HookWebhookOutcome>;
  /** Notes that one to `address` was refused for its size, unread. */
  tooLarge(address: string): Promise<void>;
  /**
   * Gives a Hook its secret and header, and an address the first time. The
   * secret AI Office made, or null; `no_secret` when it has none to keep.
   */
  set(
    hookId: number,
    input: HookWebhookInput,
  ): Promise<{ readonly secret: string | null } | "no_secret">;
  /** What the card shows of it (FR-756); undefined without a secret. */
  view(hookId: number): Promise<HookWebhook | undefined>;
  /** Tells the redactor every secret kept, as AI Office starts. */
  registerSecrets(): Promise<void>;
}

export interface HookWebhooksOptions {
  readonly store: HookStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly encryptor: Encryptor;
  readonly runner: Pick<HookRunner, "webhookArrived">;
  readonly paidFeatures: Pick<PaidFeatures, "isOn">;
  readonly redactor?: Redactor;
  /** AI Office's own address, before each Hook's. */
  readonly publicUrl: string;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

/**
 * The 32 bytes of a signature as a service writes it: hex or base64 (or
 * base64url), alone or after a prefix such as `sha256=`. Undefined for
 * anything else, a header sent twice among them.
 */
export function signatureOf(value: string | undefined): Buffer | undefined {
  if (value === undefined || value.length > 200) {
    return undefined;
  }
  const written =
    /^\s*(?:[A-Za-z][A-Za-z0-9_-]{0,30}\s*[=:]\s*)?([0-9A-Fa-f]{64}|[A-Za-z0-9+/_-]{43}=?)\s*$/.exec(
      value,
    )?.[1];
  if (written === undefined) {
    return undefined;
  }
  const bytes = Buffer.from(
    written,
    // `base64` reads base64url as well.
    written.length === 64 ? "hex" : "base64",
  );
  return bytes.length === 32 ? bytes : undefined;
}

/** The body as text; undefined when it is not. */
function textOf(body: Buffer): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

export function createHookWebhooks(options: HookWebhooksOptions): HookWebhooks {
  const { store, encryptor } = options;
  const now = options.now ?? (() => new Date());
  const redactor = options.redactor ?? createRedactor();

  const openSecret = (webhook: HookWebhookRecord): string | undefined => {
    try {
      const secret = encryptor.decrypt(
        webhook.secret,
        hookWebhookSecretContext(String(webhook.hookId)),
      );
      redactor.register(secret);
      return secret;
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  };

  /** Notes why one was refused; answered without waiting, so alike. */
  const refused = (hookId: number, reason: string): void => {
    void store.noteRefused(hookId, now(), reason).catch((error: unknown) => {
      options.onError?.(error);
    });
  };

  return {
    async receive({ address, header, body }) {
      const [found, paid] = await Promise.all([
        store.webhookAt(address),
        options.paidFeatures.isOn("webhook_hooks"),
      ]);
      if (found === undefined) {
        return { status: "not_here" };
      }
      const { webhook, hook } = found;
      const floor = await options.floors.get(hook.floorId);
      if (!paid || !hook.enabled || floor?.archivedAt !== null) {
        refused(
          hook.id,
          !paid
            ? "Webhook Hooks were off, under Paid Features."
            : !hook.enabled
              ? "The Hook was off."
              : "The Floor was archived.",
        );
        return { status: "not_here" };
      }
      const secret = openSecret(webhook);
      if (secret === undefined) {
        refused(hook.id, "Its secret could not be opened: replace it.");
        return { status: "not_here" };
      }
      const signed = createHmac("sha256", secret).update(body).digest();
      const written = header(webhook.header);
      const given = signatureOf(written);
      if (given === undefined || !timingSafeEqual(given, signed)) {
        refused(
          hook.id,
          written === undefined
            ? `It had no ${webhook.header} header.`
            : given === undefined
              ? `Its ${webhook.header} header held no HMAC-SHA256 signature in hex or base64.`
              : "Its signature did not match the secret.",
        );
        return { status: "refused", hookId: hook.id };
      }
      // Believed. Only now is it read as anything.
      const text = textOf(body);
      if (text === undefined) {
        refused(hook.id, "Its body was not JSON or text.");
        return { status: "not_text", hookId: hook.id };
      }
      const at = now();
      await store.noteDelivery(hook.id, at);
      const isNew = await store.takeSignature(
        hook.id,
        // Of its bytes, so the same one in hex and in base64 is one.
        createHash("sha256").update(signed).digest("hex"),
        at,
        new Date(at.getTime() - rememberMs),
      );
      if (isNew) {
        // Redacted whole, then cut, so no half of a credential is left.
        const clean = redactor.redactText(text);
        options.runner.webhookArrived(hook.floorId, {
          hookId: hook.id,
          body: clean.slice(0, maxHookWebhookCharacters),
          cut: clean.length > maxHookWebhookCharacters,
        });
      }
      return { status: "taken", hookId: hook.id };
    },

    async tooLarge(address) {
      const found = await store.webhookAt(address);
      if (found !== undefined) {
        refused(
          found.hook.id,
          `Its body was larger than ${String(maxHookWebhookBytes / 1024)} KB.`,
        );
      }
    },

    async set(hookId, input) {
      const kept = await store.webhook(hookId);
      const made =
        input.secret.from === "made"
          ? randomBytes(32).toString("base64url")
          : null;
      const secret = input.secret.from === "owner" ? input.secret.value : made;
      if (secret === null && kept === undefined) {
        return "no_secret";
      }
      if (secret !== null) {
        redactor.register(secret);
      }
      await store.putWebhook({
        hookId,
        address: kept?.address ?? randomBytes(32).toString("base64url"),
        header: input.header,
        secret:
          secret === null
            ? (kept?.secret ?? "")
            : encryptor.encrypt(
                secret,
                hookWebhookSecretContext(String(hookId)),
              ),
      });
      return { secret: made };
    },

    async view(hookId) {
      const webhook = await store.webhook(hookId);
      return webhook === undefined
        ? undefined
        : {
            url: `${options.publicUrl.replace(/\/+$/, "")}${hookWebhookPath}/${webhook.address}`,
            header: webhook.header,
            lastDeliveryAt: webhook.lastDeliveryAt?.toISOString() ?? null,
            lastRefusedAt: webhook.lastRefusedAt?.toISOString() ?? null,
            lastRefusedReason: webhook.lastRefusedReason,
          };
    },

    async registerSecrets() {
      for (const webhook of await store.webhooks()) {
        openSecret(webhook);
      }
    },
  };
}
