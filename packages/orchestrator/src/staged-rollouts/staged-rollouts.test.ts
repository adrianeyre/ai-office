import { postgresTest } from "@ai-office/db/testing";
import { flagRemovalLabel, rolloutActions } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { shop } from "../merge-watch/watched-floor.ts";
import { databaseStores } from "../stores.ts";
import { rollingFloor, type RollingFloor } from "./rolling-floor.ts";
import { RolloutError } from "./staged-rollouts.ts";

let floor: RollingFloor | undefined;
afterEach(async () => {
  await floor?.close();
  floor = undefined;
});

const flag = "new-checkout";
const start = async (
  options: Parameters<typeof rollingFloor>[0] = {},
  { percent, hours = 24 }: { percent?: number; hours?: number } = {},
): Promise<RollingFloor> => {
  floor = await rollingFloor(options);
  if (percent !== undefined) {
    floor.unleash.add(flag, percent);
  }
  await floor.rollouts.begin("web-shop", {
    flag,
    issue: 40,
    steps: [5, 25, 100],
    hours,
  });
  return floor;
};
const change = async (rolling: RollingFloor, from: number, to: number) =>
  rolling.rollouts.change("web-shop", (await rolling.rollout()).id, {
    from,
    to,
  });
const refusal = (work: Promise<unknown>): Promise<RolloutError> =>
  work.then(
    () => {
      throw new Error("It was not refused.");
    },
    (error: unknown) => {
      if (error instanceof RolloutError) {
        return error;
      }
      throw error;
    },
  );

describe("starting one (FR-506, FR-507)", () => {
  it("makes a flag Unleash does not have, off, and changes nothing in production", async () => {
    const rolling = await start();
    expect(rolling.unleash.percent(flag)).toBe(0);
    expect(rolling.unleash.changes).toEqual([
      `POST /features {"name":"${flag}","type":"release","description":"Made by AI Office for a Staged Rollout, for issue #40."}`,
    ]);
    expect(await rolling.rollout()).toMatchObject({
      flag,
      issue: 40,
      state: "off",
      percent: 0,
      next: 5,
    });
    expect(await rolling.events("rollout.started")).toHaveLength(1);
  });

  it("follows a flag that is on already from where it is, and never one at 100%", async () => {
    const rolling = await start({}, { percent: 25 });
    expect(await rolling.rollout()).toMatchObject({
      state: "rolling_out",
      percent: 25,
      next: 100,
    });
    rolling.unleash.add("done", 100);
    expect(
      await refusal(
        rolling.rollouts.begin("web-shop", {
          flag: "done",
          issue: null,
          steps: [100],
          hours: 1,
        }),
      ),
    ).toMatchObject({ code: "rollout_changed" });
    expect(rolling.unleash.changes).toEqual([]);
  });

  it("refuses a second for the same flag, and one whose rules are not a single rollout", async () => {
    const rolling = await start();
    const more = { issue: null, steps: [100], hours: 1 };
    expect(
      await refusal(rolling.rollouts.begin("web-shop", { flag, ...more })),
    ).toMatchObject({ code: "rollout_flag_taken" });
    rolling.unleash
      .add("by-user", 50)
      .environments["production"]?.strategies.push({
        id: "x",
        name: "userWithId",
        disabled: false,
        parameters: { userIds: "1" },
      });
    expect(
      await refusal(
        rolling.rollouts.begin("web-shop", { flag: "by-user", ...more }),
      ),
    ).toMatchObject({ code: "rollout_changed" });
  });

  it("says what is wrong with the connection, in its own words", async () => {
    floor = await rollingFloor();
    expect(await floor.rollouts.test("web-shop")).toMatchObject({
      works: true,
    });
    floor.unleash.fails = 401;
    const refused = await floor.rollouts.test("web-shop");
    expect(refused.works).toBe(false);
    expect(refused.message).toContain("refused the token");
    floor.unleash.fails = undefined;
    await floor.stores.floors.update("web-shop", {
      stagedRollouts: {
        address: floor.unleash.address,
        project: "default",
        environment: "prod",
      },
    });
    expect((await floor.rollouts.test("web-shop")).message).toContain(
      "has no environment “prod”",
    );
    // And makes no flag there.
    expect(
      await refusal(
        floor.rollouts.begin("web-shop", {
          flag,
          issue: null,
          steps: [100],
          hours: 1,
        }),
      ),
    ).toMatchObject({ code: "rollout_service_failed" });
    expect(floor.unleash.changes).toEqual([]);
  });

  it("names the flag to the coder of its issue alone", async () => {
    const rolling = await start();
    expect(await rolling.rollouts.flagFor("web-shop", 40)).toBe(flag);
    expect(await rolling.rollouts.flagFor("web-shop", 41)).toBeUndefined();
    await rolling.rollouts.end("web-shop", (await rolling.rollout()).id);
    expect(await rolling.rollouts.flagFor("web-shop", 40)).toBeUndefined();
  });
});

