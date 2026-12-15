import { describe, expect, it } from "vitest";

import { createEventBus } from "./bus.ts";
import { changedBy } from "./changed-by.ts";
import {
  byManager,
  bySystem,
  changedByOf,
  changedByToken,
  configChanged,
  hiddenChange,
  isCredentialKey,
  maxShownValueLength,
  settingChange,
  settingChanges,
} from "./config-change.ts";
import {
  matchesFilter,
  officeEventSchema,
  type ChangedBy,
  type EventOfType,
} from "./schema.ts";
import { memoryEventStore } from "./store.ts";

// What `config.changed` records (PRD FR-178 to FR-180): each setting's
// value before and after, never a credential's, a long text by its
// length, and who made the change.

const signedOut = {
  type: "signed_out",
  version: 1,
  everywhere: false,
} as const;

const tokenCap = configChanged({ scope: "floor", floorId: "web-shop" }, [
  settingChange("tokenCaps.daily", 2_000_000, 5_000_000),
]);

describe("a setting's change", () => {
  it("records its value before and after, undefined as none", () => {
    expect(settingChange("roundCap", 3, 5)).toEqual({
      key: "roundCap",
      before: 3,
      after: 5,
    });
    expect(settingChange("forcedModel", undefined, "opus")).toEqual({
      key: "forcedModel",
      before: null,
      after: "opus",
    });
    expect(
      settingChange("noProxy", ["a.example"], ["a.example", "b.example"]),
    ).toEqual({
      key: "noProxy",
      before: ["a.example"],
      after: ["a.example", "b.example"],
    });
    expect(
      settingChange("leftAt", null, new Date("2026-12-15T09:00:00.000Z")),
    ).toEqual({
      key: "leftAt",
      before: null,
      after: "2026-12-15T09:00:00.000Z",
    });
  });

  it("records a text longer than 500 characters by its length alone", () => {
    const before = "a".repeat(1204);
    const after = "b".repeat(1388);
    const change = settingChange("extraInstructions", before, after);
    expect(change).toEqual({
      key: "extraInstructions",
      characters: { before: 1204, after: 1388 },
    });
    expect(JSON.stringify(change)).not.toContain("aaa");
    expect(JSON.stringify(change)).not.toContain("bbb");
    // One long side is enough; 500 itself is shown.
    expect(settingChange("body", "short", after)).toEqual({
      key: "body",
      characters: { before: 5, after: 1388 },
    });
    const longest = "c".repeat(maxShownValueLength);
    expect(settingChange("body", "", longest)).toEqual({
      key: "body",
      before: "",
      after: longest,
    });
    // Anything else by the length of its JSON.
    const list = Array.from(
      { length: 200 },
      (_, index) => `host-${String(index)}`,
    );
    expect(settingChange("allowedHosts", [], list)).toEqual({
      key: "allowedHosts",
      characters: { before: 2, after: JSON.stringify(list).length },
    });
  });

  it("records several settings from two objects, by path and prefix", () => {
    expect(
      settingChanges(
        { tokenCaps: { daily: 1, monthly: 2 }, name: "a" },
        { tokenCaps: { daily: 3, monthly: 2 }, name: "b" },
        ["tokenCaps.daily", "name"],
        { prefix: "floor." },
      ),
    ).toEqual([
      { key: "floor.tokenCaps.daily", before: 1, after: 3 },
      { key: "floor.name", before: "a", after: "b" },
    ]);
    expect(
      settingChanges({ secret: "old" }, { secret: "new" }, ["secret"]),
    ).toEqual([{ key: "secret", hidden: true }]);
    expect(
      settingChanges({ code: "old" }, { code: "new" }, ["code"], {
        credentials: ["code"],
      }),
    ).toEqual([{ key: "code", hidden: true }]);
  });

  it("makes a config.changed event naming each key once", () => {
    expect(tokenCap).toEqual({
      type: "config.changed",
      version: 1,
      scope: "floor",
      floorId: "web-shop",
      keys: ["tokenCaps.daily"],
      changes: [
        { key: "tokenCaps.daily", before: 2_000_000, after: 5_000_000 },
      ],
    });
    expect(
      configChanged({ scope: "office", by: byManager }, [
        hiddenChange("webhooks.secret"),
        settingChange("webhooks.enabled", false, true),
      ]),
    ).toEqual({
      type: "config.changed",
      version: 1,
      scope: "office",
      keys: ["webhooks.secret", "webhooks.enabled"],
      changes: [
        { key: "webhooks.secret", hidden: true },
        { key: "webhooks.enabled", before: false, after: true },
      ],
      by: { kind: "manager" },
    });
  });
});

