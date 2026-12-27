import type { ChangedBy, ConfigChange, EventOfType } from "./schema.ts";

// What a `config.changed` event records of each setting it names (PRD
// FR-178): its value before and after. A credential's value never: it is
// "changed, value hidden". Nor a long text's: a value longer than
// `maxShownValueLength` characters is recorded by its length alone.
//
// Every publisher builds its changes here, so the rules hold everywhere:
// `settingChange` for one setting, `settingChanges` for the settings that
// differ between two objects, `hiddenChange` for a credential (a Floor
// Secret, say, whose name and Stages may show but never its value), and
// `configChanged` for the event. Zod-free, so the web app can use it.

/** The longest value recorded; a longer one is recorded by its length. */
export const maxShownValueLength = 500;

/**
 * The last parts of a setting's key that name a credential: its value is
 * always hidden, whatever the publisher passed.
 */
const credentialNames = new Set([
  "token",
  "tokens",
  "accesstoken",
  "refreshtoken",
  "secret",
  "secrets",
  "clientsecret",
  "webhooksecret",
  "password",
  "privatekey",
  "apikey",
  "key",
  "credential",
  "credentials",
]);

/**
 * Whether the setting `key` holds a credential, so its value is never
 * recorded: one whose last part names one (`webhooks.secret`,
 * `connections.ops.token`), or a Floor Secret itself (`secrets.NAME`; its
 * `secrets.NAME.value` too; its
 * `secrets.NAME.stages` are not one).
 */
export function isCredentialKey(key: string): boolean {
  const parts = key.split(".");
  const last = (parts.at(-1) ?? "").replaceAll(/[-_]/g, "").toLowerCase();
  return (
    credentialNames.has(last) ||
    (parts[0] === "secrets" &&
      (parts.length === 2 || (parts.length === 3 && parts[2] === "value")))
  );
}

/** A credential's change: "changed, value hidden". */
export const hiddenChange = (key: string): ConfigChange => ({
  key,
  hidden: true,
});

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** `value` as JSON: undefined is null, a Date its ISO time. */
const asJson = (value: unknown): Json => {
  if (value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  // A function or symbol has no JSON: it is none.
  const json = JSON.stringify(value) as string | undefined;
  return JSON.parse(json ?? "null") as Json;
};

/** A value's length: a text's characters, anything else's as JSON. */
export const valueLength = (value: Json): number =>
  value === null
    ? 0
    : typeof value === "string"
      ? value.length
      : JSON.stringify(value).length;

/**
 * One setting's change, from `before` to `after` (undefined, or null, for
 * none). Hidden when `credential` is set or the key names a credential;
 * by length alone when either value is longer than `maxShownValueLength`.
 */
export function settingChange(
  key: string,
  before: unknown,
  after: unknown,
  options: { readonly credential?: boolean } = {},
): ConfigChange {
  if (options.credential === true || isCredentialKey(key)) {
    return hiddenChange(key);
  }
  const from = asJson(before);
  const to = asJson(after);
  const lengths = { before: valueLength(from), after: valueLength(to) };
  return lengths.before > maxShownValueLength ||
    lengths.after > maxShownValueLength
    ? { key, characters: lengths }
    : { key, before: from, after: to };
}

/** Whether two values are the same, as JSON. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(asJson(a)) === JSON.stringify(asJson(b));

/** The value at `path` (`tokenCaps.daily`, say) in `value`. */
export const valueAt = (value: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (found, part) =>
        found !== null && typeof found === "object"
          ? (found as Record<string, unknown>)[part]
          : undefined,
      value,
    );

/**
 * The changes to the settings `keys` from `before` to `after`, each key a
 * path into both (`tokenCaps.daily`, say) and named with `prefix` before
 * it. Those in `credentials` are hidden. Each key is recorded whether its
 * value differs or not: callers pass the keys that changed.
 */
export function settingChanges(
  before: unknown,
  after: unknown,
  keys: readonly string[],
  options: {
    readonly prefix?: string;
    readonly credentials?: readonly string[];
  } = {},
): ConfigChange[] {
  const prefix = options.prefix ?? "";
  return keys.map((key) =>
    settingChange(
      `${prefix}${key}`,
      valueAt(before, key),
      valueAt(after, key),
      { credential: options.credentials?.includes(key) ?? false },
    ),
  );
}

/** What a `config.changed` event is about. */
export interface ConfigChangeSubject {
  readonly scope: EventOfType<"config.changed">["scope"];
  readonly floorId?: string | undefined;
  readonly agentId?: string | undefined;
  /** Which AI Account, Combo or model mapping, by id. */
  readonly subjectId?: string | undefined;
  /**
   * Who made the change; when absent, the bus records whoever's session
   * (or the Manager's turn) it was made in, or `system`.
   */
  readonly by?: ChangedBy | undefined;
}

/** A `config.changed` event for `changes`, naming each changed key. */
export function configChanged(
  subject: ConfigChangeSubject,
  changes: readonly ConfigChange[],
): EventOfType<"config.changed"> {
  return {
    type: "config.changed",
    version: 1,
    scope: subject.scope,
    ...(subject.floorId === undefined ? {} : { floorId: subject.floorId }),
    ...(subject.agentId === undefined ? {} : { agentId: subject.agentId }),
    ...(subject.subjectId === undefined
      ? {}
      : { subjectId: subject.subjectId }),
    keys: [...new Set(changes.map(({ key }) => key))],
    changes: [...changes],
    ...(subject.by === undefined ? {} : { by: subject.by }),
  };
}

/** The Manager, as `by` names it. */
export const byManager: ChangedBy = { kind: "manager" };
/** AI Office itself, as `by` names it. */
export const bySystem: ChangedBy = { kind: "system" };

/**
 * `by` as one string, for filtering: `manager`, `system`,
 * `password:<label>` or `api_key:<name>`.
 */
export const changedByToken = (by: ChangedBy): string =>
  by.kind === "manager" || by.kind === "system"
    ? by.kind
    : `${by.kind}:${by.name}`;

/** A `changedByToken` read back; undefined when it is not one. */
export function changedByOf(token: string): ChangedBy | undefined {
  if (token === "manager" || token === "system") {
    return { kind: token };
  }
  const separator = token.indexOf(":");
  const kind = token.slice(0, separator);
  const name = token.slice(separator + 1);
  return separator !== -1 &&
    name !== "" &&
    (kind === "password" || kind === "api_key")
    ? { kind, name }
    : undefined;
}
