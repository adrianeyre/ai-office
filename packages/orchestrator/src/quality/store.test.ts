import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  defaultQualitySettings,
  defaultSensitivePaths,
  type TestStrengthResult,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";

// Where what AI Office measured is kept: Test Strength, Regression Budgets,
// Risk Scores, flaky tests and what Exploratory QA found.

type Case = [name: string, run: (stores: OfficeStores) => Promise<void>];

const withFloor = async (stores: OfficeStores): Promise<string> => {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const events = createEventBus({ store: memoryEventStore() });
  const floors = createFloors({ store: stores.floors, github, events });
  return (await floors.add("adrianeyre/web-shop")).id;
};

const at = new Date("2026-12-27T09:00:00.000Z");
const later = new Date("2026-12-28T09:00:00.000Z");

const strength = (noticed: number): TestStrengthResult => ({
  outcome: "measured",
  reason: "",
  noticed,
  tried: 20,
  notCompiled: 0,
  notTried: 0,
  gaps: [],
  languages: [],
  rulesVersion: 1,
});

const cases: Case[] = [
  [
    "keeps one Test Strength for each round, and gives each issue's latest",
    async ({ quality, ...stores }) => {
      const floorId = await withFloor({ quality, ...stores });
      const record = {
        floorId,
        issue: 7,
        pullRequest: 9,
        round: 1,
        headSha: "a1",
        checkedSha: "a1",
        result: strength(10),
        createdAt: at,
      };
      await quality.recordTestStrength(record);
      await quality.recordTestStrength({ ...record, result: strength(12) });
      await quality.recordTestStrength({
        ...record,
        round: 2,
        headSha: "b2",
        result: strength(18),
      });
      await quality.recordTestStrength({ ...record, issue: 6 });
      expect(
        (await quality.testStrengths(floorId, 7)).map(({ round, result }) => [
          round,
          result.noticed,
        ]),
      ).toEqual([
        [1, 12],
        [2, 18],
      ]);
      expect(
        (await quality.testStrengthOf(floorId, 9)).map(({ issue, headSha }) => [
          issue,
          headSha,
        ]),
      ).toEqual([
        [6, "a1"],
        [7, "b2"],
      ]);
      expect(await quality.testStrengthOf(floorId, 10)).toEqual([]);
    },
  ],
  [
    "never replaces a Regression Budget's result for the same commits and settings",
    async ({ quality, ...stores }) => {
      const floorId = await withFloor({ quality, ...stores });
      const key = {
        floorId,
        issue: 7,
        headSha: "a1",
        baseSha: "m1",
        settings: "s1",
      };
      const result = {
        ...key,
        pullRequest: 9,
        findings: [
          {
            kind: "bundle" as const,
            verdict: "blocked" as const,
            text: "It grew.",
            causes: ["index.js"],
          },
        ],
        speedMeasured: true,
        createdAt: at,
      };
      expect(await quality.budgets(key)).toBeUndefined();
      await quality.recordBudgets(result);
      await quality.recordBudgets({ ...result, findings: [] });
      expect((await quality.budgets(key))?.findings).toEqual(result.findings);
      expect(await quality.budgets({ ...key, settings: "s2" })).toBeUndefined();
      await quality.recordBudgets({
        ...result,
        headSha: "b2",
        findings: [],
        createdAt: later,
      });
      expect(
        (await quality.budgetsOf(floorId, 9)).map(({ headSha }) => headSha),
      ).toEqual(["b2"]);
      // Pull requests, not measurements.
      expect(await quality.speedMeasured(floorId)).toBe(1);
    },
  ],
  [
    "keeps a Risk Score for each head",
    async ({ quality, ...stores }) => {
      const floorId = await withFloor({ quality, ...stores });
      const risk = (headSha: string, score: "low" | "high", createdAt: Date) =>
        quality.recordRisk({
          floorId,
          pullRequest: 9,
          assessment: {
            score,
            reasons: [{ score, text: "12 lines changed." }],
            headSha,
            rulesVersion: 1,
          },
          inputs: { lines: 12 },
          createdAt,
        });
      await risk("a1", "low", at);
      await risk("b2", "high", later);
      expect(await quality.risk(floorId, 9)).toMatchObject({
        headSha: "b2",
        score: "high",
      });
      expect(await quality.risk(floorId, 9, "a1")).toEqual({
        score: "low",
        reasons: [{ score: "low", text: "12 lines changed." }],
        headSha: "a1",
        rulesVersion: 1,
      });
      expect(await quality.risk(floorId, 9, "c3")).toBeUndefined();
    },
  ],
  [
    "keeps each commit a flaky test failed and passed on once, and changes it only from the state given",
    async (stores) => {
      const floorId = await withFloor(stores);
      const { flakyTests } = stores;
      const evidence = (sha: string, seenAt: Date) => ({
        sha,
        failedUrl: "https://github.com/a/b/actions/runs/1/attempts/1",
        passedUrl: "https://github.com/a/b/actions/runs/1/attempts/2",
        seenAt: seenAt.toISOString(),
      });
      const name = "cart.test.ts > adds an item";
      expect(
        await flakyTests.addEvidence(floorId, name, evidence("a1", at)),
      ).toBe(true);
      expect(
        await flakyTests.addEvidence(floorId, name, evidence("a1", later)),
      ).toBe(false);
      expect(
        await flakyTests.addEvidence(floorId, name, evidence("b2", later)),
      ).toBe(true);
      const [test] = await flakyTests.list(floorId);
      if (test === undefined) {
        throw new Error("Expected the flaky test to be kept.");
      }
      expect(test).toMatchObject({ name, state: "suspected", issue: null });
      expect(test.evidence.map(({ sha }) => sha)).toEqual(["b2", "a1"]);
      const quarantine = {
        state: "quarantined",
        quarantinedAt: at,
        endsAt: later,
        issue: { number: 12, url: "https://github.com/a/b/issues/12" },
      } as const;
      expect(
        await flakyTests.change(test.id, ["proposed"], quarantine),
      ).toBeUndefined();
      await flakyTests.change(test.id, ["suspected"], {
        state: "proposed",
        noticeId: "n1",
      });
      expect(
        await flakyTests.change(test.id, ["proposed"], quarantine),
      ).toMatchObject({
        state: "quarantined",
        noticeId: "n1",
        endsAt: later.toISOString(),
        issue: { number: 12 },
      });
      expect(await flakyTests.get(test.id)).toMatchObject({
        state: "quarantined",
      });
      expect(await flakyTests.list("another")).toEqual([]);
    },
  ],
  [
    "explores a head once, and keeps a finding until it is decided",
    async (stores) => {
      const floorId = await withFloor(stores);
      const { explorations } = stores;
      const input = {
        floorId,
        issue: 7,
        pullRequest: 9,
        headSha: "a1",
        startedAt: at,
      };
      const id = await explorations.begin(input);
      expect(await explorations.begin(input)).toBeUndefined();
      if (id === undefined) {
        throw new Error("Expected it to begin.");
      }
      const shot = {
        mediaType: "image/png" as const,
        content: Buffer.from("shot"),
      };
      const finding = {
        title: "A server error",
        observed: "HTTP 500",
        steps: ["Open /", "Press Add"],
        recording: [shot, { ...shot, content: Buffer.from("second") }],
      };
      await explorations.addFinding(id, finding);
      await explorations.addFinding(id, { ...finding, title: "Another" });
      await explorations.end(id, {
        outcome: "time_limit",
        reason: "",
        tokens: 1200,
        endedAt: later,
      });
      const latest = await explorations.latest(floorId, 9);
      expect(latest).toMatchObject({
        outcome: "time_limit",
        tokens: 1200,
        endedAt: later.toISOString(),
      });
      const [first] = latest?.findings ?? [];
      if (first === undefined) {
        throw new Error("Expected a finding.");
      }
      expect(first).toMatchObject({
        title: "A server error",
        steps: finding.steps,
        state: "waiting",
        issue: null,
      });
      const second = first.recording[1] ?? "";
      expect(
        (await explorations.recording(floorId, second))?.content.toString(),
      ).toBe("second");
      expect(await explorations.recording("another", second)).toBeUndefined();
      expect(await explorations.ofFinding("another", first.id)).toBeUndefined();

      expect(
        await explorations.decide(first.id, { state: "accepted", at }),
      ).toBe(true);
      expect(
        await explorations.decide(first.id, { state: "dismissed", at }),
      ).toBe(false);
      await explorations.filed(first.id, {
        number: 40,
        url: "https://github.com/a/b/issues/40",
      });
      expect(
        (await explorations.ofFinding(floorId, first.id))?.findings[0],
      ).toMatchObject({ state: "accepted", issue: { number: 40 } });

      // Only what the Owner decided goes, with its recording.
      expect(await explorations.deleteDecidedBefore(at)).toBe(0);
      expect(await explorations.deleteDecidedBefore(later)).toBe(1);
      expect(
        (await explorations.latest(floorId, 9))?.findings.map(
          ({ title }) => title,
        ),
      ).toEqual(["Another"]);
      expect(await explorations.recording(floorId, second)).toBeUndefined();
    },
  ],
  [
    "ends the explorations a restart cut short",
    async (stores) => {
      const floorId = await withFloor(stores);
      await stores.explorations.begin({
        floorId,
        issue: 7,
        pullRequest: 9,
        headSha: "a1",
        startedAt: at,
      });
      expect(
        await stores.explorations.endInterrupted("It restarted.", later),
      ).toBe(1);
      expect(
        await stores.explorations.endInterrupted("It restarted.", later),
      ).toBe(0);
      expect(await stores.explorations.latest(floorId, 9)).toMatchObject({
        outcome: "failed",
        reason: "It restarted.",
      });
    },
  ],
];

describe("what AI Office measured, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, () => run(memoryStores()));
  }
});

describe("what AI Office measured, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) => run(databaseStores(database.db)));
  }

  postgresTest(
    "gives a Floor from before the sensitive paths a new Floor has",
    async ({ database }) => {
      const stores = databaseStores(database.db);
      const floorId = await withFloor(stores);
      await database.pool.query(
        "UPDATE floors SET sensitive_paths = DEFAULT, test_strength = DEFAULT",
      );
      const floor = await stores.floors.get(floorId);
      expect(floor?.sensitivePaths).toEqual([...defaultSensitivePaths]);
      expect(floor).toMatchObject(defaultQualitySettings);
    },
  );
});
