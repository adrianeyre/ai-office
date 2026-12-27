import { postgresTest } from "@ai-office/db/testing";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  databaseStores,
  memoryStores,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  budgetOverviewSchema,
  pastRisksSchema,
  pullRequestQualitySchema,
  type PastRisks,
  type RiskAssessment,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// What was measured of a pull request, through the API (Risk Score PRD,
// FR-434; Test Strength PRD, FR-424; Regression Budgets PRD, FR-509): only
// the signed-in Owner sees it. In memory and in Postgres 18.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop";

const assessment: RiskAssessment = {
  score: "high",
  reasons: [{ score: "high", text: "It took 5 rounds of review: 5 or more." }],
  headSha: "c0ffee1",
  rulesVersion: 1,
};

async function start(
  stores: OfficeStores,
  options: {
    readonly pastRisks?: () => Promise<PastRisks>;
    readonly rescore?: (floorId: string) => Promise<void>;
  } = {},
) {
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const { pastRisks, rescore } = options;
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    github: fake,
    ...(pastRisks !== undefined && { lookBack: { pastRisks } }),
    ...(rescore !== undefined && { rescore }),
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  const get = (url: string) => server.inject({ url, headers: owner.headers });
  return { server, get };
}

async function answers(stores: OfficeStores): Promise<void> {
  const rescored: string[] = [];
  const { server, get } = await start(stores, {
    // One that fails is no reason to show nothing.
    rescore: (floorId) => {
      rescored.push(floorId);
      return Promise.reject(new Error("GitHub is down"));
    },
  });
  const url = `${base}/pull-requests/14/quality`;
  const nothing = await get(url);
  expect(nothing.statusCode).toBe(200);
  expect(pullRequestQualitySchema.parse(nothing.json())).toEqual({
    risk: null,
    testStrength: [],
    budgets: [],
    exploration: null,
  });

  await stores.quality.recordRisk({
    floorId: "web-shop",
    pullRequest: 14,
    assessment,
    inputs: {},
    createdAt: new Date("2026-12-20T10:00:00.000Z"),
  });
  const body = pullRequestQualitySchema.parse((await get(url)).json());
  expect(body.risk).toEqual(assessment);
  // Looking asks for one that is out of date again (FR-425).
  expect(rescored).toEqual(["web-shop", "web-shop"]);

  const overview = await get(`${base}/regression-budgets`);
  expect(budgetOverviewSchema.parse(overview.json())).toEqual({
    speedMeasured: 0,
  });

  // Without a session nothing is given.
  for (const path of [
    url,
    `${base}/past-risk-scores`,
    `${base}/regression-budgets`,
  ]) {
    expect((await server.inject({ url: path })).statusCode, path).toBe(401);
  }
  // Another Floor's address does not reach it, nor a number that is none.
  for (const path of [
    "/api/floors/blog/pull-requests/14/quality",
    `${base}/pull-requests/0/quality`,
    "/api/floors/blog/past-risk-scores",
    "/api/floors/blog/regression-budgets",
  ]) {
    expect((await get(path)).statusCode, path).toBe(404);
  }
  await server.close();
}

describe("what was measured of a pull request", () => {
  it("is the signed-in Owner's alone, in memory", () =>
    answers(memoryStores()));

  postgresTest(
    "is the signed-in Owner's alone, in Postgres 18",
    async ({ database }) => {
      await answers(databaseStores(database.db));
    },
  );
});

describe("the look back over merged pull requests (FR-434)", () => {
  const past: PastRisks = {
    pullRequests: [
      {
        pullRequest: 14,
        title: "Add a basket",
        url: "https://github.com/adrianeyre/web-shop/pull/14",
        mergedAt: "2026-12-20T10:00:00.000Z",
        assessment,
        holds: [],
        waived: false,
        brokeDefaultBranch: false,
      },
    ],
    counts: { low: 0, medium: 0, high: 1 },
    merged: { low: 0, medium: 0 },
  };

  it("is given to the Owner", async () => {
    const { server, get } = await start(memoryStores(), {
      pastRisks: () => Promise.resolve(past),
    });
    const answer = await get(`${base}/past-risk-scores`);
    expect(answer.statusCode).toBe(200);
    expect(pastRisksSchema.parse(answer.json())).toEqual(past);
    await server.close();
  });

  it("says when GitHub is not set up, or cannot be read", async () => {
    const without = await start(memoryStores());
    expect((await without.get(`${base}/past-risk-scores`)).statusCode).toBe(
      503,
    );
    await without.server.close();
    const down = await start(memoryStores(), {
      pastRisks: () => Promise.reject(new Error("token ghs_secret refused")),
    });
    const answer = await down.get(`${base}/past-risk-scores`);
    expect(answer.statusCode).toBe(502);
    expect(answer.body).not.toContain("ghs_secret");
    await down.server.close();
  });
});
