// The checks of `.env` (Doctor PRD, FR-691, FR-694): each required setting
// is there and has the right shape, the others have the right shape, and
// none is unknown. They are the server's own rules (`apps/server/src/config.ts`)
// written again without what AI Office installs, and `settings.test.ts` holds
// the two together. No message holds a setting's value, or part of one.
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { parseEnv } from "node:util";

import {
  parseVersionedEncryptionKey,
  type EncryptorOptions,
  type VersionedKey,
} from "../packages/shared/src/crypto.ts";
import { checkOf, type CheckResult } from "./results.ts";

/** How AI Office is run here: `pnpm dev`, or docker compose. */
export type Mode = "dev" | "compose";

const group = ".env";
const guide = "docs/guide/running.md";

/** The settings whose values are secrets. */
export const secretSettings = [
  "DATABASE_URL",
  "POSTGRES_PASSWORD",
  "SESSION_SECRET",
  "ENCRYPTION_KEY",
  "RETIRED_ENCRYPTION_KEYS",
  "PROXY_SECRET",
] as const;

export type Settings = Readonly<Record<string, string>>;

export interface SettingsFile {
  readonly found: boolean;
  /** Every name in `.env`, whatever its value. */
  readonly names: readonly string[];
  /** What AI Office would read: the environment's over the file's. */
  readonly values: Settings;
  /** The names `.env.example` lists. */
  readonly known: readonly string[];
}

const parsed = (text: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(parseEnv(text)).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );

