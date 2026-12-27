import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  type EventBus,
} from "@ai-office/events";
import { dependencyUpkeepErrorCodes, intakeLabel } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { databaseStores, type OfficeStores } from "../stores.ts";
import { upkeepMergeReason } from "./dependency-upkeep.ts";
import { shop, upkeepFloor, type UpkeepFloor } from "./upkeep-floor.ts";

// Dependency Upkeep end to end (its PRD, §5 and FR-649 to FR-660): each
// scenario, and a restart at each point of a run.

const weekly = { enabled: true, day: 1, time: "09:00" };
const eventsOf = (floor: UpkeepFloor, type: string) =>
  floor.published.filter((event) => event.type === type);
/** Turns it on, and lets Monday at nine come. */
const monday = async (floor: UpkeepFloor) => {
  await floor.upkeep.setSettings("web-shop", weekly);
  floor.pass(2 / 24);
  await floor.upkeep.look();
  expect(floor.errors).toEqual([]);
};
const report = (upgrades: readonly object[]) =>
  `Done.\n<upkeep>\n${JSON.stringify({ upgrades })}\n</upkeep>`;

async function normalWeek(stores?: OfficeStores, bus?: EventBus) {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const manifest = (version: string, left: readonly string[] = []) =>
    JSON.stringify({
      dependencies: Object.fromEntries(
        names.map((name) => [name, left.includes(name) ? "^1.0.0" : version]),
      ),
    });
  const floor = await upkeepFloor({
    ...(stores === undefined ? {} : { stores }),
    ...(bus === undefined ? {} : { bus }),
    manifests: { "package.json": manifest("^1.0.0") },
  });
  for (const name of names) {
    floor.publish(name, {
      "1.0.0": 90,
      "1.1.0": 30,
      ...(name < "c" ? { "2.0.0": 20 } : {}),
    });
  }
  await monday(floor);
  const [issue, ...others] = await floor.issues();
  expect(others).toEqual([]);
  if (issue === undefined) {
    throw new Error("Nothing was filed.");
  }
  // One issue of the App's, in the pipeline, its work queued (FR-655).
  expect(issue).toMatchObject({
    title: "Upgrade dependencies: week of 2026-12-28",
    byApp: true,
  });
  expect(issue.labels).toEqual(
    expect.arrayContaining(["dependency-upkeep", intakeLabel, "needs-work"]),
  );
  expect(floor.queue.items).toHaveLength(1);
  expect(eventsOf(floor, "dependency_upkeep.filed")).toEqual([
    expect.objectContaining({ issue: 1, upgrades: 9, leftOut: 0, majors: 2 }),
  ]);

  const number = await floor.codes(
    issue,
    { "package.json": manifest("^1.1.0", ["c"]) },
    report([
      { name: "a", made: true, changed: "Faster.", fixed: "A renamed option." },
      ...names
        .filter((name) => name > "c")
        .map((name) => ({ name, made: true, changed: "Fixes." })),
      // It says it made it, but its branch does not.
      { name: "c", made: true, reason: "The build breaks on its new types." },
    ]),
  );
  const { body } = await floor.client.getPullRequest(number);
  expect(body).toContain("Closes #1");
  expect(body).toContain(
    [
      "- **`a`** 1.0.0 → 1.1.0",
      "  - What changed: `Faster.`",
      "  - What had to be fixed: `A renamed option.`",
      "- **`b`** 1.0.0 → 1.1.0",
      "  - What changed: the coder did not say.",
      "  - What had to be fixed: nothing.",
    ].join("\n"),
  );
  expect(body).toContain(
    "## Left out\n\n- `c`: `The build breaks on its new types.`",
  );
  expect(body).toContain(
    "## Major versions, not made\n\nHave one filed as an issue from Floor Settings.\n\n- `a` 1.0.0 → 2.0.0\n- `b` 1.0.0 → 2.0.0",
  );
  const { runs } = await floor.upkeep.overview("web-shop");
  expect(runs).toEqual([
    expect.objectContaining({
      week: "2026-12-28",
      status: "working",
      issue: 1,
      pullRequest: number,
    }),
  ]);
  expect(runs[0]?.upgrades.filter(({ made }) => made === true)).toHaveLength(8);
  // Known for the Owner's by the record of it, whichever way it is asked.
  expect(await floor.upkeep.ownerOnly("web-shop", [1], 999)).toBe(
    upkeepMergeReason,
  );
  expect(await floor.upkeep.ownerOnly("web-shop", [], number)).toBe(
    upkeepMergeReason,
  );
  expect(await floor.upkeep.ownerOnly("web-shop", [77], 999)).toBeUndefined();

  // A fix round writes the section again, not a second one.
  await floor.codes(
    issue,
    { "package.json": manifest("^1.1.0") },
    "Fixed the review's comments.",
  );
  const again = (await floor.client.getPullRequest(number)).body;
  expect(again.match(/## Upgrades/g)).toHaveLength(1);
  expect(again).not.toContain("## Left out");
  expect(again).toContain("`Faster.`");

  // Merged by the Owner: next week's may be made.
  floor.github.mergePullRequest(shop, number);
  floor.pass(7);
  await floor.upkeep.look();
  expect(floor.errors).toEqual([]);
  expect(
    (await floor.upkeep.overview("web-shop")).runs.map(({ week, status }) => [
      week,
      status,
    ]),
  ).toEqual([
    // The fake's default branch has them all now.
    ["2027-01-04", "nothing"],
    ["2026-12-28", "merged"],
  ]);
  return floor;
}

describe("a normal week (scenario 1)", () => {
  it("files one issue, and its pull request says what was made, left out and major", async () => {
    await normalWeek();
  });

  postgresTest("does so in Postgres 18", async ({ database: { db } }) => {
    await normalWeek(
      databaseStores(db),
      createEventBus({ store: databaseEventStore(db) }),
    );
  });

  it("says the coder gave no reason when it gave none", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.21": 30 });
    await monday(floor);
    const [issue] = await floor.issues();
    if (issue === undefined) {
      throw new Error("Nothing was filed.");
    }
    const number = await floor.codes(issue, { "a.ts": "" }, "Done.");
    const { body } = await floor.client.getPullRequest(number);
    expect(body).toContain("None could be made to pass.");
    expect(body).toContain("- `lodash`: `The coder did not say why.`");
  });
});

describe("which versions (scenarios 2 and 3)", () => {
  it("does not use yesterday's version, but the newest 7 days old", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.20": 60, "4.17.21": 8, "4.17.22": 1 });
    await monday(floor);
    const [issue] = await floor.issues();
    expect(issue?.body).toContain("### `lodash`: 4.17.1 to 4.17.21");
    expect(issue?.body).not.toContain("4.17.22");
  });

  it("puts a Security Alert's fix first, linked, and leaves out one being worked", async () => {
    const floor = await upkeepFloor({
      manifests: {
        "package.json": {
          dependencies: {
            axios: "^1.0.0",
            chalk: "^5.0.0",
            lodash: "^4.17.1",
            zod: "^4.0.0",
          },
        },
      },
    });
    const alert = async (
      name: string,
      fixedVersion: string,
      labels: string[],
    ) => {
      const { number } = floor.github.openAlert(shop, {
        kind: "dependency",
        severity: "high",
        fixedVersion,
        package: { ecosystem: "npm", name },
      });
      const issue = await floor.client.createIssue({
        title: `Fix ${name}`,
        body: "",
        labels,
      });
      await floor.stores.securityAlerts.add(
        {
          id: name,
          floorId: "web-shop",
          key: name,
          subject: name,
          severity: "high",
          createdAt: new Date(),
        },
        [{ kind: "dependency", number }],
      );
      await floor.stores.securityAlerts.update(name, {
        issue: issue.number,
        url: issue.htmlUrl,
      });
      return issue.number;
    };
    const lodash = await alert("lodash", "4.17.21", ["security"]);
    await alert("axios", "1.1.0", [intakeLabel, "needs-work"]);
    // Fixed only in one too new: listed, and not made.
    floor.github.openAlert(shop, {
      kind: "dependency",
      severity: "high",
      fixedVersion: "4.2.0",
      package: { ecosystem: "npm", name: "zod" },
    });
    floor.publish("axios", { "1.1.0": 30 });
    floor.publish("chalk", { "5.1.0": 30 });
    floor.publish("lodash", { "4.17.21": 30 });
    floor.publish("zod", { "4.2.0": 2 });
    await monday(floor);
    const [run] = (await floor.upkeep.overview("web-shop")).runs;
    expect(
      run?.upgrades.map(({ name, alert: fixes }) => [name, fixes]),
    ).toEqual([
      ["lodash", { issue: lodash }],
      ["chalk", null],
    ]);
    expect(run?.leftOut).toEqual([
      { name: "axios", reason: "its Security Alert is being worked in #2" },
      {
        name: "zod",
        reason:
          "the version that fixes its Security Alert is less than 7 days old",
      },
    ]);
    const filed = (await floor.issues()).at(-1);
    expect(filed?.body).toContain(
      `Fixes a Security Alert, #${String(lodash)}.`,
    );
  });

  it("takes at most 40, a Security Alert's first, and says the rest wait", async () => {
    const names = Array.from(
      { length: 45 },
      (_, index) => `p${String(index + 10)}`,
    );
    const floor = await upkeepFloor({
      manifests: {
        "package.json": {
          dependencies: Object.fromEntries(
            names.map((name) => [name, "^1.0.0"]),
          ),
        },
      },
    });
    for (const name of names) {
      floor.publish(name, { "1.1.0": 30 }, "x".repeat(5000));
    }
    await monday(floor);
    const [run] = (await floor.upkeep.overview("web-shop")).runs;
    expect(run?.upgrades).toHaveLength(40);
    expect(run?.leftOut).toHaveLength(5);
    // GitHub takes no more than 65,536 characters.
    expect((await floor.issues())[0]?.body.length).toBeLessThan(65_536);
  });
});