describe("the usual path (scenario 1)", () => {
  it("suggests the next step once this one has lasted, with the figures, and widens when chosen", async () => {
    const rolling = await start();
    // Read for a while, and then a day with an error every two hours.
    await rolling.hours(4);
    for (let part = 0; part < 12; part += 1) {
      await rolling.hours(1.75);
      await rolling.errorsHappen(1);
    }
    await change(rolling, 0, 5);
    expect(rolling.unleash.percent(flag)).toBe(5);

    await rolling.hours(20);
    expect(await rolling.suggested()).toBeUndefined();
    expect((await rolling.rollout()).suggestion?.verdict).toBe("wait");
    await rolling.errorsHappen(11);
    await rolling.hours(4);
    const notice = await rolling.suggested();
    expect(notice).toMatchObject({
      kind: "action",
      actions: [
        { id: rolloutActions.widen, label: "Widen to 25%" },
        { id: rolloutActions.turnOff, label: "Turn off" },
      ],
    });
    expect(notice?.details).toContain(
      "12 errors in the 24 hours before the change, and 11 in the 24 hours since",
    );
    expect(notice?.details).toContain("do not show that this flag caused");
    // Nothing by itself.
    expect(rolling.unleash.percent(flag)).toBe(5);
    await rolling.hours(1);
    expect(await rolling.events("rollout.suggested")).toHaveLength(1);

    await rolling.notices.act(notice?.id ?? "", rolloutActions.widen);
    expect(rolling.unleash.percent(flag)).toBe(25);
    expect(await rolling.rollout()).toMatchObject({ percent: 25, next: 100 });
    expect(await rolling.suggested()).toBeUndefined();
    expect(await rolling.events("rollout.changed")).toMatchObject([
      { from: 0, to: 5 },
      { from: 5, to: 25 },
    ]);
  });
});

describe("when it goes wrong (scenario 2)", () => {
  it("suggests turning off at once, whatever time is left, and does so only when chosen", async () => {
    const rolling = await start({}, { percent: 5 });
    await rolling.errorsHappen(12);
    await rolling.hours(3);
    await change(rolling, 5, 25);
    await rolling.hours(1);
    await rolling.errorsHappen(60);
    const notice = await rolling.suggested();
    expect(notice?.title).toContain(`turn ${flag} off?`);
    expect(notice?.actions[0]).toMatchObject({
      id: rolloutActions.turnOff,
      label: "Turn off",
    });
    expect(notice?.details).toContain("60 in the");
    expect(rolling.unleash.percent(flag)).toBe(25);
    await rolling.notices.act(notice?.id ?? "", rolloutActions.turnOff);
    expect(rolling.unleash.percent(flag)).toBe(0);
    expect(await rolling.rollout()).toMatchObject({
      state: "off",
      percent: 0,
      next: 5,
    });
  });
});

