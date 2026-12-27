import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, databaseEventStore } from "@ai-office/events";
import { actionsAppSlug } from "@ai-office/github";
import { mergeWatchActions } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import { databaseStores } from "../stores.ts";
import { shop, watchedFloor, type WatchedFloor } from "./watched-floor.ts";

// Merge Watch on one Floor (its PRD, FR-202 to FR-214; ADR 0024): the fake
// GitHub says how the checks went, and a local Git remote takes the
// reverts. Every case runs with its stores in memory and in Postgres 18.

type Case = (floor: WatchedFloor) => Promise<void>;

const cases: readonly (readonly [string, Case])[] = [
  [
    "reports a break once, naming its checks and Suspects, and closes the Notice when the branch is green (FR-203, FR-205, FR-209)",
    async (floor) => {
      const number = await floor.open("Add a basket", { "src/a.ts": "1\n" });
      const sha = await floor.merge(number);
      await floor.breaks();
      await floor.look();
      const notice = await floor.broken();
      expect(notice?.title).toBe(
        `web-shop's default branch is broken: test fails since PR #${String(number)}`,
      );
      expect(notice?.ciRunUrl).toContain("http");
      expect(notice?.links.map(({ label }) => label)).toEqual([
        "test run",
        `PR #${String(number)}: Add a basket`,
      ]);
      // Another person's pull request is never reverted (FR-211).
      expect(notice?.actions.map(({ id }) => id)).toEqual([
        mergeWatchActions.fix,
        mergeWatchActions.leave,
      ]);
      expect(await floor.events("merge_watch.broken")).toMatchObject([
        { sha, checks: ["test"], suspects: [{ pullRequest: number }] },
      ]);
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "broken",
        checks: [{ name: "test" }],
      });

      // Another check passing is not enough.
      await floor.push({ "src/a.ts": "2\n" });
      floor.ci("success", { name: "lint" });
      await floor.look();
      expect(await floor.broken()).toBeDefined();
      floor.ci("success");
      await floor.look();
      expect(await floor.broken()).toBeUndefined();
      expect(await floor.events("merge_watch.green")).toHaveLength(1);
      expect(await floor.events("merge_watch.broken")).toHaveLength(1);
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "watched",
        brokenAt: null,
      });
    },
  ],
  [
    "does not report a check that was failing already, or that never ran before (FR-203)",
    async (floor) => {
      await floor.push({ a: "1" });
      floor.ci("failure", { name: "new" });
      floor.ci("success");
      await floor.look();
      await floor.push({ a: "2" });
      floor.ci("failure", { name: "new" });
      floor.ci("success");
      await floor.look();
      await floor.look();
      expect(await floor.broken()).toBeUndefined();
      expect(await floor.events("merge_watch.broken")).toEqual([]);
      expect(await floor.events("merge_watch.check_rerun")).toEqual([]);
    },
  ],
  [
    "takes a check that passes when re-run for flaky: no Notice, both results in the Activity Feed (FR-204, scenario 4)",
    async (floor) => {
      const sha = await floor.merge(await floor.open("Tidy", { b: "1" }, 4));
      floor.ci("failure");
      await floor.look();
      floor.ci("success");
      await floor.look();
      await floor.look();
      expect(await floor.notices.open({ floorId: "web-shop" })).toEqual([]);
      expect(await floor.events("merge_watch.check_rerun")).toMatchObject([
        { sha, check: "test" },
      ]);
      expect(await floor.events("merge_watch.rerun_finished")).toMatchObject([
        { sha, check: "test", result: "passed" },
      ]);
    },
  ],
  [
    "re-runs a commit's checks at most once (FR-204)",
    async (floor) => {
      await floor.push({ b: "1" });
      await floor.breaks();
      await floor.look();
      expect(await floor.events("merge_watch.check_rerun")).toHaveLength(1);
      expect(await floor.events("merge_watch.rerun_finished")).toMatchObject([
        { result: "failed" },
      ]);
      expect(await floor.broken()).toBeDefined();
    },
  ],
  [
    "counts the first failure of another CI service's check, and says it was not re-run (FR-204)",
    async (floor) => {
      floor.ci("success", { name: "build", app: "circleci" });
      await floor.push({ b: "1" });
      floor.ci("success");
      floor.ci("failure", { name: "build", app: "circleci" });
      await floor.look();
      const notice = await floor.broken();
      expect(notice?.title).toContain(
        "not re-run, so this may be a flaky test",
      );
      expect(notice?.positions[0]?.text).toContain(
        "not re-run, so this may be a flaky test",
      );
      expect(await floor.events("merge_watch.check_rerun")).toEqual([]);
    },
  ],
  [
    "lists each failed check's Suspects from its own last pass, the one whose file it names first (FR-210, scenario 2)",
    async (floor) => {
      floor.ci("success", { name: "lint" });
      const first = await floor.open("Basket totals", { "src/total.ts": "1" });
      const second = await floor.open("Banner", { "src/banner.ts": "1" });
      const middle = await floor.merge(first);
      // Lint reports on the first merge, the tests only on the second.
      floor.ci("success", { name: "lint", sha: middle });
      await floor.merge(second);
      const output = {
        summary: "1 failed",
        annotations: [
          {
            path: "src/total.ts",
            line: 3,
            title: "wrong",
            message: "Expected 3",
          },
        ],
      };
      floor.ci("failure", { name: "lint" });
      floor.ci("failure", { output });
      await floor.look();
      floor.ci("failure", { name: "lint" });
      floor.ci("failure", { output });
      await floor.look();
      const record = await floor.stores.mergeWatch.openBreak("web-shop");
      const suspectsOf = (name: string) =>
        record?.checks
          .find((check) => check.name === name)
          ?.suspects.map(({ number }) => number);
      expect(suspectsOf("test")).toEqual([first, second]);
      expect(suspectsOf("lint")).toEqual([second]);
      const notice = await floor.broken();
      expect(notice?.positions[1]?.text).toMatch(
        new RegExp(
          `^PR #${String(first)}: Basket totals \\(the failure names a file it changed\\)\nPR #${String(second)}: Banner`,
        ),
      );
      expect(await floor.events("merge_watch.broken")).toMatchObject([
        {
          suspects: expect.arrayContaining([
            expect.objectContaining({ pullRequest: first }),
            expect.objectContaining({ pullRequest: second }),
          ]) as unknown,
        },
      ]);
    },
  ],
  [
    "lists Suspects newest first when the check says nothing, a direct push among them (FR-210)",
    async (floor) => {
      const number = await floor.open("Banner", { "src/banner.ts": "1" }, 9);
      await floor.merge(number);
      const pushed = await floor.push(
        { "src/x.ts": "1" },
        { message: "feat: straight to main" },
      );
      await floor.breaks();
      const record = await floor.stores.mergeWatch.openBreak("web-shop");
      expect(record?.checks[0]?.suspects).toMatchObject([
        {
          kind: "push",
          sha: pushed,
          title: "feat: straight to main",
          byAiOffice: false,
        },
        { kind: "pull_request", number, byAiOffice: true, issues: [9] },
      ]);
      // Several Suspects: no revert (FR-211).
      expect(record?.revert).toBeNull();
      expect(await floor.events("merge_watch.revert_opened")).toEqual([]);
    },
  ],
  [
    "prepares a revert of the only Suspect AI Office opened, by the Owner, and merges it when they choose (FR-211, FR-212)",
    async (floor) => {
      const number = await floor.open("Totals", { "src/total.ts": "1\n" }, 4);
      await floor.merge(number);
      await floor.breaks();
      expect(floor.errors).toEqual([]);
      const [opened] = await floor.events("merge_watch.revert_opened");
      expect(opened).toMatchObject({ reverts: number });
      const client = floor.fake.repository(shop);
      const revert = await client.getPullRequest(opened?.pullRequest ?? 0);
      expect(revert.title).toBe('Revert "Totals"');
      expect(revert.body).toContain(`Reverts #${String(number)}`);
      expect(
        await gitIn(
          floor.remote,
          "log",
          "-1",
          "--format=%an <%ae>",
          revert.head.name,
        ),
      ).toBe("Sam Owner <sam@company.example>");
      expect(
        await gitIn(
          floor.remote,
          "diff",
          "--name-status",
          "main",
          revert.head.name,
        ),
      ).toBe("D\tsrc/total.ts");
      const notice = await floor.broken();
      expect(notice?.actions.map(({ label }) => label)).toEqual([
        "Merge the revert",
        "Have the coder fix it",
        "Leave it to me",
      ]);
      expect(await floor.watch.ownerOnly("web-shop", [], revert.number)).toBe(
        "it reverts a merge, and only you merge a revert",
      );
      // Looked at again, nothing merges it.
      await floor.look();
      expect((await client.getPullRequest(revert.number)).state).toBe("open");

      await floor.act(mergeWatchActions.mergeRevert);
      expect((await client.getPullRequest(revert.number)).merged).toBe(true);
      expect(await floor.events("merge_watch.chosen")).toMatchObject([
        { choice: "revert", pullRequest: revert.number },
      ]);
      floor.ci("success");
      await floor.look();
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "watched",
      });
      // Counted against its issue, once (FR-214).
      expect(await floor.stores.mergeWatch.blamedFor("web-shop", 4)).toBe(1);
      // Known to have broken it, for Known Bugs (FR-371).
      expect(
        await floor.stores.mergeWatch.acceptedBreaks("web-shop"),
      ).toMatchObject([{ choice: "revert" }]);
    },
  ],
  [
    "says a revert that does not come out cleanly could not be made, and leaves no pull request (FR-211)",
    async (floor) => {
      const number = await floor.open("Basket", { "src/a.ts": "one\n" }, 4);
      const merged = await floor.merge(number);
      // Built on before CI reported on the merge.
      await floor.push({ "src/a.ts": "one, and two\n" });
      floor.ci("failure", { sha: merged });
      await floor.look();
      floor.ci("failure", { sha: merged });
      await floor.look();
      const notice = await floor.broken();
      expect(notice?.positions[1]?.text).toContain("could not be reverted");
      expect(notice?.actions.map(({ id }) => id)).not.toContain(
        mergeWatchActions.mergeRevert,
      );
      expect(
        await floor.fake.repository(shop).listPullRequests({ state: "open" }),
      ).toEqual([]);
      expect(await gitIn(floor.remote, "branch", "--list", "*revert*")).toBe(
        "",
      );
    },
  ],
  [
    "closes an unmerged revert when the Owner leaves it, and stays broken until green (FR-212)",
    async (floor) => {
      await floor.merge(await floor.open("Totals", { "src/t.ts": "1\n" }, 4));
      await floor.breaks();
      const [opened] = await floor.events("merge_watch.revert_opened");
      await floor.act(mergeWatchActions.leave);
      const client = floor.fake.repository(shop);
      const revert = await client.getPullRequest(opened?.pullRequest ?? 0);
      expect(revert).toMatchObject({ state: "closed", merged: false });
      await floor.look();
      expect(await floor.broken()).toBeUndefined();
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "broken",
      });
      expect(await floor.stores.mergeWatch.blamedFor("web-shop", 4)).toBe(0);
      expect(await floor.stores.mergeWatch.acceptedBreaks("web-shop")).toEqual(
        [],
      );
    },
  ],
  [
    "files one issue for a coder, however often it is chosen, and closes the revert once its fix merges (FR-212, FR-213)",
    async (floor) => {
      const number = await floor.open("Totals", { "src/t.ts": "1\n" }, 4);
      await floor.merge(number);
      await floor.breaks({ output: { summary: "Expected 3, got 4" } });
      const notice = await floor.broken();
      await floor.notices.act(notice?.id ?? "", mergeWatchActions.fix);
      await floor.notices
        .act(notice?.id ?? "", mergeWatchActions.fix)
        .catch(() => undefined);
      const client = floor.fake.repository(shop);
      const filed = (await client.listIssues({ state: "all" })).filter(
        ({ title }) => title.startsWith("Fix the default branch"),
      );
      expect(filed).toHaveLength(1);
      const [issue] = filed;
      expect(issue?.title).toBe(
        `Fix the default branch: test fails since PR #${String(number)}`,
      );
      expect(issue?.body).toContain(`- #${String(number)}, for #4`);
      expect(issue?.body).toContain("> Expected 3, got 4");
      expect(issue?.labels).toEqual(
        expect.arrayContaining(["ai-office", "needs-work"]),
      );
      const fix = issue?.number ?? 0;
      expect(floor.queue.items).toEqual([
        { floorId: "web-shop", issue: fix, stage: "needs-work" },
      ]);
      expect(await floor.watch.isFix("web-shop", fix)).toBe(true);
      expect(await floor.watch.isFix("web-shop", 4)).toBe(false);
      expect(await floor.watch.ownerOnly("web-shop", [fix], 99)).toBe(
        "it fixes the broken default branch",
      );
      expect(await floor.stores.mergeWatch.blamedFor("web-shop", 4)).toBe(1);
      // Known to have broken it, for Known Bugs (FR-371).
      expect(
        await floor.stores.mergeWatch.acceptedBreaks("web-shop"),
      ).toMatchObject([{ choice: "fix" }]);

      const [opened] = await floor.events("merge_watch.revert_opened");
      await floor.merge(await floor.open("Right totals", { t: "2" }, fix));
      await floor.look();
      expect(
        await client.getPullRequest(opened?.pullRequest ?? 0),
      ).toMatchObject({ state: "closed", merged: false });
      floor.ci("success");
      await floor.look();
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "watched",
      });
    },
  ],
  [
    "counts nothing on the Scorecard with several Suspects (FR-214)",
    async (floor) => {
      await floor.merge(await floor.open("One", { one: "1" }, 4));
      await floor.merge(await floor.open("Two", { two: "1" }, 5));
      await floor.breaks();
      await floor.act(mergeWatchActions.fix);
      expect(await floor.stores.mergeWatch.blamedFor("web-shop", 4)).toBe(0);
      expect(await floor.stores.mergeWatch.blamedFor("web-shop", 5)).toBe(0);
    },
  ],
  [
    "holds a merge while broken, and queues it again when green (FR-207)",
    async (floor) => {
      const held = await floor.open("Later", { later: "1" }, 7);
      const pullRequest = { number: held, url: "https://github.example/pr/1" };
      expect(
        await floor.watch.hold("web-shop", 7, pullRequest),
      ).toBeUndefined();
      await floor.push({ x: "1" });
      await floor.breaks();
      // Another Floor's merges are its own.
      expect(await floor.watch.hold("blog", 7, pullRequest)).toBeUndefined();
      expect(await floor.watch.hold("web-shop", 7, pullRequest)).toBe(
        "the default branch, main, is broken (test fails)",
      );
      await floor.watch.hold("web-shop", 7, pullRequest);
      expect(await floor.events("merge_watch.merge_held")).toHaveLength(1);
      const info = (await floor.notices.open({ floorId: "web-shop" })).filter(
        ({ kind }) => kind === "info",
      );
      expect(info.map(({ title }) => title)).toEqual([
        `PR #${String(held)} is held: the default branch, main, is broken (test fails). It is looked at again once the branch is green.`,
      ]);
      expect(floor.queue.items).toEqual([]);
      await floor.push({ x: "2" });
      floor.ci("success");
      await floor.look();
      expect(floor.queue.items).toEqual([
        { floorId: "web-shop", issue: 7, stage: "ready-to-merge" },
      ]);
      expect(await floor.notices.open({ floorId: "web-shop" })).toEqual([]);
    },
  ],
  [
    "stops watching when switched off, letting held merges go, and starts afresh when on (FR-202)",
    async (floor) => {
      await floor.push({ x: "1" });
      await floor.breaks();
      await floor.watch.hold("web-shop", 7, {
        number: 12,
        url: "https://github.example/pr/12",
      });
      await floor.stores.floors.update("web-shop", { mergeWatch: false });
      await floor.look();
      expect(await floor.notices.open({ floorId: "web-shop" })).toEqual([]);
      expect(floor.queue.items).toMatchObject([{ issue: 7 }]);
      expect(await floor.watch.status("web-shop")).toMatchObject({
        state: "off",
      });
      await floor.push({ x: "2" });
      floor.ci("failure", { name: "other" });
      await floor.look();
      expect(await floor.events("merge_watch.broken")).toHaveLength(1);
      expect(await floor.watch.since("web-shop", "a".repeat(40))).toBe(
        "unwatched",
      );
    },
  ],
  [
    "says how the branch stands since a merge",
    async (floor) => {
      const sha = await floor.merge(await floor.open("One", { one: "1" }, 4));
      expect(await floor.watch.since("web-shop", sha)).toBe("waiting");
      floor.ci("success");
      expect(await floor.watch.since("web-shop", sha)).toBe("green");
      const next = await floor.push({ two: "1" });
      await floor.breaks();
      expect(await floor.watch.since("web-shop", next)).toBe("broken");
    },
  ],
];

