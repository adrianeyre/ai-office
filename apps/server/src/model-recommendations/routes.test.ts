import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  modelRecommendationErrorCodes,
  modelRecommendationsSchema,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Model Recommendations through the API (their own PRD): for the signed-in
// Owner with their CSRF token alone, and refused once they no longer hold.

it("shows a Floor's Model Recommendations, and approves only what holds, for the Owner alone", async () => {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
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
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  const agentId = (await stores.agents.list("web-shop"))[0]?.id ?? "";
  const url = "/api/floors/web-shop/model-recommendations";
  const approve = (headers: Record<string, string>, payload: object) =>
    server.inject({ method: "POST", url: `${url}/approve`, headers, payload });
  const body = { agentId, size: "small", model: "claude-haiku-5-5" };

  expect((await server.inject({ method: "GET", url })).statusCode).toBe(401);
  expect((await approve({}, body)).statusCode).toBe(401);
  expect((await approve({ cookie: owner.cookie }, body)).statusCode).toBe(403);

  const listed = await server.inject({
    method: "GET",
    url,
    headers: owner.headers,
  });
  expect(listed.statusCode).toBe(200);
  modelRecommendationsSchema.parse(listed.json());
  expect(
    (await approve(owner.headers, { ...body, size: "huge" })).statusCode,
  ).toBe(400);
  const refused = await approve(owner.headers, body);
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toMatchObject({
    error: modelRecommendationErrorCodes.noLongerHolds,
  });
  expect(
    (
      await server.inject({
        method: "GET",
        url: "/api/floors/none/model-recommendations",
        headers: owner.headers,
      })
    ).statusCode,
  ).toBe(404);
  await server.close();
});
