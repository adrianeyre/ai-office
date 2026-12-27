import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  floorErrorCodes,
  requestInboxErrorCodes,
  requestInboxSchema,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// A Floor's Request Inbox through the API (Request inbox PRD): listed,
// adopted and dismissed by a signed-in Owner with their CSRF token, and by
// nobody else. The rest is the orchestrator's tests'.

const repository = "adrianeyre/web-shop";

it("lists, adopts and dismisses requests, for the signed-in Owner only", async () => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  for (const title of ["First", "<b>Second</b>"]) {
    github.createIssue(repository, { title, author: "sam" });
  }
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
  const post = (
    path: string,
    payload: object,
    headers: Record<string, string> = owner.headers,
  ) =>
    server.inject({
      method: "POST",
      url: `/api/floors${path}`,
      headers,
      payload,
    });
  const list = async () =>
    requestInboxSchema
      .parse(
        (
          await server.inject({
            url: "/api/floors/web-shop/requests",
            headers: owner.headers,
          })
        ).json(),
      )
      .requests.map(({ issue, title }) => [issue, title]);
  await post("", { repository });

  expect(await list()).toEqual([
    [2, "<b>Second</b>"],
    [1, "First"],
  ]);
  const words = { title: "Mine", body: "In my words.", tellReporter: true };
  const adopt = "/web-shop/requests/1/adopt";
  const dismiss = "/web-shop/requests/dismiss";
  expect(
    (await server.inject({ url: "/api/floors/web-shop/requests" })).statusCode,
  ).toBe(401);
  expect((await post(adopt, words, {})).statusCode).toBe(401);
  expect(
    (await post(dismiss, { issues: [1] }, { cookie: owner.cookie })).statusCode,
  ).toBe(403);

  expect((await post(adopt, { ...words, title: " " })).statusCode).toBe(400);
  expect((await post(dismiss, { issues: [] })).statusCode).toBe(400);
  const credential = await post(adopt, {
    ...words,
    body: "sk-ant-api03-inanadoption-Qw3Er4Ty5Ui6Op7As8Df9",
  });
  expect(credential.statusCode).toBe(400);
  expect(credential.json()).toMatchObject({
    error: requestInboxErrorCodes.credential,
  });
  expect(await list()).toHaveLength(2);

  const adopted = await post(adopt, words);
  expect(adopted.statusCode).toBe(201);
  expect(adopted.json()).toEqual({
    issue: 3,
    url: `https://github.com/${repository}/issues/3`,
    reporterTold: true,
  });
  for (const issue of ["1", "nine", "0"]) {
    const gone = await post(`/web-shop/requests/${issue}/adopt`, words);
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toMatchObject({
      error: requestInboxErrorCodes.notFound,
    });
  }
  expect((await post(dismiss, { issues: [2] })).statusCode).toBe(204);
  expect(await list()).toEqual([]);
  const nowhere = await post("/nowhere/requests/dismiss", { issues: [2] });
  expect(nowhere.statusCode).toBe(404);
  expect(nowhere.json()).toMatchObject({
    error: floorErrorCodes.floorNotFound,
  });
  await server.close();
});