describe("too few to tell (scenario 3)", () => {
  it("says so when there were hardly any, and still lets the Owner choose", async () => {
    const rolling = await start({}, { hours: 1 });
    await rolling.hours(2);
    await change(rolling, 0, 5);
    await rolling.hours(1);
    const notice = await rolling.suggested();
    expect(notice?.title).toContain("cannot tell");
    expect(notice?.details).toContain("too few errors to compare");
    expect(notice?.actions).toHaveLength(2);
    await rolling.notices.act(notice?.id ?? "", rolloutActions.widen);
    expect(rolling.unleash.percent(flag)).toBe(25);
  });

  it.each<[string, (rolling: RollingFloor) => Promise<void>, string]>([
    [
      "Production Watch is off",
      async (rolling) => {
        await rolling.watches(null);
      },
      "is off",
    ],
    [
      "it cannot be read",
      async (rolling) => {
        rolling.sentry.revoked = true;
        await rolling.reads();
      },
      "cannot read",
    ],
  ])(
    "says so when %s, and never that all is well",
    async (_what, stop, why) => {
      const rolling = await start({}, { hours: 1 });
      await rolling.errorsHappen(40);
      await rolling.hours(2);
      await change(rolling, 0, 5);
      await rolling.hours(0.9);
      await stop(rolling);
      rolling.pass(10 * 60_000);
      await rolling.rollouts.look("web-shop");
      const { suggestion } = await rolling.rollout();
      expect(suggestion?.verdict).toBe("too_few");
      expect(suggestion?.text).toContain(why);
    },
  );

  it("says so when it had not read for as long before the change, or missed the change itself", async () => {
    const rolling = await start({}, { hours: 3 });
    await rolling.errorsHappen(40);
    await change(rolling, 0, 5);
    await rolling.hours(3);
    expect((await rolling.rollout()).suggestion).toMatchObject({
      verdict: "too_few",
    });
    expect((await rolling.rollout()).suggestion?.text).toContain(
      "for as long as",
    );
    await rolling.hours(3);
    // Two hours in which nothing was read, with the change in the middle.
    rolling.pass(3_600_000);
    await change(rolling, 5, 25);
    rolling.pass(3_600_000);
    await rolling.errorsHappen(50);
    await rolling.hours(2.5);
    const { suggestion } = await rolling.rollout();
    expect(suggestion?.verdict).toBe("too_few");
    expect(suggestion?.text).toContain("did not read errors for some");
  });
});

describe("changed by hand (scenario 4, FR-514)", () => {
  it("changes nothing, says why, and goes on from where it is", async () => {
    const rolling = await start({}, { percent: 5, hours: 1 });
    await rolling.hours(1);
    const notice = await rolling.suggested();
    rolling.unleash.sets(flag, 50);
    await expect(
      rolling.notices.act(notice?.id ?? "", rolloutActions.widen),
    ).rejects.toThrow(/at 50% in Unleash, not the 5% you were shown/);
    expect(rolling.unleash.changes).toEqual([]);
    expect(rolling.unleash.percent(flag)).toBe(50);
    expect(await rolling.suggested()).toBeUndefined();
    expect(await rolling.rollout()).toMatchObject({ percent: 50, next: 100 });
    await change(rolling, 50, 100);
    expect(rolling.unleash.percent(flag)).toBe(100);
  });

  it("refuses a percentage the Owner was not shown, or that is no step of it", async () => {
    const rolling = await start({}, { percent: 5 });
    expect(await refusal(change(rolling, 0, 5))).toMatchObject({
      code: "rollout_changed",
    });
    expect(await refusal(change(rolling, 5, 100))).toMatchObject({
      code: "rollout_invalid_step",
    });
    expect(rolling.unleash.changes).toEqual([]);
  });

  it("keeps the flag's constraints, segments and variants as the Owner made them", async () => {
    const rolling = await start({}, { percent: 5 });
    const production =
      rolling.unleash.flags.get(flag)?.environments["production"];
    const [strategy] = production?.strategies ?? [];
    const constraints = [
      { contextName: "country", operator: "IN", values: ["NO"] },
    ];
    Object.assign(strategy ?? {}, {
      constraints,
      segments: [3],
      title: "Norway first",
      sortOrder: 7,
      parameters: { rollout: "5", stickiness: "userId", groupId: "mine" },
    });
    await change(rolling, 5, 25);
    expect(production?.strategies).toEqual([
      {
        id: strategy?.id,
        name: "flexibleRollout",
        disabled: false,
        constraints,
        segments: [3],
        title: "Norway first",
        sortOrder: 7,
        parameters: { rollout: "25", stickiness: "userId", groupId: "mine" },
      },
    ]);
  });
});

