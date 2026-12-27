import { flakyTestActions, quarantineDays } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  shop,
  watchedFloor,
  type WatchedFloor,
} from "../merge-watch/watched-floor.ts";
import { FlakyTestError } from "./quarantine.ts";
import { zipOf } from "./zip-of.ts";

// Finding flaky tests, and their Quarantine (its PRD, §5 and FR-537 to
// FR-548), over a fake GitHub whose Actions runs upload real reports.

const day = 24 * 60 * 60_000;
const floorId = "web-shop";
const cart = "cart.test.ts > adds an item";
const pay = "pay.test.ts > pays";

let floor: WatchedFloor | undefined;

afterEach(async () => {
  await floor?.close();
  floor = undefined;
});

/** A run's report in which `failing` failed, and the rest passed. */
export const reportOf = (...failing: string[]) => ({
  "test-report": zipOf({
    "junit.xml": `<testsuites><testsuite>${[cart, pay]
      .map((name) => {
        const [file = "", test = ""] = name.split(" > ");
        return `<testcase classname="${file}" name="${test}">${failing.includes(name) ? "<failure/>" : ""}</testcase>`;
      })
      .join("")}</testsuite></testsuites>`,
  }),
});

const start = async (
  options: Parameters<typeof watchedFloor>[0] & {
    readonly checks?: readonly string[];
  } = {},
): Promise<WatchedFloor> => {
  floor = await watchedFloor(options);
  await floor.stores.floors.update(floorId, {
    flakyChecks: [...(options.checks ?? ["test"])],
  });
  return floor;
};

/** On a new commit, `name` fails, and passes when it is run again. */
const flake = async (on: WatchedFloor, name = cart): Promise<string> => {
  const sha = await on.push({ [`${String(Math.random())}.txt`]: "x" });
  on.ci("failure", { artifacts: reportOf(name) });
  const [run] = await on.fake.repository(shop).listCheckRuns(sha);
  on.fake.rerunCheck(shop, run?.id ?? 0);
  on.ci("success", { artifacts: reportOf() });
  return sha;
};

const proposed = async (on: WatchedFloor) =>
  (await on.notices.open({ floorId })).filter(({ actions }) =>
    actions.some(({ id }) => id === flakyTestActions.quarantine),
  );

const only = async (on: WatchedFloor) => {
  const { tests } = await on.quarantine.tests(floorId);
  expect(tests).toHaveLength(1);
  return tests[0] ?? expect.fail("There is no flaky test.");
};

/** One in Quarantine, as the Owner chose on its Notice. */
const quarantined = async (): Promise<WatchedFloor> => {
  const on = await start();
  await flake(on);
  await flake(on);
  await on.quarantine.look(floorId);
  const [notice] = await proposed(on);
  await on.notices.act(notice?.id ?? "", flakyTestActions.quarantine);
  return on;
};

/** Whether a failed check with these failures is ignored on a new commit. */
const ignored = async (
  on: WatchedFloor,
  failing: readonly string[],
): Promise<boolean> => {
  const sha = await on.push({ "change.txt": String(Math.random()) });
  on.ci("failure", { artifacts: reportOf(...failing) });
  const record = await on.stores.floors.get(floorId);
  if (record === undefined) {
    throw new Error("There is no Floor.");
  }
  const allowed = await on.quarantine.allow(
    record,
    await on.fake.repository(shop).listCheckRuns(sha),
  );
  expect(allowed.runs.map(({ conclusion }) => conclusion)).toEqual([
    allowed.ignored.length === 0 ? "failure" : "neutral",
  ]);
  return allowed.ignored.length > 0;
};

