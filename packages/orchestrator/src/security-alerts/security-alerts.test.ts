import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import type { RepositoryClient } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  defaultIntakeSettings,
  intakeLabel,
  type AlertSeverity,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { createIntake, memoryIntakeQueue } from "../intake/intake.ts";
import { createNotices } from "../notices/notices.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  createSecurityAlerts,
  maxFiledPerReading,
  type SecurityAlerts,
} from "./security-alerts.ts";

// Security Alerts end to end (Security alerts PRD, §5 and FR-342 to
// FR-351), against the fake GitHub: scenarios 1 to 4 in memory and in
// Postgres 18, then a restart, reopening and the order issues are filed in.

const repository = "adrianeyre/web-shop";
const owner = defaultIntakeSettings.ownerLogin;

interface Setup {
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly alerts: SecurityAlerts;
  readonly published: OfficeEvent[];
  /** Reads the Floor's alerts, as each hour does. */
  read(): Promise<void>;
  severities(chosen: AlertSeverity[]): Promise<void>;
  /** Intake's round: the issues it takes into the pipeline. */
  intake(): Promise<number[]>;
}

async function setUp(
  options: {
    stores?: OfficeStores;
    bus?: EventBus;
    permitted?: boolean;
    /** Changes a repository's client, as when GitHub fails. */
    client?: (client: RepositoryClient) => RepositoryClient;
  } = {},
): Promise<Setup> {
  const stores = options.stores ?? memoryStores();
  const bus = options.bus ?? createEventBus({ store: memoryEventStore() });
  const github = createFakeGitHub();
  github.installRepository(repository);
  if (options.permitted !== false) {
    github.grantPermissions(repository, {
      vulnerability_alerts: "read",
      security_events: "read",
    });
  }
  const floors = createFloors({ store: stores.floors, github, events: bus });
  const floor = await floors.add(repository);
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const { client = (each: RepositoryClient) => each } = options;
  const alerts = createSecurityAlerts({
    store: stores.securityAlerts,
    floors: stores.floors,
    github: {
      ...github,
      repository: (name) => client(github.repository(name)),
    },
    events: bus,
    notices: createNotices({ store: stores.notices, events: bus }),
  });
  const queue = memoryIntakeQueue();
  const intake = createIntake({
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events: bus }),
    queue,
    events: bus,
    settings: () => Promise.resolve(defaultIntakeSettings),
  });
  return {
    github,
    stores,
    alerts,
    published,
    async read() {
      const now = await stores.floors.get(floor.id);
      await alerts.read(now ?? floor);
    },
    async severities(chosen) {
      await floors.updateSettings(floor.id, { alertSeverities: chosen });
    },
    intake: async () =>
      (await intake.poll()).pickedUp.map(({ issue }) => issue),
  };
}

const issuesOf = async ({ github }: Setup) =>
  (await github.repository(repository).listIssues({ state: "all" })).sort(
    (a, b) => a.number - b.number,
  );
const commentsOn = async ({ github }: Setup, issue: number) =>
  (await github.repository(repository).listComments(issue)).map(
    ({ body }) => body,
  );
const eventsOf = (setup: Setup, type: string) =>
  setup.published.filter((event) => event.type === type);

