import {
  configChanged,
  hiddenChange,
  settingChange,
  type EventBus,
  type StoredEvent,
} from "@ai-office/events";

// Changes to how the Owner signs in (A1-5, PRD FR-52): an Owner password
// set, added, replaced or removed, TOTP turned on or off, and a Passkey
// added, renamed or removed (FR-397). Each is a `config.changed` in the
// `security` scope, naming what changed: never a password, a secret, a
// code or a key. A password's change is hidden; TOTP's is on or off; a
// Passkey's is its name.

export type SignInChange =
  | "ownerPasswords.firstSet"
  | "ownerPasswords.added"
  | "ownerPasswords.replaced"
  | "ownerPasswords.removed"
  | "totp.enabled"
  | "totp.disabled";

/** Publishes `change` for the Activity Feed. */
export const signInChanged = (
  events: EventBus,
  change: SignInChange,
): Promise<StoredEvent> =>
  events.publish(
    configChanged({ scope: "security" }, [
      change === "totp.enabled" || change === "totp.disabled"
        ? settingChange(
            change,
            change === "totp.disabled",
            change === "totp.enabled",
          )
        : hiddenChange(change),
    ]),
  );

/**
 * Publishes a Passkey's change, by its name before and after: null before
 * it was added, and once it is removed.
 */
export const passkeyChanged = (
  events: EventBus,
  before: string | null,
  after: string | null,
): Promise<StoredEvent> =>
  events.publish(
    configChanged({ scope: "security" }, [
      settingChange(
        before === null
          ? "passkeys.added"
          : after === null
            ? "passkeys.removed"
            : "passkeys.renamed",
        before,
        after,
      ),
    ]),
  );
