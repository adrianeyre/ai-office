import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  reviewerTrialErrorCodes,
  reviewerTrialsSchema,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Known Bugs and Reviewer Trials through the API (Reviewer trials PRD): for a
// signed-in Owner with their CSRF token, and nobody else. What a trial does
// is the orchestrator's tests'.

const repository = "adrianeyre/web-shop";

it("adds and deletes Known Bugs and refuses a trial of too few, for the signed-in Owner only", async () => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  github.pushCommit(repository, "main", { files: { "README.md": "Shop\n" } });
  github.pushCommit(repository, "basket", {
    files: { "src/basket.ts": "one\ntwo\n" },
  });
  const pull = await github.repository(repository).createPullRequest({
    title: "Basket",
    body: "",
    head: "basket",
    base: "main",
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: createEventBus({ store: memoryEventStore() }),
    stores: memoryStores(),
    github,
  });
  const owner = await signIn(server);
  const send = (
    method: "POST" | "DELETE" | "GET",
    path: string,
    payload?: object,
    headers: Record<string, string> = owner.headers,
  ) =>
    server.inject({
      method,
      url: `/api/floors${path}`,
      headers,
      ...(payload === undefined ? {} : { payload }),
    });
  await send("POST", "", { repository });

  const bugs = "/web-shop/known-bugs";
  const trials = "/web-shop/reviewer-trials";
  const bug = {
    pullRequest: pull.number,
    path: "src/basket.ts",
    line: 2,
    description: "Rounds down.",
  };
  const trial = { models: ["one", "two"], tokenLimit: 500_000 };
  for (const [method, path, payload] of [
    ["GET", trials, undefined],
    ["POST", bugs, bug],
    ["POST", trials, trial],
    ["POST", `${trials}/1/stop`, {}],
    ["DELETE", `${trials}/1`, undefined],
    ["DELETE", `${bugs}/1`, undefined],
  ] as const) {
    expect((await send(method, path, payload, {})).statusCode).toBe(401);
    if (method !== "GET") {
      expect(
        (await send(method, path, payload, { cookie: owner.cookie }))
          .statusCode,
      ).toBe(403);
    }
  }

  expect((await send("POST", bugs, { ...bug, line: 0 })).statusCode).toBe(400);
  const beyond = await send("POST", bugs, { ...bug, line: 3 });
  expect(beyond.statusCode).toBe(400);
  expect(beyond.json()).toMatchObject({
    error: reviewerTrialErrorCodes.unusableBug,
  });
  expect((await send("POST", bugs, bug)).statusCode).toBe(201);
  const list = async () =>
    reviewerTrialsSchema.parse((await send("GET", trials)).json());
  const [added] = (await list()).knownBugs;
  expect(added).toMatchObject({ ...bug, title: "Basket", reviewed: false });

  for (const wrong of [
    { ...trial, models: ["one"] },
    { ...trial, models: ["one", "one"] },
    { ...trial, tokenLimit: 49_999 },
    { ...trial, tokenLimit: 5_000_001 },
  ]) {
    expect((await send("POST", trials, wrong)).statusCode).toBe(400);
  }
  const few = await send("POST", trials, trial);
  expect(few.statusCode).toBe(400);
  expect(few.json()).toMatchObject({
    error: reviewerTrialErrorCodes.cannotStart,
  });
  for (const [method, path] of [
    ["POST", `${trials}/9/stop`],
    ["DELETE", `${trials}/9`],
    ["DELETE", `${trials}/nine`],
    ["DELETE", `${bugs}/99`],
  ] as const) {
    expect((await send(method, path)).statusCode).toBe(404);
  }
  expect(
    (await send("DELETE", `${bugs}/${String(added?.id)}`)).statusCode,
  ).toBe(204);
  expect((await list()).knownBugs).toEqual([]);
  await server.close();
});
