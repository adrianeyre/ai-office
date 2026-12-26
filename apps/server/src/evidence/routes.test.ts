import { postgresTest } from "@ai-office/db/testing";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  databaseStores,
  memoryStores,
  type NewVisualEvidence,
  type OfficeStores,
} from "@ai-office/orchestrator";
import { pullRequestEvidenceSchema } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Visual Evidence through the API (Seeing the change PRD, FR-254, FR-255):
// only the signed-in Owner sees it, each screenshot as the image it is, with
// the pull request's head to hold it against. In memory and in Postgres 18.

const repository = "adrianeyre/web-shop";
const content = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function answers(stores: OfficeStores): Promise<void> {
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    github: fake,
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  fake.pushCommit(repository, "ai-office/4-basket", { message: "Add it" });
  const pull = await fake.repository(repository).createPullRequest({
    title: "Add a basket",
    body: "",
    head: "ai-office/4-basket",
    base: "main",
  });
  const evidence: NewVisualEvidence = {
    floorId: "web-shop",
    issue: 4,
    pullRequest: pull.number,
    outcome: "captured",
    reason: "",
    headSha: pull.head.sha,
    problems: [{ screen: "Checkout", reason: "It needs a payment account." }],
    images: (["before", "after"] as const).map((side) => ({
      screen: "Basket",
      side,
      width: 1280 as const,
      sha: side === "before" ? "0ld" : pull.head.sha,
      headSha: pull.head.sha,
      takenBy: "qa" as const,
      mediaType: "image/png" as const,
      content,
    })),
    createdAt: new Date("2026-12-20T10:00:00.000Z"),
  };
  await stores.visualEvidence.replace(evidence);
  // The next round replaces it, and a designer's shot joins it.
  await stores.visualEvidence.replace(evidence);
  await stores.visualEvidence.add({
    ...evidence,
    problems: [],
    images: [
      {
        screen: "Checkout",
        side: "after",
        width: 390,
        sha: pull.head.sha,
        headSha: pull.head.sha,
        takenBy: "designer",
        mediaType: "image/png",
        content,
      },
    ],
  });

  const base = "/api/floors/web-shop";
  const url = `${base}/pull-requests/${String(pull.number)}/evidence`;
  const answer = await server.inject({ url, headers: owner.headers });
  expect(answer.statusCode).toBe(200);
  const body = pullRequestEvidenceSchema.parse(answer.json());
  expect(body.pullRequest).toMatchObject({
    number: pull.number,
    open: true,
    headSha: pull.head.sha,
  });
  expect(body.evidence).toHaveLength(1);
  expect(body.evidence[0]?.problems).toEqual([]);
  expect(
    body.evidence[0]?.images.map(({ screen, side, takenBy }) => [
      screen,
      side,
      takenBy,
    ]),
  ).toEqual([
    ["Basket", "before", "qa"],
    ["Basket", "after", "qa"],
    ["Checkout", "after", "designer"],
  ]);

  const id = body.evidence[0]?.images[0]?.id ?? "";
  const image = await server.inject({
    url: `${base}/evidence-images/${id}`,
    headers: owner.headers,
  });
  expect(image.statusCode).toBe(200);
  expect(image.rawPayload.equals(content)).toBe(true);
  expect(image.headers).toMatchObject({
    "content-type": "image/png",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "private, max-age=3600",
  });
  expect(image.headers["content-security-policy"]).toContain("sandbox");

  // Without a session, neither is given (#129, AC2).
  for (const path of [url, `${base}/evidence-images/${id}`]) {
    const refused = await server.inject({ url: path });
    expect(refused.statusCode).toBe(401);
    expect(refused.rawPayload.includes(content)).toBe(false);
  }
  // Another Floor's address does not reach it, nor a number that is none.
  for (const path of [
    `/api/floors/blog/evidence-images/${id}`,
    `${base}/evidence-images/nothing`,
    `/api/floors/blog/pull-requests/${String(pull.number)}/evidence`,
    `${base}/pull-requests/0/evidence`,
  ]) {
    const missing = await server.inject({ url: path, headers: owner.headers });
    expect(missing.statusCode, path).toBe(404);
  }

  // Its retention takes it, images and all.
  expect(
    await stores.visualEvidence.deleteBefore(
      new Date("2026-12-20T10:00:00.000Z"),
    ),
  ).toBe(0);
  expect(
    await stores.visualEvidence.deleteBefore(
      new Date("2026-12-21T10:00:00.000Z"),
    ),
  ).toBe(1);
  expect(await stores.visualEvidence.image("web-shop", id)).toBeUndefined();
  await server.close();
}

describe("a pull request's Visual Evidence", () => {
  it("is the signed-in Owner's alone, in memory", () =>
    answers(memoryStores()));

  postgresTest(
    "is the signed-in Owner's alone, in Postgres 18",
    async ({ database }) => {
      await answers(databaseStores(database.db));
    },
  );
});
