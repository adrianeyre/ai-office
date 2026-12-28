import { postgresTest } from "@ai-office/db/testing";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  databaseStores,
  ExploratoryQaError,
  FlakyTestError,
  memoryStores,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  briefOutputTotalsSchema,
  budgetOverviewSchema,
  exploratoryErrorCodes,
  flakyTestErrorCodes,
  noBriefOutputTotals,
  pastRisksSchema,
  pullRequestQualitySchema,
  type PastRisks,
  type RiskAssessment,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";
import type { FindingChoices, QuarantineChoices } from "./routes.ts";

// What was measured of a pull request, through the API (Risk Score PRD,
// FR-434; Test Strength PRD, FR-424; Regression Budgets PRD, FR-557): only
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
    readonly quarantine?: QuarantineChoices;
    readonly exploratoryQa?: FindingChoices;
  } = {},
) {
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const { pastRisks, rescore, quarantine, exploratoryQa } = options;
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    github: fake,
    ...(pastRisks !== undefined && { lookBack: { pastRisks } }),
    ...(rescore !== undefined && { rescore }),
    ...(quarantine !== undefined && { quarantine }),
    ...(exploratoryQa !== undefined && { exploratoryQa }),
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
  const post = (url: string) =>
    server.inject({ method: "POST", url, headers: owner.headers });
  return { server, get, post };
}

it("gives the Owner alone what Brief Output saved a Floor (its PRD, FR-786)", async () => {
  const stores = memoryStores();
  const { server, get } = await start(stores);
  const url = `${base}/brief-output`;
  expect((await server.inject({ url })).statusCode).toBe(401);
  expect((await get("/api/floors/none/brief-output")).statusCode).toBe(404);
  expect((await get(url)).json()).toEqual(noBriefOutputTotals);
  const uses = { shortened: 1, tokensSaved: 900, opened: 0, runAgain: 0 };
  const at = new Date("2026-12-28T10:00:00.000Z");
  await stores.briefOutput.add("web-shop", uses, at);
  expect(briefOutputTotalsSchema.parse((await get(url)).json())).toEqual({
    ...uses,
    since: at.toISOString(),
  });
});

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

describe("flaky tests (Quarantine PRD, FR-562 to FR-564)", () => {
  const flaky = `${base}/flaky-tests`;
  const id = "0b7c4a52-7c1c-4a53-9d9c-3f2a35f6a111";

  it("are shown and decided by the signed-in Owner alone", async () => {
    const asked: string[] = [];
    const choose = (choice: string) => (floorId: string, test: string) => {
      asked.push(`${choice} ${floorId} ${test}`);
      return Promise.resolve();
    };
    const { server, get, post } = await start(memoryStores(), {
      quarantine: {
        tests: () => Promise.resolve({ read: "working", tests: [] }),
        quarantine: choose("quarantine"),
        keepBlocking: choose("keep"),
        end: choose("end"),
      },
    });
    expect((await get(flaky)).json()).toEqual({ read: "working", tests: [] });
    for (const choice of ["quarantine", "keep-blocking", "end"]) {
      const url = `${flaky}/${id}/${choice}`;
      expect((await server.inject({ method: "POST", url })).statusCode).toBe(
        401,
      );
      expect((await post(url)).statusCode).toBe(200);
      const elsewhere = url.replace("web-shop", "blog");
      expect((await post(elsewhere)).statusCode).toBe(404);
    }
    expect((await server.inject({ url: flaky })).statusCode).toBe(401);
    expect(asked).toEqual([
      `quarantine web-shop ${id}`,
      `keep web-shop ${id}`,
      `end web-shop ${id}`,
    ]);
    await server.close();
  });

  it("say when there is none, and when it is not waiting", async () => {
    const refuse = (code: "notFound" | "wrongState") => () =>
      Promise.reject(new FlakyTestError(flakyTestErrorCodes[code], "No."));
    const { server, post } = await start(memoryStores(), {
      quarantine: {
        tests: () => Promise.resolve({ read: "working", tests: [] }),
        quarantine: refuse("notFound"),
        keepBlocking: refuse("wrongState"),
        end: refuse("wrongState"),
      },
    });
    expect((await post(`${flaky}/${id}/quarantine`)).statusCode).toBe(404);
    expect((await post(`${flaky}/${id}/end`)).statusCode).toBe(409);
    await server.close();
  });

  it("are listed, and cannot be decided, before GitHub is set up", async () => {
    const { server, get, post } = await start(memoryStores());
    expect((await get(flaky)).json()).toEqual({ read: "not_read", tests: [] });
    expect((await post(`${flaky}/${id}/quarantine`)).statusCode).toBe(503);
    await server.close();
  });
});

describe("what Exploratory QA found (its PRD, FR-577, FR-578)", () => {
  const findings = `${base}/exploratory-findings`;

  it("is decided by the signed-in Owner alone, whatever GitHub answers", async () => {
    const asked: string[] = [];
    let fails: Error | undefined;
    const choose = (choice: string) => (floorId: string, id: string) => {
      asked.push(`${choice} ${floorId} ${id}`);
      return fails === undefined ? Promise.resolve() : Promise.reject(fails);
    };
    const { server, post } = await start(memoryStores(), {
      exploratoryQa: { accept: choose("accept"), dismiss: choose("dismiss") },
    });
    for (const choice of ["accept", "dismiss"]) {
      const url = `${findings}/one/${choice}`;
      expect((await server.inject({ method: "POST", url })).statusCode).toBe(
        401,
      );
      expect((await post(url)).statusCode).toBe(204);
    }
    expect(asked).toEqual(["accept web-shop one", "dismiss web-shop one"]);
    for (const [error, status] of [
      [new ExploratoryQaError(exploratoryErrorCodes.notFound, "None."), 404],
      [new ExploratoryQaError(exploratoryErrorCodes.decided, "Done."), 409],
      [new Error("GitHub is down"), 502],
    ] as const) {
      fails = error;
      expect((await post(`${findings}/one/accept`)).statusCode).toBe(status);
    }
    await server.close();
  });

  it("has screenshots served as images, on their own Floor and behind the sign-in", async () => {
    const stores = memoryStores();
    const { server, get, post } = await start(stores);
    const content = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const id = await stores.explorations.begin({
      floorId: "web-shop",
      issue: 1,
      pullRequest: 14,
      headSha: "c0ffee1",
      startedAt: new Date(),
    });
    await stores.explorations.addFinding(id ?? "", {
      title: "Blank",
      observed: "Blank",
      steps: ["Open /"],
      recording: [{ mediaType: "image/jpeg", content }],
    });
    const { exploration } = pullRequestQualitySchema.parse(
      (await get(`${base}/pull-requests/14/quality`)).json(),
    );
    const [shot = ""] = exploration?.findings[0]?.recording ?? [];
    const url = `${base}/exploratory-recordings/${shot}`;
    const image = await get(url);
    expect(image.statusCode).toBe(200);
    expect(image.headers).toMatchObject({
      "content-type": "image/jpeg",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self'; sandbox",
      "cache-control": "private, max-age=3600",
    });
    expect(image.rawPayload).toEqual(content);
    expect((await server.inject({ url })).statusCode).toBe(401);
    for (const other of [url.replace("web-shop", "blog"), `${url}x`]) {
      expect((await get(other)).statusCode).toBe(404);
    }
    // Before GitHub is set up, there is nothing to decide with.
    expect((await post(`${findings}/one/accept`)).statusCode).toBe(503);
    await server.close();
  });
});
