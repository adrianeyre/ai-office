import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  type EventBus,
} from "@ai-office/events";
import { GitHubError, type GitHubApp } from "@ai-office/github";
import { afterEach, describe, expect, it } from "vitest";

import { shop } from "../merge-watch/watched-floor.ts";
import { databaseStores, type OfficeStores } from "../stores.ts";
import {
  causeComments,
  createProductionWatch,
  type ProductionWatchError,
} from "./production-watch.ts";
import { watchingFloor, type WatchingFloor } from "./watching-floor.ts";

// Production Watch end to end (its PRD, §5 and FR-449 to FR-462), against a
// fake Sentry and the fake GitHub: in memory, and the main run in Postgres.

const minute = 60_000;
const hour = 60 * minute;

let floor: WatchingFloor;
afterEach(async () => {
  await floor.close();
});

const checkout = {
  type: "TypeError",
  value: "Cannot read properties of undefined (reading 'total')",
  count: 34,
  userCount: 12,
  frames: [
    { filename: "app:///src/checkout.ts", function: "total", lineNo: 12 },
    { filename: "node_modules/lib/index.js", function: "call", inApp: false },
    { filename: "app:///src/basket.ts", function: "sum", lineNo: 3 },
    { filename: "app:///src/not-ours.ts", function: "other", lineNo: 1 },
  ],
};

/** Merges it, and has it deployed to production. */
const goLive = async (
  title: string,
  files: Record<string, string>,
  issue?: number,
) => {
  const landed = await floor.land(title, {
    files,
    ...(issue === undefined ? {} : { issue }),
  });
  await floor.deployments.deploy("web-shop", landed.sha);
  await floor.finish();
  return landed;
};

async function mainRun(options: { stores?: OfficeStores; bus?: EventBus }) {
  floor = await watchingFloor({ staging: null, baseline: false, ...options });
  const { sentry } = floor;
  // There already: the baseline, which files nothing (FR-450).
  const old = sentry.add({ type: "OldError", count: 900 });
  await floor.reads();
  sentry.happens(old.id, floor.now(), 50);
  await floor.reads();
  expect(await floor.filed()).toEqual([]);

  await goLive("Basket", { "src/basket.ts": "1", "src/checkout.ts": "1" });
  const totals = await floor.land("Totals", {
    files: { "src/checkout.ts": "2" },
  });
  const prices = await floor.land("Prices", { files: { "src/price.ts": "1" } });
  await floor.deployments.deploy("web-shop", prices.sha);
  await floor.finish();
  floor.pass(20 * minute);

  // A new error: one issue, with what FR-453 names and nothing else.
  const error = sentry.add(checkout);
  await floor.reads();
  const [issue, ...others] = await floor.filed();
  expect(others).toEqual([]);
  expect(issue?.title).toBe(
    "Fix a production error: TypeError in src/checkout.ts",
  );
  // It waits for the Owner (FR-455).
  expect(issue?.labels).toEqual(["production-error"]);
  const body = issue?.body ?? "";
  expect(body).toContain("- **Error:** `TypeError`");
  expect(body).toContain(
    "`Cannot read properties of undefined (reading 'total')`",
  );
  expect(body).toContain("- **Occurrences:** 34");
  expect(body).toContain("- **People affected:** 12");
  expect(body).toContain("- **First seen:** ");
  expect(body).toContain("- **Last seen:** ");
  expect(body).toContain(
    `https://sentry.example.com/organizations/acme/issues/${error.id}/`,
  );
  // The frames in the repository's own files, the top first.
  expect(body).toContain("- `src/checkout.ts`, line 12, in `total`");
  expect(body).toContain("- `src/basket.ts`, line 3, in `sum`");
  expect(body).not.toMatch(/node_modules|not-ours/);
  // Suspects: what that Deployment brought, not the one before; the one
  // that changed its file first, with that reason (FR-458).
  const suspects = body.slice(body.indexOf("## Suspected"));
  expect(suspects).toContain("suspicions, not proof");
  expect(suspects).toMatch(
    new RegExp(
      `#${String(totals.number)} \`Totals\`, which changed \`src/checkout\\.ts\`\\n- #${String(prices.number)} \`Prices\`\\n`,
    ),
  );
  expect(suspects).not.toContain("Basket");
  // Its event has no word of the error's (FR-462).
  const [event, ...more] = await floor.events("production_error.filed");
  expect(more).toEqual([]);
  expect(event).toMatchObject({
    issue: issue?.number,
    occurrences: 34,
    returned: false,
  });
  expect(JSON.stringify(event)).not.toContain("Cannot read");

  // It repeats: one comment, at most once an hour, on the same issue.
  const number = issue?.number ?? 0;
  sentry.happens(error.id, floor.now(), 6);
  await floor.reads();
  expect(await floor.comments(number)).toEqual([]);
  floor.pass(hour);
  sentry.happens(error.id, floor.now(), 10);
  await floor.reads();
  const [counts, ...rest] = await floor.comments(number);
  expect(rest).toEqual([]);
  expect(counts).toContain("- **Occurrences:** 50");
  sentry.happens(error.id, floor.now(), 5);
  await floor.reads();
  expect(await floor.comments(number)).toEqual([counts]);
  floor.pass(hour);
  sentry.happens(error.id, floor.now(), 5);
  await floor.reads();
  expect(await floor.comments(number)).toHaveLength(1);
  expect((await floor.comments(number))[0]).toContain("- **Occurrences:** 60");
  expect(await floor.filed()).toHaveLength(1);

  // Resolved in Sentry, before anyone had it worked: closed (FR-456).
  sentry.get(error.id).status = "resolved";
  await floor.reads();
  expect((await floor.filed())[0]?.state).toBe("closed");
  expect((await floor.comments(number)).at(-1)).toContain(
    "resolved in Sentry. Work had not started",
  );
  expect(await floor.events("production_error.settled")).toMatchObject([
    { issue: number, closed: true },
  ]);

  const overview = await floor.production.overview("web-shop");
  expect(overview).toMatchObject({
    hasToken: true,
    state: "reading",
    reason: "",
    waiting: 0,
    errors: [{ issue: number, occurrences: 60, certain: true, closed: true }],
  });
  // How many each reading found, for a Staged Rollout's figures.
  const found = await floor.stores.productionWatch.counts(
    "web-shop",
    new Date(0),
    new Date("2100-01-01T00:00:00Z"),
  );
  expect(found.reduce((sum, { occurrences }) => sum + occurrences, 0)).toBe(
    50 + 60,
  );
  expect(found.reduce((sum, { newErrors }) => sum + newErrors, 0)).toBe(1);
  // Nothing in Sentry was changed: only read (#230).
  expect(sentry.asked.every((asked) => asked.startsWith("GET "))).toBe(true);
  expect(floor.errors).toEqual([]);
}

