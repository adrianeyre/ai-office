import { afterEach, describe, expect, it } from "vitest";

import {
  ConfigError,
  developmentSecrets,
  loadConfig,
  secretConfigKeys,
} from "../apps/server/src/config.ts";
import {
  checkSettings,
  readSettings,
  samples,
  secretSettings,
  type Mode,
} from "./settings.ts";
import { cloneWith, goodSettings } from "./testing.ts";

const clones: { remove(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(clones.splice(0).map((clone) => clone.remove()));
});

const check = async (
  settings: Parameters<typeof cloneWith>[0],
  mode: Mode = "dev",
  env: Record<string, string> = {},
) => {
  const clone = await cloneWith(settings);
  clones.push(clone);
  return checkSettings(await readSettings(clone.root, env), mode);
};
const statusOf = (results: Awaited<ReturnType<typeof check>>) =>
  Object.fromEntries(results.map(({ id, status }) => [id, status]));

const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");

describe(".env", () => {
  it("is OK with every required setting", async () => {
    for (const mode of ["dev", "compose"] as const) {
      const results = await check(goodSettings, mode);
      expect(new Set(results.map(({ status }) => status)), mode).toEqual(
        new Set(["ok"]),
      );
    }
  });

  it("is a Problem when it is missing, with each required setting", async () => {
    expect(statusOf(await check(undefined))).toMatchObject({
      "env-file": "problem",
      "setting-DATABASE_URL": "problem",
      "setting-SESSION_SECRET": "problem",
      "setting-ENCRYPTION_KEY": "problem",
    });
    expect(statusOf(await check(undefined, "compose"))).toHaveProperty(
      "setting-POSTGRES_PASSWORD",
      "problem",
    );
  });

  it("reads the environment too, as AI Office does", async () => {
    expect(statusOf(await check(undefined, "dev", goodSettings))).toMatchObject(
      {
        "setting-DATABASE_URL": "ok",
        "setting-SESSION_SECRET": "ok",
        "setting-ENCRYPTION_KEY": "ok",
      },
    );
  });

  it("says that a 16-byte ENCRYPTION_KEY must be 32, how to make one, and what replacing it needs, without showing it (scenario 2)", async () => {
    const short = Buffer.alloc(16, 9).toString("base64");
    const found = (
      await check({ ...goodSettings, ENCRYPTION_KEY: short })
    ).find(({ id }) => id === "setting-ENCRYPTION_KEY");
    expect(found).toMatchObject({ status: "problem" });
    expect(found?.message).toContain("32 random bytes");
    expect(found?.fix).toContain("randomBytes(32)");
    expect(found?.fix).toContain("Replacing ENCRYPTION_KEY");
    expect(JSON.stringify(found)).not.toContain(short);
  });

  it("warns of a setting it does not know, by name", async () => {
    const results = await check({
      ...goodSettings,
      SESION_SECRET: "typed-wrong-value",
      GITHUB_APP_ID: "12345",
    });
    const unknown = results.find(({ id }) => id === "settings-unknown");
    expect(unknown).toMatchObject({ status: "warning" });
    expect(unknown?.message).toContain("GITHUB_APP_ID, SESION_SECRET");
    expect(unknown?.fix).toContain("Floor Settings");
  });
});

