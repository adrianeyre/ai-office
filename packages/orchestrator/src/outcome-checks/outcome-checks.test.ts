import { postgresTest } from "@ai-office/db/testing";
import { outcomeActions, type ExpectedOutcome } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  deployingFloor,
  type DeployingFloor,
} from "../deployments/deploying-floor.ts";
import {
  approvedRequirements,
  approvedSpecSession,
} from "../grilling/testing.ts";
import { shop } from "../merge-watch/watched-floor.ts";
import { databaseStores, type OfficeStores } from "../stores.ts";
import {
  createOutcomeChecks,
  OutcomeError,
  resultOf,
  type OutcomeChecks,
} from "./outcome-checks.ts";

const dayMs = 24 * 60 * 60_000;
const outcome: ExpectedOutcome = {
  measure: "Checkouts finished",
  direction: "at_least",
  target: 60,
  unit: "%",
  days: 14,
};

interface Checked {
  readonly floor: DeployingFloor;
  readonly checks: OutcomeChecks;
  /** The Spec's two issues. */
  readonly issues: readonly [number, number];
  restart(): Promise<void>;
  look(): Promise<void>;
  only(): Promise<Awaited<ReturnType<OutcomeChecks["list"]>>[number]>;
  notice(
    action: string,
  ): Promise<Awaited<ReturnType<DeployingFloor["board"]>>[number] | undefined>;
  /** What is live in production is what has merged by now. */
  deploys(sha: string): Promise<void>;
}

let closing: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closing?.();
  closing = undefined;
});

/** A Floor with a Spec of two issues, filed. */
const setUp = async (
  options: {
    readonly expected?: ExpectedOutcome | null;
    readonly deploys?: boolean;
    readonly stores?: OfficeStores;
  } = {},
): Promise<Checked> => {
  const floor = await deployingFloor({
    staging: null,
    sameClock: true,
    ...(options.stores === undefined ? {} : { stores: options.stores }),
  });
  await floor.deploysTo(options.deploys === false ? null : { staging: null });
  await floor.lookAt();
  const client = floor.fake.repository(shop);
  const one = (await client.createIssue({ title: "One" })).number;
  const two = (await client.createIssue({ title: "Two" })).number;
  const session = approvedSpecSession({ issues: [one, two] });
  const { spec } = session;
  if (spec === null) {
    throw new Error("It has no Spec.");
  }
  await floor.stores.grilling.create({
    ...session,
    spec: {
      ...spec,
      approved: {
        ...spec.approved,
        requirements: {
          ...approvedRequirements,
          ...(options.expected === null
            ? {}
            : { outcome: options.expected ?? outcome }),
        },
      },
    },
  });
  const make = () =>
    createOutcomeChecks({
      store: floor.stores.outcomes,
      floors: floor.stores.floors,
      grilling: floor.stores.grilling,
      deployments: floor.deployments,
      github: floor.github,
      events: floor.bus,
      notices: floor.notices,
      now: () => floor.now(),
      onError: (error) => {
        floor.errors.push(error);
      },
    });
  let current = make();
  closing = async () => {
    await current.stop();
    await floor.close();
    expect(floor.errors).toEqual([]);
  };
  return {
    floor,
    get checks() {
      return current;
    },
    issues: [one, two],
    async restart() {
      await current.stop();
      current = make();
    },
    look: () => current.look("web-shop"),
    async only() {
      const [first, ...others] = await current.list("web-shop");
      expect(others).toEqual([]);
      if (first === undefined) {
        throw new Error("There is no Outcome Check.");
      }
      return first;
    },
    notice: async (action) =>
      (await floor.notices.open({ floorId: "web-shop" })).find(({ actions }) =>
        actions.some(({ id }) => id === action),
      ),
    async deploys(sha) {
      await floor.deployments.deploy("web-shop", sha);
      await floor.finish();
    },
  };
};

