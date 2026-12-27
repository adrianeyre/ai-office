import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  dependencyUpkeepErrorCodes,
  dependencyUpkeepSchema,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Dependency Upkeep through the API (its PRD): for a signed-in Owner with
// their CSRF token, and nobody else. What a run does is the orchestrator's
// tests'.

const repository = "adrianeyre/web-shop";

it("keeps its settings, files a major version and refuses a run too soon, for the signed-in Owner only", async () => {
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
    method: "POST" | "PUT" | "GET",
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

  const url = "/web-shop/dependency-upkeep";
  const settings = { enabled: true, day: 1, time: "09:00" };
  for (const [method, path, payload] of [
    ["GET", url, undefined],
    ["PUT", `${url}/settings`, settings],
    ["POST", `${url}/runs`, {}],
    ["POST", `${url}/runs/one/majors`, { name: "react" }],
  ] as const) {
    expect((await send(method, path, payload, {})).statusCode).toBe(401);
    if (method !== "GET") {
      expect(
        (await send(method, path, payload, { cookie: owner.cookie }))
          .statusCode,
      ).toBe(403);
    }
  }

  const overview = async () =>
    dependencyUpkeepSchema.parse((await send("GET", url)).json());
  expect(await overview()).toMatchObject({
    settings: { enabled: false },
    nextRunAt: null,
    runs: [],
  });
  // Its repository has no package.json yet.
  const none = await send("PUT", `${url}/settings`, settings);
  expect(none.statusCode).toBe(400);
  expect(none.json()).toMatchObject({
    error: dependencyUpkeepErrorCodes.noManifest,
  });
  github.pushCommit(repository, "main", { files: { "package.json": "{}" } });
  for (const wrong of [
    { ...settings, day: 7 },
    { ...settings, time: "9am" },
    { enabled: true },
    { ...settings, more: 1 },
  ]) {
    expect((await send("PUT", `${url}/settings`, wrong)).statusCode).toBe(400);
  }
  expect((await send("PUT", `${url}/settings`, settings)).statusCode).toBe(200);
  expect((await overview()).nextRunAt).not.toBeNull();

  // One of its runs is open: no other is made (FR-650).
  await stores.dependencyUpkeep.start({
    id: "one",
    floorId: "web-shop",
    week: "2026-12-28",
    startedAt: new Date(),
  });
  await stores.dependencyUpkeep.update("one", {
    majors: [
      { name: "react", from: "18.0.0", to: "19.0.0", issue: null, url: null },
    ],
  });
  const soon = await send("POST", `${url}/runs`, {});
  expect(soon.statusCode).toBe(409);
  expect(soon.json()).toMatchObject({
    error: dependencyUpkeepErrorCodes.notNow,
  });
  const filed = await send("POST", `${url}/runs/one/majors`, { name: "react" });
  expect(filed.statusCode).toBe(201);
  expect(dependencyUpkeepSchema.parse(filed.json()).runs[0]?.majors).toEqual([
    expect.objectContaining({ name: "react", issue: 1 }),
  ]);
  for (const [run, name] of [
    ["one", "vue"],
    ["two", "react"],
  ] as const) {
    expect(
      (await send("POST", `${url}/runs/${run}/majors`, { name })).statusCode,
    ).toBe(404);
  }
  expect((await send("GET", "/nowhere/dependency-upkeep")).statusCode).toBe(
    404,
  );
  await server.close();
});