async function scenarios(stores: OfficeStores, bus: EventBus): Promise<void> {
  const setup = await setUp({ stores, bus });
  const { github } = setup;

  // 2: three alerts for one package are one issue, with the worst severity,
  // the package, the file and what fixes each.
  const first = github.openAlert(repository, {
    kind: "dependency",
    severity: "high",
    fixedVersion: "4.17.20",
  });
  github.openAlert(repository, {
    kind: "dependency",
    severity: "critical",
    fixedVersion: "4.17.21",
    summary: "Command injection in lodash",
  });
  github.openAlert(repository, { kind: "dependency", severity: "high" });
  // Below what the Floor files.
  github.openAlert(repository, {
    kind: "dependency",
    severity: "medium",
    package: { ecosystem: "npm", name: "minimist" },
  });
  await setup.read();
  const [issue, ...others] = await issuesOf(setup);
  expect(others).toEqual([]);
  expect(issue?.labels.toSorted()).toEqual([
    "security-alert",
    "severity:critical",
  ]);
  expect(issue?.title).toBe("Update a vulnerable package: lodash (npm)");
  for (const part of [
    "- **Severity:** critical",
    "- **Package:** `lodash (npm)`",
    "`package.json`",
    "Fixed in `4.17.21`",
    "GitHub knows of no version that fixes it",
    first.htmlUrl,
  ]) {
    expect(issue?.body).toContain(part);
  }

  // Read again, nothing is filed again (FR-345).
  await setup.read();
  expect(await issuesOf(setup)).toHaveLength(1);
  expect(await commentsOn(setup, 1)).toEqual([]);

  // No Agent works it until the Owner hands it over (FR-348).
  expect(await setup.intake()).toEqual([]);

  // A fourth joins it as a comment.
  const fourth = github.openAlert(repository, {
    kind: "dependency",
    summary: "Another flaw",
  });
  await setup.read();
  expect(await issuesOf(setup)).toHaveLength(1);
  expect((await commentsOn(setup, 1)).join()).toContain(fourth.htmlUrl);

  // Code scanning: one issue for a rule in a file.
  const injection = github.openAlert(repository, {
    kind: "code_scanning",
    line: 7,
  });
  github.openAlert(repository, { kind: "code_scanning", line: 90 });
  await setup.read();
  const code = (await issuesOf(setup))[1];
  expect(code?.title).toBe(
    "Fix a security alert: js/sql-injection in src/basket.ts",
  );
  expect(code?.body).toContain("line 90");
  expect(await setup.alerts.overview("web-shop")).toMatchObject({
    reads: [
      { kind: "dependency", status: "working" },
      { kind: "code_scanning", status: "working" },
    ],
    issues: [
      { issue: 1, severity: "critical", alerts: 4 },
      { issue: 2, severity: "high", alerts: 2 },
    ],
  });

  // 1: the Owner labels the first, and it is worked like any other.
  github.setLabel(repository, 1, intakeLabel, { actor: owner });
  expect(await setup.intake()).toEqual([1]);

  // 3: all closed on GitHub. The one in progress stays open with a comment;
  // the other is closed with one. Neither is said twice.
  for (const number of [1, 2, 3, 5]) {
    github.closeAlert(repository, "dependency", number);
  }
  github.closeAlert(repository, "code_scanning", injection.number);
  await setup.read();
  expect((await issuesOf(setup)).map(({ state }) => state)).toEqual([
    "open",
    "open",
  ]);
  github.closeAlert(repository, "code_scanning", 2);
  await setup.read();
  await setup.read();
  expect((await issuesOf(setup)).map(({ state }) => state)).toEqual([
    "open",
    "closed",
  ]);
  expect((await commentsOn(setup, 1)).at(-1)).toContain("Work has started");
  expect(await commentsOn(setup, 1)).toHaveLength(2);
  expect(await commentsOn(setup, 2)).toHaveLength(1);
  expect(eventsOf(setup, "security_alert.settled")).toMatchObject([
    { issue: 1, closed: false },
    { issue: 2, closed: true },
  ]);

  // One that opens again is said on its own issue, with a Notice (FR-346).
  github.reopenAlert(repository, "code_scanning", 2);
  await setup.read();
  await setup.read();
  expect(await issuesOf(setup)).toHaveLength(2);
  expect((await commentsOn(setup, 2)).at(-1)).toContain("opened again");
  expect(await stores.notices.open()).toMatchObject([
    { kind: "info", issue: { number: 2 } },
  ]);
}