describe("Merge Watch", () => {
  let floor: WatchedFloor | undefined;
  afterEach(async () => {
    await floor?.close();
    floor = undefined;
  });

  for (const [name, run] of cases) {
    it(name, async () => {
      floor = await watchedFloor();
      await run(floor);
    });
    postgresTest(name, async ({ database }) => {
      floor = await watchedFloor({
        stores: databaseStores(database.db),
        bus: createEventBus({ store: databaseEventStore(database.db) }),
      });
      await run(floor);
    });
  }

  it("counts the first failure without the Actions permission (FR-204)", async () => {
    floor = await watchedFloor({ actions: false });
    await floor.push({ b: "1" });
    floor.ci("failure", { app: actionsAppSlug });
    await floor.look();
    expect((await floor.broken())?.title).toContain(
      "not re-run, so this may be a flaky test",
    );
    expect(await floor.events("merge_watch.check_rerun")).toEqual([]);
  });

  it("has nothing to watch without CI on the default branch (FR-206)", async () => {
    floor = await watchedFloor({ ci: false });
    await floor.push({ b: "1" });
    await floor.look();
    expect(await floor.watch.status("web-shop")).toMatchObject({
      state: "no_ci",
    });
    expect(await floor.notices.open({ floorId: "web-shop" })).toEqual([]);
    // CI is added: watched from its first result.
    floor.ci("success");
    await floor.look();
    expect(await floor.watch.status("web-shop")).toMatchObject({
      state: "watched",
    });
  });

  it("reports one break whether a webhook woke it, polling did, or both (FR-202)", async () => {
    floor = await watchedFloor();
    await floor.push({ b: "1" });
    floor.ci("failure", { app: "circleci", name: "test" });
    floor.ci("success");
    await floor.push({ b: "2" });
    await floor.breaks();
    floor.watch.changed("web-shop");
    floor.watch.changed("web-shop");
    floor.watch.start();
    await floor.look();
    await floor.look();
    expect(await floor.events("merge_watch.broken")).toHaveLength(1);
  });
});