export async function readSettings(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<SettingsFile> {
  const known = Object.keys(
    parsed(await readFile(join(root, ".env.example"), "utf8")),
  );
  const file = await readFile(join(root, ".env"), "utf8").then(
    parsed,
    () => undefined,
  );
  const values = {
    ...file,
    ...Object.fromEntries(
      known.flatMap((name) => {
        const value = env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
  };
  return {
    found: file !== undefined,
    names: Object.keys(file ?? {}),
    // An empty one counts as unset, as the server has it.
    values: Object.fromEntries(
      Object.entries(values).filter(([, value]) => value !== ""),
    ),
    known,
  };
}

/** Every secret in the settings, in each form one might be written. */
export function secretsIn(values: Settings): string[] {
  const password = urlOf(values["DATABASE_URL"])?.password ?? "";
  let decoded = password;
  try {
    decoded = decodeURIComponent(password);
  } catch {
    // Not percent-encoded: as it is written.
  }
  return [
    ...secretSettings.map((name) => values[name] ?? ""),
    ...(values["RETIRED_ENCRYPTION_KEYS"] ?? "").split(","),
    ...[values["ENCRYPTION_KEY"] ?? ""].map((key) =>
      key.slice(key.indexOf(":") + 1),
    ),
    password,
    decoded,
  ]
    .map((secret) => secret.trim())
    .filter((secret) => secret.length >= 12);
}

function urlOf(value: string | undefined): URL | undefined {
  return value !== undefined && URL.canParse(value)
    ? new URL(value)
    : undefined;
}

const keyOf = (value: string): VersionedKey | undefined => {
  try {
    return parseVersionedEncryptionKey(value);
  } catch {
    return undefined;
  }
};

const retiredKeys = (values: Settings): (VersionedKey | undefined)[] =>
  (values["RETIRED_ENCRYPTION_KEYS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map(keyOf);

/** The keys that open what AI Office sealed; undefined without a good one. */
export function keyringOf(values: Settings): EncryptorOptions | undefined {
  const current = keyOf(values["ENCRYPTION_KEY"] ?? "");
  if (current === undefined) {
    return undefined;
  }
  const retired = retiredKeys(values).filter((key) => key !== undefined);
  return {
    keys: new Map(
      [...retired, current].map(({ version, key }) => [version, key]),
    ),
    currentKeyVersion: current.version,
  };
}

export const portOf = (
  value: string | undefined,
  fallback: number,
): number | undefined => {
  if (value === undefined) {
    return fallback;
  }
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535
    ? port
    : undefined;
};

const isAddressOrRange = (entry: string): boolean => {
  const [address = "", prefix, ...rest] = entry.trim().split("/");
  const family = isIP(address);
  return (
    family !== 0 &&
    rest.length === 0 &&
    (prefix === undefined ||
      (/^\d+$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)))
  );
};

const isHttp = (value: string): boolean =>
  ["http:", "https:"].includes(urlOf(value)?.protocol ?? "") &&
  /^https?:\/\//i.test(value);
const isPort = (value: string): boolean => portOf(value, 0) !== undefined;
const isDockerNetwork = (value: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
const internalHosts = (value: string): string[] =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

/** The shape of each setting that has one, and what it must be. */
const shapes: Readonly<
  Record<
    string,
    { readonly fits: (value: string) => boolean; readonly must: string }
  >
> = {
  PORT: { fits: isPort, must: "must be a port number" },
  GATEWAY_PORT: { fits: isPort, must: "must be a port number" },
  AI_OFFICE_PORT: { fits: isPort, must: "must be a port number" },
  PUBLIC_URL: { fits: isHttp, must: "must be an http:// or https:// URL" },
  GITHUB_API_URL: { fits: isHttp, must: "must be an http:// or https:// URL" },
  SANDBOX_GATEWAY_URL: {
    fits: isHttp,
    must: "must be an http:// or https:// URL",
  },
  EXCHANGE_RATES_URL: {
    fits: (value) => value === "off" || isHttp(value),
    must: "must be an http:// or https:// URL, or off",
  },
  LOG_LEVEL: {
    fits: (value) =>
      ["fatal", "error", "warn", "info", "debug", "trace", "silent"].includes(
        value,
      ),
    must: "must be one of fatal, error, warn, info, debug, trace, silent",
  },
  TRUST_PROXY: {
    fits: (value) =>
      /^\d+$/.test(value) && Number(value) >= 1
        ? true
        : value.split(",").every(isAddressOrRange),
    must: "must be a hop count (1 or more) or a comma-separated list of IP addresses and CIDR ranges",
  },
  PROXY_SECRET: {
    fits: (value) => value.length >= 32,
    must: "is too short: it must be at least 32 characters",
  },
  RETIRED_ENCRYPTION_KEYS: {
    fits: (value) =>
      !retiredKeys({ RETIRED_ENCRYPTION_KEYS: value }).includes(undefined),
    must: "must be the keys ENCRYPTION_KEY replaced, separated by commas, each as it was written",
  },
  SANDBOX_NETWORK: {
    fits: isDockerNetwork,
    must: "must be a Docker network's name",
  },
  PREVIEW_NETWORK: {
    fits: isDockerNetwork,
    must: "must be a Docker network's name",
  },
  PREVIEW_RELAY: {
    fits: (value) => /^[A-Za-z0-9.-]+:\d{1,5}$/.test(value),
    must: "must be a host and a port",
  },
  ALLOWED_INTERNAL_HOSTS: {
    fits: (value) =>
      internalHosts(value).length <= 50 &&
      internalHosts(value).every((host) =>
        /^(?:\.?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|[0-9a-f:]*:[0-9a-f:.]+)$/i.test(
          host,
        ),
      ),
    must: "must name at most 50 hosts, domains or IP addresses, without ports, separated by commas",
  },
  DOCKER_GID: {
    fits: (value) => /^\d+$/.test(value),
    must: "must be a group's numeric ID",
  },
  AI_OFFICE_PREVIEW_TLS: {
    fits: (value) => ["on_demand", "files"].includes(value),
    must: "must be on_demand or files",
  },
};

/** Settings only docker compose reads, or that it sets itself. */
const onlyCompose = new Set(["AI_OFFICE_PORT", "DOCKER_GID"]);
const setByCompose = new Set([
  "PORT",
  "GATEWAY_PORT",
  "SANDBOX_GATEWAY_URL",
  "SANDBOX_NETWORK",
  "PREVIEW_NETWORK",
  "PREVIEW_RELAY",
  "EXCHANGE_RATES_URL",
]);

/** The public samples in `.env.example` (`developmentSecrets` in the server). */
export const samples = {
  SESSION_SECRET: "development-only-session-secret-change-me",
  ENCRYPTION_KEY: "ZGV2LW9ubHktYWktb2ZmaWNlLWVuY3J5cHRpb24ta3k=",
  POSTGRES_PASSWORD: "devpassword",
} as const;

const isThisMachine = (name: string): boolean => {
  const bare = name.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare === "::1" ||
    /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(bare)
  );
};

/** The settings that serve AI Office beyond this machine, by name. */
function servedBeyond(values: Settings, mode: Mode): string[] {
  const address =
    mode === "compose"
      ? "AI_OFFICE_BIND_ADDRESS"
      : values["PUBLISHED_ADDRESS"] === undefined
        ? "HOST"
        : "PUBLISHED_ADDRESS";
  const publicUrl = urlOf(values["PUBLIC_URL"]);
  return [
    ...(isThisMachine(values[address] ?? "127.0.0.1") ? [] : [address]),
    ...(publicUrl === undefined || isThisMachine(publicUrl.hostname)
      ? []
      : ["PUBLIC_URL"]),
    ...(values["TRUST_PROXY"] === undefined ? [] : ["TRUST_PROXY"]),
  ];
}

const makeSecret =
  "Make one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"";
const makeKey =
  "Make one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"";
/** Replacing the key any other way loses everything sealed with it. */
const replacingKey = `If AI Office has run with another key, put that one back, or follow "Replacing ENCRYPTION_KEY" in ${guide}: a new key alone cannot open what the old one sealed.`;

export function checkSettings(file: SettingsFile, mode: Mode): CheckResult[] {
  const { values } = file;
  const results: CheckResult[] = [];
  const start = checkOf(group, "env-file", ".env");
  results.push(
    file.found
      ? start.ok("It is there.")
      : start.problem(
          "There is no .env, so AI Office has no settings.",
          "Copy the example, which works for development as it is: cp .env.example .env",
        ),
  );

  const beyond = servedBeyond(values, mode);
  const retired = retiredKeys(values).filter((key) => key !== undefined);
  /** What is wrong with a required setting's value; undefined when nothing. */
  const wrong: Readonly<Record<string, (value: string) => string | undefined>> =
    {
      DATABASE_URL: (value) =>
        ["postgres:", "postgresql:"].includes(urlOf(value)?.protocol ?? "")
          ? undefined
          : "It must be a postgres:// or postgresql:// URL.",
      POSTGRES_PASSWORD: (value) =>
        // Compose puts it in a connection URL as it is.
        /^[A-Za-z0-9._~!$&'()*+,;=-]+$/.test(value)
          ? undefined
          : "It goes into a connection URL as it is, and has a character that does not suit one.",
      SESSION_SECRET: (value) =>
        value.length >= 32
          ? undefined
          : "It is too short: it must be at least 32 characters.",
      ENCRYPTION_KEY: (value) => {
        const key = keyOf(value);
        if (key === undefined) {
          return "It is the wrong length or shape: it must be 32 random bytes, base64-encoded, after its key version and a colon (2:<key>) once it has replaced another.";
        }
        const versions = retired.map(({ version }) => version);
        const keys = [...retired, key].map((each) =>
          each.key.toString("base64"),
        );
        return new Set(versions).size < versions.length
          ? "RETIRED_ENCRYPTION_KEYS must give each key a key version of its own."
          : new Set(keys).size < keys.length
            ? "RETIRED_ENCRYPTION_KEYS must not hold ENCRYPTION_KEY, nor one key twice."
            : key.version <= Math.max(0, ...versions)
              ? `Its key version must be after every retired one: write it as ${String(Math.max(...versions) + 1)}:<the new key>.`
              : undefined;
      },
    };
  const fixes: Readonly<Record<string, string>> = {
    DATABASE_URL:
      "Set DATABASE_URL in .env. The development database's is in .env.example.",
    POSTGRES_PASSWORD:
      "Set POSTGRES_PASSWORD in .env to letters and digits: openssl rand -hex 24. For a database that already exists, change its user's password too (ALTER USER).",
    SESSION_SECRET: `${makeSecret} Replacing it signs everyone out.`,
    ENCRYPTION_KEY: `${makeKey} ${replacingKey}`,
  };
  const sampleOf: Readonly<Record<string, boolean>> = {
    SESSION_SECRET: values["SESSION_SECRET"] === samples.SESSION_SECRET,
    ENCRYPTION_KEY:
      keyOf(values["ENCRYPTION_KEY"] ?? "")?.key.toString("base64") ===
      samples.ENCRYPTION_KEY,
    POSTGRES_PASSWORD:
      values["POSTGRES_PASSWORD"] === samples.POSTGRES_PASSWORD,
    DATABASE_URL:
      urlOf(values["DATABASE_URL"])?.password === samples.POSTGRES_PASSWORD,
  };
  const required = [
    mode === "compose" ? "POSTGRES_PASSWORD" : "DATABASE_URL",
    "SESSION_SECRET",
    "ENCRYPTION_KEY",
  ];
  for (const name of required) {
    const check = checkOf(group, `setting-${name}`, name);
    const value = values[name];
    const fix = fixes[name] ?? "";
    const problem =
      value === undefined
        ? "It is required, and is missing."
        : wrong[name]?.(value);
    results.push(
      problem !== undefined
        ? check.problem(problem, fix)
        : sampleOf[name] === true && beyond.length > 0
          ? check.problem(
              `It is the public sample from .env.example, which AI Office refuses once it is served beyond this machine (${beyond.join(", ")}).`,
              fix,
            )
          : check.ok(
              sampleOf[name] === true
                ? "It is there: the public sample, which is for development on this machine only."
                : "It is there, and has the right shape.",
            ),
    );
  }

  const problems: CheckResult[] = [];
  const bad = (name: string, message: string) => {
    problems.push(
      checkOf(group, `setting-${name}`, name).problem(
        message,
        `Correct ${name} in .env, or leave it empty for its default. .env.example describes it.`,
      ),
    );
  };
  for (const [name, { fits, must }] of Object.entries(shapes)) {
    const value = values[name];
    const read =
      mode === "compose" ? !setByCompose.has(name) : !onlyCompose.has(name);
    if (value !== undefined && read && !fits(value)) {
      bad(name, `It ${must}.`);
    }
  }
  if (
    mode === "dev" &&
    portOf(values["PORT"], 3046) !== undefined &&
    portOf(values["PORT"], 3046) === portOf(values["GATEWAY_PORT"], 3047)
  ) {
    bad("GATEWAY_PORT", "It must differ from PORT.");
  }
  if (
    (values["TRUST_PROXY"] === undefined) !==
    (values["PROXY_SECRET"] === undefined)
  ) {
    bad(
      values["TRUST_PROXY"] === undefined ? "TRUST_PROXY" : "PROXY_SECRET",
      "TRUST_PROXY and PROXY_SECRET must be set together, or neither.",
    );
  }
  results.push(
    ...(problems.length > 0
      ? problems
      : [
          checkOf(group, "settings-shape", "Other settings").ok(
            "Each one that is set has the right shape.",
          ),
        ]),
    unknownSettings(file),
  );
  return results;
}

/** A name fit to be shown: a stray line of a pasted key is a "name" too. */
const isSettingName = (name: string): boolean =>
  /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name) && name.length <= 40;

function unknownSettings({ names, known }: SettingsFile): CheckResult {
  const check = checkOf(group, "settings-unknown", "Unknown settings");
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length === 0) {
    return check.ok("There are none.");
  }
  const shown = unknown.filter(isSettingName);
  const others = unknown.length - shown.length;
  const github = shown.some((name) => name.startsWith("GITHUB_"));
  return check.warning(
    `AI Office does not read ${[
      ...shown,
      ...(others === 0
        ? []
        : [
            `${String(others)} more whose ${others === 1 ? "name is" : "names are"} not shown, as ${others === 1 ? "it does" : "they do"} not look like ${others === 1 ? "a setting's" : "settings'"}`,
          ]),
    ].join(", ")}.`,
    `Check the spelling against .env.example, or remove what is not needed from .env.${github ? " GitHub Apps and access tokens are added in Floor Settings, not here." : ""}`,
  );
}