describe("the server's own rules (apps/server/src/config.ts)", () => {
  const rejects = (env: Record<string, string>): boolean => {
    try {
      loadConfig(env);
      return false;
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return true;
    }
  };

  // One of each shape that is right, and those that are wrong.
  const cases: [name: string, value: string][] = [
    ["DATABASE_URL", "postgresql://a:b@db/x"],
    ["DATABASE_URL", "mysql://a:b@db/x"],
    ["DATABASE_URL", "not a url"],
    ["SESSION_SECRET", "x".repeat(31)],
    ["SESSION_SECRET", "x".repeat(32)],
    ["ENCRYPTION_KEY", "short"],
    ["ENCRYPTION_KEY", `2:${key(3)}`],
    ["ENCRYPTION_KEY", `0:${key(3)}`],
    ["RETIRED_ENCRYPTION_KEYS", key(1)],
    ["RETIRED_ENCRYPTION_KEYS", "nonsense"],
    ["PORT", "0"],
    ["PORT", "3000"],
    ["PORT", "3047"],
    ["PORT", "65536"],
    ["PORT", "http"],
    ["GATEWAY_PORT", "3046"],
    ["GATEWAY_PORT", "1.5"],
    ["PUBLIC_URL", "http://localhost:3045"],
    ["PUBLIC_URL", "ftp://office"],
    ["PUBLIC_URL", "office"],
    ["TRUST_PROXY", "1"],
    ["PROXY_SECRET", "p".repeat(40)],
    ["LOG_LEVEL", "loud"],
    ["LOG_LEVEL", "debug"],
    ["GITHUB_API_URL", "https://ghe.example/api/v3"],
    ["GITHUB_API_URL", "ghe"],
    ["EXCHANGE_RATES_URL", "off"],
    ["EXCHANGE_RATES_URL", "on"],
    ["SANDBOX_GATEWAY_URL", "sandbox-relay"],
    ["SANDBOX_NETWORK", "my network"],
    ["SANDBOX_NETWORK", "my-network"],
    ["PREVIEW_NETWORK", "-x"],
    ["PREVIEW_RELAY", "127.0.0.1:3050"],
    ["PREVIEW_RELAY", "127.0.0.1"],
    ["ALLOWED_INTERNAL_HOSTS", "ollama.lan, .lan,192.168.1.4"],
    ["ALLOWED_INTERNAL_HOSTS", "http://ollama.lan"],
  ];
  it.each(cases)("agrees on %s=%s", async (name, value) => {
    const settings = { ...goodSettings, [name]: value };
    const results = await check(settings);
    expect(results.some(({ status }) => status === "problem")).toBe(
      rejects(settings),
    );
  });

  it.each([
    ["one hop", { TRUST_PROXY: "1" }],
    ["ranges", { TRUST_PROXY: "10.0.0.0/8, ::1" }],
    ["a bad range", { TRUST_PROXY: "10.0.0.0/33" }],
    ["everyone", { TRUST_PROXY: "true" }],
    ["a short secret", { TRUST_PROXY: "1", PROXY_SECRET: "short" }],
    [
      "a key replaced",
      { ENCRYPTION_KEY: `2:${key(3)}`, RETIRED_ENCRYPTION_KEYS: key(1) },
    ],
    [
      "one key twice",
      { ENCRYPTION_KEY: `2:${key(1)}`, RETIRED_ENCRYPTION_KEYS: key(1) },
    ],
    [
      "two keys of one version",
      {
        ENCRYPTION_KEY: `3:${key(3)}`,
        RETIRED_ENCRYPTION_KEYS: `${key(1)},${key(2)}`,
      },
    ],
    [
      "a sample beyond this machine",
      { ...samples, PUBLIC_URL: "https://office.example" },
    ],
    ["a sample on this machine", samples],
    [
      "a sample password beyond this machine",
      { HOST: "0.0.0.0", DATABASE_URL: "postgres://a:devpassword@db/x" },
    ],
  ])("agrees on %s", async (_, changes: Record<string, string>) => {
    const settings: Record<string, string> = {
      ...goodSettings,
      PROXY_SECRET: "TRUST_PROXY" in changes ? "p".repeat(40) : "",
      ...changes,
    };
    const results = await check(settings);
    expect(results.some(({ status }) => status === "problem")).toBe(
      rejects(settings),
    );
  });

  it("names the same samples and secrets", () => {
    expect(samples).toEqual(developmentSecrets);
    expect(secretSettings).toEqual(
      expect.arrayContaining([...secretConfigKeys]),
    );
  });
});