describe("when its days count from (FR-519)", () => {
  it("is when the last of the Spec's issues is live in production, never a merge", async () => {
    const checked = await setUp();
    const { floor, issues } = checked;
    await checked.look();
    expect(await checked.only()).toMatchObject({
      title: "saved cards",
      state: "being_built",
      outcome,
    });
    const first = await floor.land("One", { issue: issues[0] });
    await checked.deploys(first.sha);
    await checked.look();
    expect((await checked.only()).state).toBe("being_built");
    const second = await floor.land("Two", { issue: issues[1] });
    await checked.look();
    // Merged is not live.
    expect(await checked.only()).toMatchObject({
      state: "not_live",
      ownerSays: false,
      dueAt: null,
    });
    floor.pass(dayMs);
    const before = floor.now().getTime();
    await checked.deploys(second.sha);
    await checked.look();
    const counting = await checked.only();
    expect(counting.state).toBe("counting");
    const live = new Date(counting.liveAt ?? "").getTime();
    expect(live).toBeGreaterThanOrEqual(before);
    expect(new Date(counting.dueAt ?? "").getTime() - live).toBe(14 * dayMs);
    expect(await floor.events("outcome.counting")).toHaveLength(1);
  });

  it("starts again when a rollback takes any of them out before the date", async () => {
    const checked = await setUp();
    const { floor, issues } = checked;
    await checked.deploys((await floor.land("Before")).sha);
    await floor.land("One", { issue: issues[0] });
    const { sha } = await floor.land("Two", { issue: issues[1] });
    await checked.deploys(sha);
    await checked.look();
    expect((await checked.only()).state).toBe("counting");
    // Production goes back to before all of them.
    const [oldest] = (await floor.stores.deployments.recent("web-shop", 10))
      .filter(({ state }) => state === "succeeded")
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    if (oldest === undefined) {
      throw new Error("Nothing was deployed.");
    }
    await floor.stores.deployments.add({
      ...oldest,
      id: "rolled-back",
      rollsBack: "x",
      createdAt: floor.now(),
      endedAt: floor.now(),
    });
    await checked.look();
    expect(await checked.only()).toMatchObject({
      state: "not_live",
      liveAt: null,
      dueAt: null,
    });
    floor.pass(30 * dayMs);
    await checked.look();
    expect(await checked.notice(outcomeActions.figures)).toBeUndefined();
  });

  it("is the Owner's word on a Floor without Deployments (scenario 5)", async () => {
    const checked = await setUp({ deploys: false });
    const { floor, issues } = checked;
    await floor.land("One", { issue: issues[0] });
    await floor.land("Two", { issue: issues[1] });
    await checked.look();
    await checked.look();
    const notice = await checked.notice(outcomeActions.live);
    expect(notice?.details).toContain("cannot see when they are live");
    floor.pass(3 * dayMs);
    await floor.notices.act(notice?.id ?? "", outcomeActions.live);
    const counting = await checked.only();
    expect(counting).toMatchObject({ state: "counting", ownerSays: true });
    expect(counting.liveAt).toBe(floor.now().toISOString());
  });

  it("waits no more for an issue closed without a merge, and drops a Spec with none merged", async () => {
    const checked = await setUp();
    const { floor, issues } = checked;
    const client = floor.fake.repository(shop);
    await client.closeIssue(issues[0]);
    await checked.look();
    expect((await checked.only()).state).toBe("being_built");
    await client.closeIssue(issues[1]);
    await checked.look();
    expect((await checked.only()).state).toBe("dropped");
  });
});