describe("Production Watch", () => {
  it("files a new error once, updates it hourly and closes it when resolved", () =>
    mainRun({}));

  postgresTest(
    "does the same on Postgres",
    async ({ database }) => {
      await mainRun({
        stores: databaseStores(database.db),
        bus: createEventBus({ store: databaseEventStore(database.db) }),
      });
    },
    60_000,
  );

  describe("reading", () => {
    it("reads every page, and only what changed after the first time", async () => {
      floor = await watchingFloor({ settings: null, baseline: false });
      const { sentry } = floor;
      sentry.pageSize = 2;
      for (let index = 0; index < 5; index += 1) {
        sentry.add();
      }
      await floor.reads();
      expect(sentry.asked).toHaveLength(3);
      expect(sentry.asked[0]).toContain(
        "query=is%3Aunresolved+project%3Aweb-shop",
      );
      expect(sentry.asked[0]).toContain("environment=production");
      expect(
        (await floor.stores.productionWatch.errors.list("web-shop")).map(
          ({ baseline }) => baseline,
        ),
      ).toEqual([true, true, true, true, true]);
      floor.pass(hour);
      await floor.reads();
      sentry.add();
      sentry.asked.length = 0;
      await floor.reads();
      // The first page ends with one seen before the last reading.
      expect(
        sentry.asked.filter((asked) => asked.includes("is%3Aunresolved")),
      ).toHaveLength(1);
      expect(await floor.filed()).toHaveLength(1);
    });

    it("waits as long as the rate limit says, and goes on", async () => {
      floor = await watchingFloor({ settings: null });
      floor.sentry.add();
      floor.sentry.limited = 2;
      await floor.reads();
      expect(floor.waits).toEqual([2000, 2000]);
      expect(await floor.filed()).toHaveLength(1);
      // Longer than a reading may wait: a failure, not "no errors".
      floor.sentry.limited = 1;
      floor.sentry.retryAfter = 3600;
      await floor.reads();
      expect(await floor.production.overview("web-shop")).toMatchObject({
        state: "failing",
        reason: "Sentry's rate limit was reached, and did not end in time.",
      });
    });

    it("tells the Owner once after three failures in a row, and closes that when it works", async () => {
      floor = await watchingFloor({ settings: null });
      const { sentry } = floor;
      sentry.add();
      await floor.reads();
      const [issue] = await floor.filed();
      sentry.add({ type: "Unseen" });
      sentry.revoked = true;
      await floor.reads();
      await floor.reads();
      expect(await floor.board()).toEqual([]);
      await floor.reads();
      await floor.reads();
      const [notice, ...others] = await floor.board();
      expect(others).toEqual([]);
      expect(notice).toMatchObject({
        kind: "action",
        title: "web-shop's production errors cannot be read from Sentry",
        details: expect.stringContaining(
          "Sentry refused the token: it may have been revoked.",
        ) as unknown,
        actions: [{ href: "/floor-settings/web-shop#production-watch" }],
      });
      expect(await floor.events("production_watch.read_failed")).toEqual([
        expect.objectContaining({
          reason: "Sentry refused the token: it may have been revoked.",
        }),
      ]);
      // Nothing was closed, and nothing is said to be well.
      expect((await floor.filed()).map(({ state }) => state)).toEqual(["open"]);
      expect(await floor.comments(issue?.number ?? 0)).toEqual([]);

      sentry.revoked = false;
      await floor.reads();
      expect(await floor.board()).toEqual([]);
      // What came meanwhile is filed now.
      expect(await floor.filed()).toHaveLength(2);
    });

    it("starts afresh for another project, and stops when it is turned off", async () => {
      floor = await watchingFloor({ settings: null });
      floor.sentry.add();
      await floor.watches({ environment: "eu" });
      await floor.reads();
      // Its first reading: what is there is the baseline.
      expect(await floor.filed()).toEqual([]);
      await floor.watches(null);
      floor.sentry.asked.length = 0;
      floor.sentry.add();
      await floor.reads();
      expect(floor.sentry.asked).toEqual([]);
      expect((await floor.production.overview("web-shop")).state).toBe("off");
    });

    it("never sends the token to another address than its own", async () => {
      floor = await watchingFloor({ settings: null });
      await floor.watches({ address: "https://elsewhere.example" });
      floor.sentry.asked.length = 0;
      await floor.reads();
      expect(floor.sentry.asked).toEqual([]);
      expect((await floor.production.overview("web-shop")).state).toBe(
        "no_token",
      );
      await expect(floor.production.test("web-shop")).rejects.toMatchObject({
        code: "production_watch_no_token",
      } satisfies Partial<ProductionWatchError>);
    });

    it("tests by reading one page, and says what is wrong", async () => {
      floor = await watchingFloor({ settings: null });
      expect(await floor.production.test("web-shop")).toEqual({
        works: true,
        message: "Sentry's errors can be read.",
      });
      floor.sentry.revoked = true;
      expect(await floor.production.test("web-shop")).toEqual({
        works: false,
        message: "Sentry refused the token: it may have been revoked.",
      });
      floor.sentry.revoked = false;
      floor.sentry.fails = 502;
      const { message } = await floor.production.test("web-shop");
      expect(message).toBe("Sentry answered with status 502.");
      floor.sentry.fails = undefined;
      await floor.watches({ project: "typo" });
      expect((await floor.production.test("web-shop")).message).toContain(
        "is “typo” a project of that organisation?",
      );
    });
  });

  describe("filing", () => {
    /** GitHub fails in the middle of filing. */
    const failing = (
      github: GitHubApp,
      when: "before" | "after",
    ): Pick<GitHubApp, "repository"> => {
      let failed = false;
      return {
        repository(name) {
          const client = github.repository(name);
          return Object.assign(Object.create(client) as typeof client, {
            async createIssue(input: Parameters<typeof client.createIssue>[0]) {
              if (failed) {
                return client.createIssue(input);
              }
              failed = true;
              if (when === "after") {
                await client.createIssue(input);
              }
              throw new GitHubError(502, "Bad gateway");
            },
          });
        },
      };
    };

    it.each(["before", "after"] as const)(
      "files an error once when AI Office stops just %s GitHub has it",
      async (when) => {
        floor = await watchingFloor({ settings: null });
        const { sentry } = floor;
        sentry.add(checkout);
        await floor.production.stop();
        const stopping = createProductionWatch({
          store: floor.stores.productionWatch,
          floors: floor.stores.floors,
          tokens: { value: () => Promise.resolve(sentry.token) },
          deployments: floor.stores.deployments,
          github: failing(floor.github, when),
          events: floor.bus,
          notices: floor.notices,
          fetch: sentry.fetch,
          now: floor.now,
        });
        await expect(stopping.read("web-shop")).rejects.toThrow("Bad gateway");
        await stopping.stop();
        floor.restartWatch();
        await floor.reads();
        await floor.reads();
        expect(await floor.filed()).toHaveLength(1);
        expect(await floor.events("production_error.filed")).toHaveLength(1);
        expect(
          (await floor.production.overview("web-shop")).errors,
        ).toHaveLength(1);
      },
    );

    it("files the limit a day, those that happen most first, and says once how many wait", async () => {
      floor = await watchingFloor({ settings: null });
      const { sentry } = floor;
      const errors = Array.from({ length: 40 }, (_, index) =>
        sentry.add({ type: `Error${String(index)}`, count: index + 1 }),
      );
      await floor.reads();
      const types = async () =>
        (await floor.filed()).map(({ title }) => /Error\d+/.exec(title)?.[0]);
      expect(await types()).toEqual([
        "Error39",
        "Error38",
        "Error37",
        "Error36",
        "Error35",
      ]);
      await floor.reads();
      expect(await floor.filed()).toHaveLength(5);
      const [notice, ...others] = await floor.board();
      expect(others).toEqual([]);
      expect(notice?.title).toBe(
        "web-shop: 35 more production errors wait for another day",
      );
      expect(await floor.events("production_watch.limit_reached")).toEqual([
        expect.objectContaining({ limit: 5, waiting: 35 }),
      ]);
      expect((await floor.production.overview("web-shop")).waiting).toBe(35);

      // The next day: those still unresolved.
      sentry.get(errors[34]?.id ?? "").status = "resolved";
      floor.pass(24 * hour);
      await floor.watches({ dailyLimit: 2 });
      await floor.reads();
      expect((await types()).slice(5)).toEqual(["Error33", "Error32"]);
      // The Owner raises the limit.
      await floor.watches({ dailyLimit: 3 });
      await floor.reads();
      expect((await types()).slice(7)).toEqual(["Error31"]);
    });

    it("leaves an error of no known file without one", async () => {
      floor = await watchingFloor({ settings: null });
      floor.sentry.add({ frames: [{ filename: "https://cdn.example/x.js" }] });
      await floor.reads();
      const [issue] = await floor.filed();
      expect(issue?.title).toBe("Fix a production error: TypeError");
      expect(issue?.body).toContain(
        "Its stack names no file of this repository.",
      );
    });
  });

  describe("following", () => {
    it("only comments when the Owner has handed it over", async () => {
      floor = await watchingFloor({ settings: null });
      const { sentry } = floor;
      const error = sentry.add();
      await floor.reads();
      const [{ number } = { number: 0 }] = await floor.filed();
      await floor.fake.repository(shop).addLabels(number, ["ai-office"]);
      sentry.get(error.id).status = "resolved";
      await floor.reads();
      await floor.reads();
      expect((await floor.filed())[0]?.state).toBe("open");
      expect(await floor.comments(number)).toEqual([
        expect.stringContaining("Work has started"),
      ]);
      expect(await floor.events("production_error.settled")).toMatchObject([
        { closed: false },
      ]);
    });

    it("closes nothing for an error that cannot be read, is gone or is archived", async () => {
      floor = await watchingFloor({ settings: null });
      const { sentry } = floor;
      const broken = sentry.add();
      const archived = sentry.add();
      await floor.reads();
      floor.pass(hour);
      sentry.unreadable.add(broken.id);
      sentry.get(archived.id).status = "ignored";
      await floor.reads();
      await floor.reads();
      expect((await floor.filed()).map(({ state }) => state)).toEqual([
        "open",
        "open",
      ]);
      expect(floor.errors.length).toBeGreaterThan(0);
      // The project says that it has no error at all.
      sentry.unreadable.clear();
      sentry.fails = 404;
      await floor.reads();
      expect((await floor.filed()).every(({ state }) => state === "open")).toBe(
        true,
      );
    });

    /** Its issue is worked, and its fix merges. */
    const fix = async (issue: number) => {
      const landed = await floor.land("Fix", {
        files: { [`src/fix-${String(issue)}.ts`]: "1" },
        issue,
      });
      await floor.fake.repository(shop).closeIssue(issue);
      return landed;
    };

    it("files one that came back only when it was seen where the fix is live", async () => {
      floor = await watchingFloor({ staging: null });
      const { sentry } = floor;
      await goLive("First", { "src/a.ts": "1" });
      floor.pass(minute);
      const error = sentry.add();
      await floor.reads();
      const [{ number } = { number: 0 }] = await floor.filed();
      const { sha } = await fix(number);
      await floor.reads();

      // Merged, and not live yet: it still happens, as it would.
      sentry.happens(error.id, floor.now());
      await floor.reads();
      expect(await floor.filed()).toHaveLength(1);

      await floor.deployments.deploy("web-shop", sha);
      await floor.finish();
      // Last seen before that Deployment ended.
      await floor.reads();
      expect(await floor.filed()).toHaveLength(1);

      floor.pass(minute);
      sentry.happens(error.id, floor.now());
      await floor.reads();
      const [, again, ...others] = await floor.filed();
      expect(others).toEqual([]);
      expect(again?.body).toContain(
        `It came back after #${String(number)} was closed.`,
      );
      expect(
        (await floor.events("production_error.filed")).map(
          ({ returned }) => returned,
        ),
      ).toEqual([false, true]);
    });

    it("goes by when the fix merged without Deployments", async () => {
      floor = await watchingFloor({ settings: null });
      const { sentry } = floor;
      const error = sentry.add();
      await floor.reads();
      const [{ number } = { number: 0 }] = await floor.filed();
      await fix(number);
      await floor.reads();
      await floor.reads();
      expect(await floor.filed()).toHaveLength(1);
      floor.pass(hour);
      sentry.happens(error.id, floor.now());
      await floor.reads();
      expect(await floor.filed()).toHaveLength(2);
    });
  });

  describe("the likely cause", () => {
    it("without Deployments, is what merged in the 24 hours before, and says that is less certain", async () => {
      floor = await watchingFloor({ settings: null });
      const { number } = await floor.land("Totals", {
        files: { "src/checkout.ts": "1" },
      });
      floor.pass(10 * minute);
      floor.sentry.add(checkout);
      await floor.reads();
      const [issue] = await floor.filed();
      expect(issue?.body).toContain("merged in the 24 hours before");
      expect(issue?.body).toContain("less certain than a Deployment");
      expect(issue?.body).toContain("suspicions, not proof");
      expect(issue?.body).toContain(
        `- #${String(number)} \`Totals\`, which changed \`src/checkout.ts\``,
      );
      // Two days on, nothing merged lately.
      floor.pass(48 * hour);
      floor.sentry.add({ type: "Later" });
      await floor.reads();
      expect((await floor.filed())[1]?.body).toContain(
        "Nothing merged in the 24 hours before",
      );
    });

    it("counts in the Scorecard only once the Owner confirms it, and once", async () => {
      floor = await watchingFloor({ settings: null });
      const { number } = await floor.land("Totals", {
        files: { "src/checkout.ts": "1" },
        issue: 7,
      });
      const other = await floor.land("Other", { issue: 8 });
      floor.pass(minute);
      floor.sentry.add(checkout);
      await floor.reads();
      const [issue] = await floor.filed();
      const { production } = floor;
      const caused = async () => [
        await production.causedBy("web-shop", 7),
        await production.causedBy("web-shop", 8),
      ];
      // Suspected, and counted nowhere.
      expect(issue?.body).toContain(`#${String(number)}`);
      expect(await caused()).toEqual([0, 0]);

      const comments = causeComments(production);
      expect(await comments.isFiled("web-shop", issue?.number ?? 0)).toBe(true);
      expect(await comments.isFiled("web-shop", 7)).toBe(false);
      const say = (pullRequest: number | null) =>
        comments.confirm("web-shop", issue?.number ?? 0, pullRequest);
      expect(await say(number)).toContain(`#${String(number)} caused this`);
      expect(await say(number)).toContain(`#${String(number)} caused this`);
      expect(await caused()).toEqual([1, 0]);
      expect(await say(9999)).toBe(
        "Not noted. #9999 is not a pull request that merged.",
      );
      // The Owner thinks again.
      await say(other.number);
      expect(await caused()).toEqual([0, 1]);
      await say(null);
      expect(await caused()).toEqual([0, 0]);
      expect(
        (await floor.events("production_error.cause_confirmed")).map(
          ({ pullRequest }) => pullRequest,
        ),
      ).toEqual([number, other.number, null]);
    });
  });
});