describe("once a week (scenario 4)", () => {
  it("makes no other while the last is open, and says so", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.21": 30 });
    await monday(floor);
    floor.pass(7);
    await floor.upkeep.look();
    await floor.upkeep.look();
    expect(await floor.issues()).toHaveLength(1);
    expect(eventsOf(floor, "dependency_upkeep.skipped")).toEqual([
      expect.objectContaining({ issue: 1 }),
    ]);
    await expect(floor.upkeep.runNow("web-shop")).rejects.toMatchObject({
      code: dependencyUpkeepErrorCodes.notNow,
      message: "The last one, #1, is still open.",
    });
  });

  it("makes no second in a week, even once the first has gone, run by hand or not", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.21": 30 });
    await floor.upkeep.setSettings("web-shop", weekly);
    await floor.upkeep.runNow("web-shop");
    await floor.upkeep.look();
    expect(await floor.issues()).toHaveLength(1);
    await floor.client.closeIssue(1);
    // Its own time comes in the same week.
    floor.pass(2 / 24);
    await floor.upkeep.look();
    await expect(floor.upkeep.runNow("web-shop")).rejects.toMatchObject({
      message: "This week's pull request has been made already.",
    });
    expect(await floor.issues()).toHaveLength(1);
    floor.pass(7);
    await floor.upkeep.look();
    expect(await floor.issues()).toHaveLength(2);
    expect(floor.errors).toEqual([]);
  });

  it("does nothing while it is off, or its Floor archived", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.21": 30 });
    floor.pass(8);
    await floor.upkeep.look();
    await expect(floor.upkeep.runNow("web-shop")).rejects.toMatchObject({
      message: "Turn Dependency Upkeep on first.",
    });
    await floor.upkeep.setSettings("web-shop", weekly);
    await floor.stores.floors.archive("web-shop", new Date());
    floor.pass(8);
    await floor.upkeep.look();
    expect(await floor.issues()).toEqual([]);
  });
});

