import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import { searchResultsSchema } from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Office Search through the API (Office search PRD): for the signed-in
// Owner only, with the CSRF token. What is found is the orchestrator's
// tests'.

it("searches, and opens a message, for the signed-in Owner only", async () => {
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
  const search = (
    payload: object,
    headers: Record<string, string> = owner.headers,
  ) => server.inject({ method: "POST", url: "/api/search", headers, payload });
  const get = (url: string, headers: Record<string, string> = owner.headers) =>
    server.inject({ url, headers });
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  const said = await stores.directChats.append({
    chat: "terminal",
    floorId: null,
    agentId: null,
    kind: "owner",
    text: "Half-even",
    replyTo: null,
    model: null,
    createdAt: new Date(),
  });

  const answer = await search({ text: "round cap" });
  expect(answer.statusCode).toBe(200);
  expect(searchResultsSchema.parse(answer.json()).results).toMatchObject([
    { kind: "setting", href: "/floor-settings/web-shop#floor-round-cap" },
  ]);
  expect((await search({ text: "round" }, {})).statusCode).toBe(401);
  expect(
    (await search({ text: "round" }, { cookie: owner.cookie })).statusCode,
  ).toBe(403);
  expect((await search({ text: "a".repeat(201) })).statusCode).toBe(400);
  expect((await search({ text: "a", kind: "secret" })).statusCode).toBe(400);

  const message = `/api/search/messages/direct/${String(said.id)}`;
  expect((await get(message)).json()).toMatchObject({
    messages: [{ text: "Half-even" }],
  });
  expect((await get(message, {})).statusCode).toBe(401);
  for (const gone of [
    "/api/search/messages/direct/99",
    "/api/search/messages/secrets/1",
    "/api/search/messages/direct/1;drop",
    "/api/search/notices/none",
  ]) {
    expect((await get(gone)).statusCode, gone).toBe(404);
  }
  await server.close();
});
