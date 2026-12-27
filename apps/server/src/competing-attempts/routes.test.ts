import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  competitionDetailSchema,
  competitionNotFound,
  competitionsSchema,
  floorSchema,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// A Floor's Competing Attempts through the API (its PRD, FR-537, FR-545):
// the setting and the results, for a signed-in Owner and nobody else.

const repository = "adrianeyre/web-shop";

it("saves the setting and shows each issue's attempts, to the signed-in Owner only", async () => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const stores = memoryStores();
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: createEventBus({ store: memoryEventStore() }),
    stores,
    github,
  });
  const owner = await signIn(server);
  const send = (
    method: "POST" | "PATCH" | "GET",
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
  const id = await stores.competitions.start({
    floorId: "web-shop",
    issue: 4,
    issueTitle: "Add a basket",
    issueUrl: `https://github.com/${repository}/issues/4`,
    size: "large",
    agentId: "agt_coder",
    startedAt: new Date("2026-12-27T09:00:00.000Z"),
  });
  await stores.competitions.saveAttempt(id, {
    letter: "A",
    aiProvider: "Claude",
    model: "claude-opus-5-6",
    status: "finished",
    tests: "passed",
    failingTests: 0,
    changedLines: 3,
    tokens: 900,
    cost: 0.5,
    chosen: false,
    problem: "",
    diff: "+basket",
    testOutput: "1 passed",
  });

  const path = "/web-shop/competing-attempts";
  for (const each of [path, `${path}/${String(id)}`]) {
    expect((await send("GET", each, undefined, {})).statusCode).toBe(401);
  }

  const list = await send("GET", path);
  expect(list.body).not.toContain("+basket");
  expect(competitionsSchema.parse(list.json()).competitions).toMatchObject([
    { id, status: "running", tokens: 900, cost: 0.5 },
  ]);
  expect(
    competitionDetailSchema.parse(
      (await send("GET", `${path}/${String(id)}`)).json(),
    ).attempts,
  ).toMatchObject([{ diff: "+basket", testOutput: "1 passed" }]);
  for (const wrong of ["99", "0", "one"]) {
    const none = await send("GET", `${path}/${wrong}`);
    expect(none.statusCode).toBe(404);
    expect(none.json()).toMatchObject({ error: competitionNotFound });
  }
  expect((await send("GET", "/elsewhere/competing-attempts")).statusCode).toBe(
    404,
  );

  const competingAttempts = {
    mode: "picked",
    attempts: 2,
    models: [
      { aiProvider: "Claude", model: "one" },
      { aiProvider: "ChatGPT", model: "two" },
    ],
  };
  expect(
    (await send("PATCH", "/web-shop", { competingAttempts }, {})).statusCode,
  ).toBe(401);
  expect(
    (
      await send("PATCH", "/web-shop", {
        competingAttempts: { ...competingAttempts, attempts: 4 },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    floorSchema.parse(
      (await send("PATCH", "/web-shop", { competingAttempts })).json(),
    ).competingAttempts,
  ).toEqual(competingAttempts);
  await server.close();
});