describe("credentials", () => {
  // Every credential-bearing setting `config.changed` names, by its key.
  const credentialKeys = [
    "webhooks.secret",
    "outboundProxy.password",
    "clientSecret",
    "connections.ops.token",
    "aiAccounts.credential",
    "aiAccounts.refreshToken",
    "aiAccounts.accessToken",
    "gatewayKeys.key",
    "github.privateKey",
    "provider.apiKey",
    "provider.api_key",
    // A Floor Secret itself, whose Stages are not one.
    "secrets.TEST_DATABASE_URL",
    "secrets.TEST_DATABASE_URL.value",
  ];

  it.each(credentialKeys)("never records %s's value", (key) => {
    expect(isCredentialKey(key)).toBe(true);
    const change = settingChange(key, "old-value-1", "new-value-2");
    expect(change).toEqual({ key, hidden: true });
    expect(JSON.stringify(change)).not.toMatch(/value-\d/);
    // A publisher that wrote one by hand is refused.
    expect(
      officeEventSchema.safeParse({
        ...tokenCap,
        keys: [key],
        changes: [{ key, before: "old-value-1", after: "new-value-2" }],
      }).success,
    ).toBe(false);
  });

  it("hides any key a publisher marks as a credential", () => {
    expect(settingChange("anything", "a", "b", { credential: true })).toEqual({
      key: "anything",
      hidden: true,
    });
    expect(hiddenChange("secrets.TEST_DATABASE_URL")).toEqual({
      key: "secrets.TEST_DATABASE_URL",
      hidden: true,
    });
  });

  it("shows settings that only sound like one", () => {
    for (const key of [
      "tokenCaps.daily",
      "secrets.TEST_DATABASE_URL.stages",
      "gitIdentity",
      "watchdog.stallTimeoutMinutes",
    ]) {
      expect(isCredentialKey(key)).toBe(false);
    }
    expect(
      settingChange("secrets.API_URL.stages", ["work"], ["work", "qa"]),
    ).toEqual({
      key: "secrets.API_URL.stages",
      before: ["work"],
      after: ["work", "qa"],
    });
  });

  it("refuses a value too long to record", () => {
    expect(
      officeEventSchema.safeParse({
        ...tokenCap,
        changes: [
          { key: "tokenCaps.daily", before: "x".repeat(501), after: "y" },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("the config.changed schema", () => {
  it("still reads events from before values and `by` were recorded", () => {
    const older = {
      type: "config.changed",
      version: 1,
      scope: "floor",
      floorId: "web-shop",
      keys: ["tokenCaps"],
    };
    expect(officeEventSchema.parse(older)).toEqual(older);
  });

  it("reads each kind of `by`", () => {
    for (const by of [
      { kind: "password", name: "Adrian Eyre" },
      { kind: "api_key", name: "ci-tools" },
      { kind: "manager" },
      { kind: "system" },
    ] as const) {
      expect(officeEventSchema.parse({ ...tokenCap, by })).toEqual({
        ...tokenCap,
        by,
      });
    }
    expect(
      officeEventSchema.safeParse({ ...tokenCap, by: { kind: "owner" } })
        .success,
    ).toBe(false);
    expect(
      officeEventSchema.safeParse({
        ...tokenCap,
        by: { kind: "manager", name: "Adrian" },
      }).success,
    ).toBe(false);
  });
});

describe("who changed it", () => {
  const bus = () => {
    const store = memoryEventStore();
    return { store, bus: createEventBus({ store }) };
  };
  const byOf = (stored: { event: unknown }) =>
    (stored.event as EventOfType<"config.changed">).by;

  it("records the changer the change was made as, looked up as it is published", async () => {
    const { bus: events } = bus();
    let lookups = 0;
    const stored = await changedBy(
      () => {
        lookups += 1;
        return Promise.resolve<ChangedBy>({
          kind: "api_key",
          name: "ci-tools",
        });
      },
      async () => {
        await Promise.resolve();
        return events.publish(tokenCap);
      },
    );
    expect(byOf(stored)).toEqual({ kind: "api_key", name: "ci-tools" });
    expect(lookups).toBe(1);
  });

  it("records `system` outside any changer, or when the look-up fails", async () => {
    const { bus: events } = bus();
    expect(byOf(await events.publish(tokenCap))).toEqual(bySystem);
    const failed = await changedBy(
      () => Promise.reject(new Error("The database is down.")),
      () => events.publish(tokenCap),
    );
    expect(byOf(failed)).toEqual(bySystem);
    const nobody = await changedBy(
      () => undefined,
      () => events.publish(tokenCap),
    );
    expect(byOf(nobody)).toEqual(bySystem);
  });

  it("keeps the `by` a publisher names, and stamps no other event", async () => {
    const { bus: events } = bus();
    const stored = await changedBy({ kind: "password", name: "Adrian" }, () =>
      events.publish({ ...tokenCap, by: byManager }),
    );
    expect(byOf(stored)).toEqual(byManager);
    const other = await changedBy({ kind: "password", name: "Adrian" }, () =>
      events.publish(signedOut),
    );
    expect(other.event).toEqual(signedOut);
  });

  it("records who edited a Role or a Skill, and keeps older edits readable", async () => {
    const { bus: events } = bus();
    const role: EventOfType<"role.changed"> = {
      type: "role.changed",
      version: 1,
      roleId: "copywriter",
      name: "copywriter",
      keys: ["instructions"],
      agents: 2,
    };
    // An edit from before FR-178 named its keys alone.
    expect(officeEventSchema.parse(role)).toEqual(role);
    const skill: EventOfType<"skill.changed"> = {
      type: "skill.changed",
      version: 1,
      skillId: "b6f1c3a2-1d4e-4f5a-9b8c-7d6e5f4a3b2c",
      name: "pdf-processing",
      change: "disabled",
      changes: [settingChange("enabled", true, false)],
    };
    const byKey: ChangedBy = { kind: "api_key", name: "ci-tools" };
    const [roleStored, skillStored] = await changedBy(byKey, async () => [
      await events.publish(role),
      await events.publish(skill),
    ]);
    expect(roleStored.event).toEqual({ ...role, by: byKey });
    expect(skillStored.event).toEqual({ ...skill, by: byKey });
    expect(
      matchesFilter({ ...role, by: byKey }, { changedBy: "api_key:ci-tools" }),
    ).toBe(true);
    expect(matchesFilter(role, { changedBy: "api_key:ci-tools" })).toBe(false);
  });

  it("filters by `by`, as a token, and only the events that record it", () => {
    const by: ChangedBy = { kind: "password", name: "Adrian: laptop" };
    expect(changedByToken(by)).toBe("password:Adrian: laptop");
    expect(changedByOf("password:Adrian: laptop")).toEqual(by);
    expect(changedByOf("manager")).toEqual(byManager);
    expect(changedByOf("system")).toEqual(bySystem);
    expect(changedByOf("owner:Adrian")).toBeUndefined();
    expect(changedByOf("api_key:")).toBeUndefined();

    const event = { ...tokenCap, by };
    expect(matchesFilter(event, { changedBy: "password:Adrian: laptop" })).toBe(
      true,
    );
    expect(matchesFilter(event, { changedBy: "api_key:Adrian: laptop" })).toBe(
      false,
    );
    expect(matchesFilter(tokenCap, { changedBy: "system" })).toBe(false);
    expect(matchesFilter(signedOut, { changedBy: "system" })).toBe(false);
  });

  it("finds a changer's events in the history", async () => {
    const { bus: events } = bus();
    await events.publish({ ...tokenCap, by: byManager });
    await events.publish({
      ...tokenCap,
      by: { kind: "api_key", name: "ci-tools" },
    });
    await events.publish(signedOut);
    const found = await events.history({
      filter: { changedBy: "api_key:ci-tools" },
    });
    expect(found.map(({ id }) => id)).toEqual([2]);
  });
});