describe("a restart", () => {
  it("files nothing twice when it stopped after filing, before keeping the issue", async () => {
    let stopping = true;
    const floor = await upkeepFloor({
      client: (client) => ({
        ...client,
        async createIssue(issue) {
          const filed = await client.createIssue(issue);
          if (stopping) {
            throw new Error("AI Office stopped.");
          }
          return filed;
        },
      }),
    });
    floor.publish("lodash", { "4.17.21": 30 });
    await floor.upkeep.setSettings("web-shop", weekly);
    floor.pass(2 / 24);
    await floor.upkeep.look();
    expect(floor.errors).toHaveLength(1);
    expect(await floor.issues()).toHaveLength(1);
    stopping = false;
    // Its registry knows no package now: what was chosen is kept.
    const after = await upkeepFloor({
      before: floor,
      at: new Date("2026-12-28T10:05:00Z"),
    });
    await after.upkeep.look();
    await after.upkeep.look();
    expect(after.errors).toEqual([]);
    expect(await after.issues()).toHaveLength(1);
    expect(after.queue.items).toHaveLength(1);
    expect((await after.upkeep.overview("web-shop")).runs).toEqual([
      expect.objectContaining({ status: "working", issue: 1 }),
    ]);
  });

  it("chooses again when it stopped while choosing", async () => {
    const floor = await upkeepFloor();
    await floor.upkeep.setSettings("web-shop", weekly);
    await floor.stores.dependencyUpkeep.start({
      id: "one",
      floorId: "web-shop",
      week: "2026-12-28",
      startedAt: new Date("2026-12-28T09:00:00Z"),
    });
    floor.publish("lodash", { "4.17.21": 30 });
    await floor.upkeep.look();
    expect(await floor.issues()).toHaveLength(1);
  });
});