describe("Security Alerts", () => {
  it("files, adds to, waits, and closes (scenarios 1 to 3), in memory", () =>
    scenarios(memoryStores(), createEventBus({ store: memoryEventStore() })));

  postgresTest(
    "files, adds to, waits, and closes (scenarios 1 to 3), in Postgres 18",
    ({ database: { db } }) =>
      scenarios(
        databaseStores(db),
        createEventBus({ store: databaseEventStore(db) }),
      ),
  );

  it("says what is missing without the permissions, and files nothing (scenario 4)", async () => {
    const setup = await setUp({ permitted: false });
    setup.github.openAlert(repository, { kind: "dependency" });
    await setup.read();
    expect(await issuesOf(setup)).toEqual([]);
    expect(setup.published).toEqual([]);
    expect(await setup.alerts.overview("web-shop")).toMatchObject({
      reads: [
        { kind: "dependency", status: "not_permitted" },
        { kind: "code_scanning", status: "not_permitted" },
      ],
      issues: [],
    });
    // Granted one of them, that one is read.
    setup.github.grantPermissions(repository, {
      vulnerability_alerts: "read",
    });
    setup.github.setAlertsEnabled(repository, "code_scanning", false);
    await setup.read();
    expect(await issuesOf(setup)).toHaveLength(1);
  });

  it("closes nothing when the alerts cannot be read", async () => {
    let failing = false;
    const setup = await setUp({
      client: (client) => ({
        ...client,
        securityAlerts: (kind) =>
          failing
            ? Promise.reject(new Error("GitHub answered 502"))
            : client.securityAlerts(kind),
      }),
    });
    setup.github.openAlert(repository, { kind: "dependency" });
    await setup.read();
    failing = true;
    await setup.read();
    await setup.read();
    setup.github.setAlertsEnabled(repository, "dependency", false);
    failing = false;
    await setup.read();
    expect((await issuesOf(setup))[0]?.state).toBe("open");
    // Said once for each kind, however long it lasts.
    expect(eventsOf(setup, "security_alert.read_failed")).toHaveLength(2);
  });

  it("files an alert once, though AI Office stopped as it was being filed", async () => {
    let cut: "before" | "after" | undefined = "after";
    const setup = await setUp({
      client: (client) => ({
        ...client,
        createIssue: async (input) => {
          if (cut === "before") {
            throw new Error("The connection was lost");
          }
          const issue = await client.createIssue(input);
          if (cut === "after") {
            throw new Error("The connection was lost");
          }
          return issue;
        },
      }),
    });
    setup.github.openAlert(repository, { kind: "dependency" });
    // GitHub made it, but AI Office never heard.
    await expect(setup.read()).rejects.toThrow("lost");
    cut = undefined;
    await setup.read();
    await setup.read();
    expect(await issuesOf(setup)).toHaveLength(1);
    expect((await setup.alerts.overview("web-shop")).issues).toMatchObject([
      { issue: 1, alerts: 1 },
    ]);

    // GitHub never got it: it is filed the next time.
    cut = "before";
    setup.github.openAlert(repository, { kind: "code_scanning" });
    await expect(setup.read()).rejects.toThrow("lost");
    cut = undefined;
    await setup.read();
    expect(await issuesOf(setup)).toHaveLength(2);
  });

  it("files the most severe first, at most so many at a time, and only those the Floor chose", async () => {
    const setup = await setUp();
    const severities = ["low", "high", "medium", "critical"] as const;
    for (let index = 0; index < maxFiledPerReading + 4; index += 1) {
      setup.github.openAlert(repository, {
        kind: "dependency",
        severity: severities[index % 4] ?? "low",
        package: { ecosystem: "npm", name: `package-${String(index)}` },
      });
    }
    await setup.severities([]);
    await setup.read();
    expect(await issuesOf(setup)).toEqual([]);

    await setup.severities(["low", "medium", "high", "critical"]);
    await setup.read();
    const filed = async () =>
      (await issuesOf(setup)).map(({ labels }) =>
        labels.find((label) => label.startsWith("severity:")),
      );
    const each = (severity: string, times: number) =>
      Array.from({ length: times }, () => `severity:${severity}`);
    expect(await filed()).toEqual([
      ...each("critical", 6),
      ...each("high", 6),
      ...each("medium", 6),
      ...each("low", 2),
    ]);
    await setup.read();
    expect(await filed()).toHaveLength(maxFiledPerReading + 4);
  });

  it("raises an issue's severity with a worse alert, and files anew once its issue was closed", async () => {
    const setup = await setUp();
    setup.github.openAlert(repository, { kind: "dependency" });
    await setup.read();
    setup.github.openAlert(repository, {
      kind: "dependency",
      severity: "critical",
    });
    await setup.read();
    expect((await issuesOf(setup))[0]?.labels.toSorted()).toEqual([
      "security-alert",
      "severity:critical",
    ]);
    // The Owner closed it as not worth doing: it is not filed again, but a
    // new alert is.
    await setup.github.repository(repository).closeIssue(1);
    await setup.read();
    expect(await issuesOf(setup)).toHaveLength(1);
    setup.github.openAlert(repository, { kind: "dependency" });
    await setup.read();
    expect(await issuesOf(setup)).toHaveLength(2);
  });
});