describe("finding a flaky test (FR-537 to FR-539)", () => {
  it("reads nothing until the Owner names a test check", async () => {
    const on = await start({ checks: [] });
    await flake(on);
    await flake(on);
    await on.quarantine.look(floorId);
    expect(await on.quarantine.tests(floorId)).toEqual({
      read: "not_read",
      tests: [],
    });
    // Nor from a check that is not one.
    await on.stores.floors.update(floorId, { flakyChecks: ["lint"] });
    await on.quarantine.look(floorId);
    expect((await on.quarantine.tests(floorId)).tests).toEqual([]);
  });

  it("proposes a Quarantine after two commits in 14 days, with links to all four runs (scenario 1)", async () => {
    const on = await start();
    const first = await flake(on);
    await on.quarantine.look(floorId);
    // Below the evidence it takes.
    expect(await only(on)).toMatchObject({ name: cart, state: "suspected" });
    expect(await proposed(on)).toEqual([]);

    const second = await flake(on);
    await on.quarantine.look(floorId);
    const test = await only(on);
    expect(test).toMatchObject({ state: "proposed", issue: null });
    expect(test.evidence.map(({ sha }) => sha).sort()).toEqual(
      [first, second].sort(),
    );
    const [notice] = await proposed(on);
    expect(notice).toMatchObject({
      kind: "action",
      title: `Flaky test: it both failed and passed on 2 commits. Quarantine it? ${cart}`,
      actions: [{ label: "Quarantine it" }, { label: "Keep it blocking" }],
    });
    expect(
      notice?.links.map(({ url }) => url.split("/").at(-1)).sort(),
    ).toEqual(["1", "1", "2", "2"]);
    expect(await on.events("flaky_test.proposed")).toMatchObject([
      { test: cart, commits: 2 },
    ]);
    // It still blocks (FR-540).
    expect(await ignored(on, [cart])).toBe(false);
    // Read again, nothing is told twice.
    await on.quarantine.look(floorId);
    expect(await proposed(on)).toHaveLength(1);
    expect((await on.quarantine.tests(floorId)).read).toBe("working");
  });

  it("does not propose one whose commits are more than 14 days apart", async () => {
    const on = await start();
    await flake(on);
    await on.quarantine.look(floorId);
    on.pass(15 * day);
    // Evidence kept as if it came now.
    await on.stores.flakyTests.addEvidence(floorId, cart, {
      sha: "d00d1e5",
      failedUrl: "https://github.com/a/b/actions/runs/1/attempts/1",
      passedUrl: "https://github.com/a/b/actions/runs/1/attempts/2",
      seenAt: on.now().toISOString(),
    });
    await on.quarantine.look(floorId);
    expect(await only(on)).toMatchObject({ state: "suspected" });
  });

  it("says when the App lacks Actions, or no run has a report (FR-538)", async () => {
    const without = await start({ actions: false });
    await flake(without);
    await without.quarantine.look(floorId);
    expect((await without.quarantine.tests(floorId)).read).toBe(
      "not_permitted",
    );
    await without.close();
    const on = await start();
    on.ci("failure", {
      sha: await on.push({ "a.txt": "a" }),
      artifacts: { build: zipOf({ "index.js": "x" }) },
    });
    await on.quarantine.look(floorId);
    expect((await on.quarantine.tests(floorId)).read).toBe("no_reports");
  });
});