describe("a week with nothing to do, or that fails (FR-659, FR-660)", () => {
  it("makes no issue, and lists the majors", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "4.17.1": 90, "5.0.0": 30 });
    await monday(floor);
    expect(await floor.issues()).toEqual([]);
    expect(eventsOf(floor, "dependency_upkeep.nothing_to_do")).toEqual([
      expect.objectContaining({ leftOut: 0, majors: 1 }),
    ]);
    expect((await floor.upkeep.overview("web-shop")).runs).toEqual([
      expect.objectContaining({ status: "nothing" }),
    ]);
    // It made no pull request, so it may be run again.
    floor.publish("lodash", { "4.17.21": 30 });
    await floor.upkeep.runNow("web-shop");
    await floor.upkeep.look();
    expect(await floor.issues()).toHaveLength(1);
  });

  it("says why it failed, with nothing filed", async () => {
    const floor = await upkeepFloor({
      client: (client) => ({
        ...client,
        securityAlerts: () => Promise.reject(new Error("GitHub is down.")),
      }),
    });
    await monday(floor);
    expect(eventsOf(floor, "dependency_upkeep.failed")).toEqual([
      expect.objectContaining({ reason: "GitHub is down." }),
    ]);
    expect(await floor.issues()).toEqual([]);
  });
});

describe("a major version (FR-652)", () => {
  it("is filed once, when the Owner asks, and waits for them", async () => {
    const floor = await upkeepFloor();
    floor.publish("lodash", { "5.0.0": 30 });
    await monday(floor);
    const [run] = (await floor.upkeep.overview("web-shop")).runs;
    for (let time = 0; time < 2; time += 1) {
      await floor.upkeep.fileMajor("web-shop", run?.id ?? "", "lodash");
    }
    const issues = await floor.issues();
    expect(issues).toEqual([
      expect.objectContaining({
        title: "Upgrade lodash from 4.17.1 to 5.0.0",
        labels: ["dependency-upkeep"],
      }),
    ]);
    expect(floor.queue.items).toEqual([]);
    expect(
      (await floor.upkeep.overview("web-shop")).runs[0]?.majors,
    ).toMatchObject([{ name: "lodash", issue: 1 }]);
    await expect(
      floor.upkeep.fileMajor("web-shop", run?.id ?? "", "react"),
    ).rejects.toMatchObject({ code: dependencyUpkeepErrorCodes.notFound });
  });
});

describe("its settings (FR-649)", () => {
  it("are off at first, kept, and tell the Activity Feed what changed", async () => {
    const floor = await upkeepFloor();
    expect(await floor.upkeep.overview("web-shop")).toMatchObject({
      settings: { enabled: false, day: 1, time: "09:00" },
      nextRunAt: null,
      runs: [],
    });
    await floor.upkeep.setSettings("web-shop", { ...weekly, day: 3 });
    expect(await floor.upkeep.overview("web-shop")).toMatchObject({
      settings: { ...weekly, day: 3 },
      nextRunAt: "2026-12-30T09:00:00.000Z",
    });
    expect(eventsOf(floor, "config.changed")).toEqual([
      expect.objectContaining({
        scope: "floor",
        changes: [
          { key: "dependencyUpkeep.enabled", before: false, after: true },
          { key: "dependencyUpkeep.day", before: 1, after: 3 },
        ],
      }),
    ]);
  });

  it("cannot be turned on without a package.json", async () => {
    const floor = await upkeepFloor({ manifests: { "Cargo.toml": "" } });
    await expect(
      floor.upkeep.setSettings("web-shop", weekly),
    ).rejects.toMatchObject({ code: dependencyUpkeepErrorCodes.noManifest });
  });
});