describe("the result (FR-520 to FR-523)", () => {
  /** Live, and its date has come. */
  const due = async (stores?: OfficeStores): Promise<Checked> => {
    const checked = await setUp({
      deploys: false,
      ...(stores === undefined ? {} : { stores }),
    });
    const { floor, issues } = checked;
    await floor.land("One", { issue: issues[0] });
    await floor.land("Two", { issue: issues[1] });
    await checked.look();
    await checked.checks.live("web-shop", (await checked.only()).id);
    floor.pass(14 * dayMs - 1);
    await checked.look();
    expect(await checked.notice(outcomeActions.figures)).toBeUndefined();
    floor.pass(1);
    await checked.look();
    return checked;
  };

  it.each([
    [63, "met", "met its target"],
    [55, "missed", "missed its target"],
  ] as const)(
    "with %d%% now is %s, with both figures and no cause, and starts no work",
    async (after, result, said) => {
      const checked = await due();
      const { floor } = checked;
      const asked = await checked.notice(outcomeActions.figures);
      expect(asked?.actions[0]?.href).toBe(
        "/floor-settings/web-shop#outcome-checks",
      );
      const client = floor.fake.repository(shop);
      const issues = (await client.listIssues({ state: "all" })).length;
      const { id } = await checked.only();
      await checked.checks.figures("web-shop", id, { before: 52, after });
      expect(await checked.only()).toMatchObject({
        state: "done",
        result,
        before: 52,
        after,
      });
      expect(await checked.notice(outcomeActions.figures)).toBeUndefined();
      const told = (await floor.notices.open({ floorId: "web-shop" })).find(
        ({ title }) => title.includes(said),
      );
      expect(told).toMatchObject({ kind: "info", actions: [] });
      expect(told?.details).toContain(
        `52% before, ${String(after)}% now, for at least 60%`,
      );
      expect(told?.details).toContain("not what caused it");
      await checked.look();
      expect(await client.listIssues({ state: "all" })).toHaveLength(issues);
      expect(await floor.events("outcome.result")).toMatchObject([{ result }]);
    },
  );

  it("cannot be told when the Owner says so, or does not answer in 14 days", async () => {
    const said = await due();
    const asked = await said.notice(outcomeActions.cantTell);
    await said.floor.notices.act(asked?.id ?? "", outcomeActions.cantTell);
    expect(await said.only()).toMatchObject({
      state: "done",
      result: "cant_tell",
      after: null,
    });
    await closing?.();

    const silent = await due();
    silent.floor.pass(14 * dayMs - 1);
    await silent.look();
    expect((await silent.only()).state).toBe("asked");
    silent.floor.pass(1);
    await silent.look();
    expect(await silent.only()).toMatchObject({ result: "cant_tell" });
    expect(await silent.notice(outcomeActions.figures)).toBeUndefined();
  });

  it("is asked for once, though AI Office restarts, and taken once", async () => {
    const checked = await due();
    await checked.restart();
    await checked.look();
    expect(await checked.floor.events("outcome.asked")).toHaveLength(1);
    const { id } = await checked.only();
    const answers = await Promise.allSettled(
      [70, 10].map((after) =>
        checked.checks.figures("web-shop", id, { before: null, after }),
      ),
    );
    expect(answers[1]).toMatchObject({
      status: "rejected",
      reason: expect.any(OutcomeError) as unknown,
    });
    expect((await checked.only()).result).toBe("met");
  });

  it("asks after a restart that stopped it before it had asked", async () => {
    const checked = await due();
    const { id } = await checked.only();
    const asked = await checked.notice(outcomeActions.figures);
    await checked.floor.notices.dismiss(asked?.id ?? "");
    await checked.floor.stores.outcomes.update(id, { noticeId: null });
    await checked.restart();
    await checked.look();
    expect(await checked.notice(outcomeActions.figures)).toBeDefined();
  });

  postgresTest("does the same on Postgres", async ({ database }) => {
    const checked = await due(databaseStores(database.db));
    await checked.checks.figures("web-shop", (await checked.only()).id, {
      before: 1.5,
      after: 60,
    });
    expect(await checked.only()).toMatchObject({ result: "met", before: 1.5 });
  });
});

describe("a Spec", () => {
  it("without an expected outcome is worked as before, with no check (scenario 4)", async () => {
    const checked = await setUp({ expected: null });
    await checked.look();
    expect(await checked.checks.list("web-shop")).toEqual([]);
    expect(await checked.floor.events("outcome.counting")).toEqual([]);
  });

  it("that is amended before it is live gives its check to the new one", async () => {
    const checked = await setUp();
    await checked.look();
    const { grilling } = checked.floor.stores;
    const [session] = await grilling.list("web-shop");
    if (session?.spec == null) {
      throw new Error("It has no Spec.");
    }
    const { id, ...again } = session;
    await grilling.create({
      ...again,
      spec: { ...session.spec, amends: { sessionId: id, tasks: [] } },
    });
    await checked.look();
    expect(
      (await checked.checks.list("web-shop")).map(({ state }) => state),
    ).toEqual(["being_built", "dropped"]);
  });
});

it("is by the target alone, whichever way it goes", () => {
  const at = (direction: "at_least" | "at_most", after: number | null) =>
    resultOf({ ...outcome, direction }, after);
  expect(at("at_least", 60)).toBe("met");
  expect(at("at_least", 59.9)).toBe("missed");
  expect(at("at_most", 60)).toBe("met");
  expect(at("at_most", 60.1)).toBe("missed");
  expect(at("at_most", null)).toBe("cant_tell");
});