describe("once (FR-515)", () => {
  it("makes one change when it is chosen twice at once", async () => {
    const rolling = await start({}, { percent: 5 });
    const { id } = await rolling.rollout();
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        rolling.rollouts.change("web-shop", id, { from: 5, to: 25 }),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(rolling.unleash.changes).toHaveLength(1);
  });

  it("finishes one a restart stopped, whether or not Unleash was asked", async () => {
    const rolling = await start({}, { percent: 5 });
    const { id } = await rolling.rollout();
    // Kept, and AI Office stopped before Unleash was asked.
    await rolling.stores.rollouts.update(id, { pending: { from: 5, to: 25 } });
    await rolling.restartRollouts();
    await rolling.rollouts.look("web-shop");
    expect(rolling.unleash.percent(flag)).toBe(25);
    // Kept, asked, and stopped before the answer was.
    await rolling.stores.rollouts.update(id, { pending: { from: 25, to: 0 } });
    rolling.unleash.sets(flag, 0);
    await rolling.restartRollouts();
    await rolling.rollouts.look("web-shop");
    expect(rolling.unleash.changes).toHaveLength(1);
    expect(await rolling.events("rollout.changed")).toMatchObject([
      { from: 5, to: 25 },
      { from: 25, to: 0 },
    ]);
    expect(await rolling.rollout()).toMatchObject({ state: "off", percent: 0 });
  });

  it("does not take a refusal for a change, or a broken answer for a refusal", async () => {
    const rolling = await start({}, { percent: 5 });
    rolling.unleash.failsChanges = 403;
    const refused = await refusal(change(rolling, 5, 25));
    expect(refused.code).toBe("rollout_service_failed");
    expect(refused.message).toContain("may not do that");
    expect(refused.message).not.toContain("unleash-own-words");
    expect(await rolling.rollout()).toMatchObject({ percent: 5 });
    rolling.unleash.failsChanges = undefined;
    // Made, though the connection broke before Unleash said so.
    rolling.unleash.breaksAfter = true;
    await change(rolling, 5, 25);
    expect(await rolling.rollout()).toMatchObject({ percent: 25 });
  });

  it("finishes it later when Unleash stops answering part-way", async () => {
    const rolling = await start({}, { percent: 25 });
    let asked = 0;
    rolling.unleash.onRequest = () => {
      asked += 1;
      if (asked > 1) {
        rolling.unleash.fails = 503;
      }
    };
    // `readFlag` takes two requests, so the first look at it fails too.
    expect(await refusal(change(rolling, 25, 0))).toMatchObject({
      code: "rollout_service_failed",
    });
    expect(
      (await rolling.stores.rollouts.list("web-shop"))[0]?.pending,
    ).toBeNull();
    asked = -1;
    rolling.unleash.fails = undefined;
    const unknown = await refusal(change(rolling, 25, 0));
    expect(unknown.message).toContain("finishes the change to 0%");
    rolling.unleash.onRequest = undefined;
    rolling.unleash.fails = undefined;
    await rolling.rollouts.look("web-shop");
    expect(rolling.unleash.percent(flag)).toBe(0);
    expect(await rolling.rollout()).toMatchObject({ state: "off" });
  });
});