describe("the Owner's choice (FR-540 to FR-543)", () => {
  it("files an issue, and ignores that failure alone from then on (scenarios 2 and 3)", async () => {
    const on = await quarantined();
    const test = await only(on);
    expect(test.state).toBe("quarantined");
    expect(Date.parse(test.endsAt ?? "") - on.now().getTime()).toBeCloseTo(
      quarantineDays * day,
      -5,
    );
    const issue = await on.fake
      .repository(shop)
      .getIssue(test.issue?.number ?? 0);
    expect(issue.title).toBe(`Fix flaky test: ${cart}`);
    expect(issue.body).toContain(`\`${cart}\``);
    expect(issue.body.match(/attempts\/1/g)).toHaveLength(2);
    // Worked only once the Owner hands it over.
    expect(issue.labels).toEqual([]);
    expect(await on.events("flaky_test.quarantined")).toMatchObject([
      { test: cart, issue: issue.number },
    ]);
    expect(await proposed(on)).toEqual([]);

    expect(await ignored(on, [cart])).toBe(true);
    expect(await on.events("flaky_test.failure_ignored")).toMatchObject([
      { check: "test", tests: [cart] },
    ]);
    // Something else fails too: it blocks.
    expect(await ignored(on, [cart, pay])).toBe(false);
    expect(await ignored(on, [pay])).toBe(false);
  });

  it("keeps it blocking, and asks again only on new evidence", async () => {
    const on = await start();
    await flake(on);
    await flake(on);
    await on.quarantine.look(floorId);
    const [notice] = await proposed(on);
    on.pass(60_000);
    await on.notices.act(notice?.id ?? "", flakyTestActions.keepBlocking);
    expect(await only(on)).toMatchObject({ state: "declined" });
    expect(await on.events("flaky_test.declined")).toHaveLength(1);
    expect(await ignored(on, [cart])).toBe(false);
    await on.quarantine.look(floorId);
    expect(await proposed(on)).toEqual([]);

    await on.stores.flakyTests.addEvidence(floorId, cart, {
      sha: "d00d1e5",
      failedUrl: "https://github.com/a/b/actions/runs/1/attempts/1",
      passedUrl: "https://github.com/a/b/actions/runs/1/attempts/2",
      seenAt: new Date(on.now().getTime() + 1000).toISOString(),
    });
    await on.quarantine.look(floorId);
    expect(await proposed(on)).toHaveLength(1);
  });

  it("ends when its issue is closed, and the test blocks again (scenario 4)", async () => {
    const on = await quarantined();
    const test = await only(on);
    on.pass(5 * day);
    expect(await ignored(on, [cart])).toBe(true);
    await on.fake.repository(shop).closeIssue(test.issue?.number ?? 0);
    // At once, before the next look finds it.
    expect(await ignored(on, [cart])).toBe(false);
    expect(await only(on)).toMatchObject({
      state: "ended",
      endReason: "fix_merged",
    });
    expect(await on.events("flaky_test.quarantine_ended")).toMatchObject([
      { test: cart, reason: "fix_merged" },
    ]);
  });

  it("ends after 14 days, and may be approved again", async () => {
    const on = await quarantined();
    on.pass(14 * day - 60_000);
    expect(await ignored(on, [cart])).toBe(true);
    on.pass(120_000);
    await on.quarantine.look(floorId);
    const test = await only(on);
    expect(test).toMatchObject({ state: "ended", endReason: "expired" });
    expect(await ignored(on, [cart])).toBe(false);
    await on.quarantine.quarantine(floorId, test.id);
    expect(await only(on)).toMatchObject({
      state: "quarantined",
      // Its issue is still open, so it is still the one.
      issue: test.issue,
      endReason: null,
    });
    expect(await ignored(on, [cart])).toBe(true);
  });

  it("may be made in Floor Settings, which closes the Notice, and only once", async () => {
    const on = await start();
    await flake(on);
    await flake(on);
    await on.quarantine.look(floorId);
    const { id } = await only(on);
    await on.quarantine.quarantine(floorId, id);
    expect(await proposed(on)).toEqual([]);
    await expect(on.quarantine.quarantine(floorId, id)).rejects.toThrow(
      FlakyTestError,
    );
    await expect(on.quarantine.end("blog", id)).rejects.toThrow(
      "There is no such flaky test on this Floor.",
    );
    await on.quarantine.end(floorId, id);
    expect(await only(on)).toMatchObject({ endReason: "owner" });
    await expect(on.quarantine.end(floorId, id)).rejects.toThrow(
      "not in Quarantine",
    );
  });
});

describe("what is ignored (FR-544, FR-545)", () => {
  it("is only a check the Owner named, that GitHub Actions ran", async () => {
    const on = await quarantined();
    const record = await on.stores.floors.get(floorId);
    if (record === undefined) {
      throw new Error("There is no Floor.");
    }
    for (const changes of [{ name: "other" }, { app: "other-ci" }]) {
      const sha = await on.push({ "b.txt": String(Math.random()) });
      on.ci("failure", { ...changes, artifacts: reportOf(cart) });
      const { ignored: none } = await on.quarantine.allow(
        record,
        await on.fake.repository(shop).listCheckRuns(sha),
      );
      expect(none).toEqual([]);
    }
  });

  it("does not break the default branch, and turns one it broke green", async () => {
    const on = await quarantined();
    await on.look();
    await on.push({ "c.txt": "c" });
    on.ci("failure", { artifacts: reportOf(cart) });
    await on.look();
    expect(await on.broken()).toBeUndefined();
    expect(await on.events("merge_watch.check_rerun")).toEqual([]);
    // It blocks again, once the Quarantine ends.
    const test = await only(on);
    await on.quarantine.end(floorId, test.id);
    await on.look();
    on.ci("failure", { artifacts: reportOf(cart) });
    await on.look();
    expect(await on.broken()).toBeDefined();
    // And approved again, the branch is green.
    await on.quarantine.quarantine(floorId, test.id);
    await on.look();
    expect(await on.broken()).toBeUndefined();
    expect(await on.events("merge_watch.green")).toHaveLength(1);
  });
});