describe("finished (scenario 5, FR-516)", () => {
  const removals = (rolling: RollingFloor) =>
    rolling.fake
      .repository(shop)
      .listIssues({ labels: [flagRemovalLabel.name], state: "all" });

  it("files one issue to take the flag out, which waits for the Owner", async () => {
    const rolling = await start({}, { percent: 25, hours: 1 });
    await change(rolling, 25, 100);
    const [issue, ...others] = await removals(rolling);
    expect(others).toEqual([]);
    expect(issue).toMatchObject({
      title: `Remove the flag ${flag}`,
      labels: [flagRemovalLabel.name],
    });
    expect(issue?.body).toContain("#40");
    // Still looked after until its last step is over.
    expect(await rolling.rollout()).toMatchObject({
      state: "rolling_out",
      removalIssue: { number: issue?.number },
    });
    await rolling.hours(2);
    expect(await rolling.rollout()).toMatchObject({ state: "finished" });
    await rolling.rollouts.look("web-shop");
    expect(await removals(rolling)).toHaveLength(1);
    expect(await rolling.events("rollout.finished")).toHaveLength(1);
  });

  it("finds the one it filed just before a restart, and files no second", async () => {
    const rolling = await start({}, { percent: 25 });
    await change(rolling, 25, 100);
    await rolling.stores.rollouts.update((await rolling.rollout()).id, {
      removalIssue: null,
      removalUrl: null,
    });
    await rolling.restartRollouts();
    await rolling.rollouts.look("web-shop");
    expect(await removals(rolling)).toHaveLength(1);
    expect((await rolling.rollout()).removalIssue).not.toBeNull();
  });

  it("still suggests turning it off when errors rise at 100%", async () => {
    const rolling = await start({}, { percent: 25 });
    await rolling.hours(3);
    await change(rolling, 25, 100);
    await rolling.hours(1);
    await rolling.errorsHappen(30);
    expect((await rolling.suggested())?.actions).toEqual([
      { id: rolloutActions.turnOff, label: "Turn off" },
    ]);
  });
});

describe("stopping", () => {
  it("leaves the flag as it is, and suggests nothing more", async () => {
    const rolling = await start({}, { percent: 25, hours: 1 });
    await rolling.hours(1);
    expect(await rolling.suggested()).toBeDefined();
    const { id } = await rolling.rollout();
    await rolling.rollouts.end("web-shop", id);
    expect(await rolling.suggested()).toBeUndefined();
    expect(rolling.unleash.percent(flag)).toBe(25);
    expect(await refusal(change(rolling, 25, 100))).toMatchObject({
      code: "rollout_changed",
    });
  });

  it("changes nothing in another Unleash than the one it was started in", async () => {
    const rolling = await start({}, { percent: 25 });
    await rolling.stores.floors.update("web-shop", {
      stagedRollouts: {
        address: rolling.unleash.address,
        project: "default",
        environment: "development",
      },
    });
    expect((await refusal(change(rolling, 25, 100))).message).toContain(
      "another Unleash",
    );
    expect(rolling.unleash.changes).toEqual([]);
  });
});

postgresTest("works the same on the database", async ({ database }) => {
  const rolling = await start(
    { stores: databaseStores(database.db) },
    { hours: 1 },
  );
  await rolling.hours(2);
  await change(rolling, 0, 5);
  await rolling.hours(1);
  const notice = await rolling.suggested();
  await rolling.notices.act(notice?.id ?? "", rolloutActions.widen);
  await change(rolling, 25, 100);
  await rolling.hours(1);
  expect(await rolling.rollout()).toMatchObject({
    state: "finished",
    percent: 100,
  });
  // Its flag may have another, now that this one is over.
  rolling.unleash.sets(flag, 0);
  await rolling.rollouts.begin("web-shop", {
    flag,
    issue: null,
    steps: [100],
    hours: 1,
  });
});
