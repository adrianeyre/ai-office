import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createCampaigns,
  createNotices,
  createPipeline,
  memoryIntakeQueue,
  memoryStores,
  PlaceSearchError,
} from "@ai-office/orchestrator";
import { campaignErrorCodes, campaignSchema } from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Campaigns through the API (Migration Campaigns PRD): for a signed-in
// Owner with their CSRF token, and nobody else. What a Campaign does is the
// orchestrator's tests'.

const repository = "adrianeyre/web-shop";

it("creates, confirms, changes, pauses, resumes and ends one, for the signed-in Owner only", async () => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const stores = memoryStores();
  const events = createEventBus({ store: memoryEventStore() });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github,
    campaigns: createCampaigns({
      store: stores.campaigns,
      floors: stores.floors,
      agents: stores.agents,
      github,
      events,
      notices: createNotices({ store: stores.notices, events }),
      pipeline: createPipeline({ github, events }),
      queue: memoryIntakeQueue(),
      search: {
        find: ({ pattern }) =>
          pattern === "("
            ? Promise.reject(new PlaceSearchError("Unmatched (."))
            : Promise.resolve(["a.ts", "b.ts"]),
      },
    }),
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

  const url = "/web-shop/campaigns";
  const input = {
    name: "Rename",
    instructions: "Rename it.",
    pattern: "oldName",
  };
  for (const [method, path, payload] of [
    ["GET", url, undefined],
    ["POST", url, input],
    ["POST", `${url}/propose`, { words: "Rename it." }],
    ["GET", `${url}/1`, undefined],
    ["PATCH", `${url}/1`, { groupSize: 2 }],
    ["POST", `${url}/1/confirm`, {}],
    ["POST", `${url}/1/pause`, {}],
    ["POST", `${url}/1/resume`, {}],
    ["POST", `${url}/1/end`, {}],
  ] as const) {
    expect((await send(method, path, payload, {})).statusCode).toBe(401);
    if (method !== "GET") {
      expect(
        (await send(method, path, payload, { cookie: owner.cookie }))
          .statusCode,
      ).toBe(403);
    }
  }

  for (const wrong of [
    { ...input, pattern: "" },
    { ...input, pattern: "a\nb" },
    { ...input, groupSize: 26 },
    { ...input, globs: ["!"] },
    { ...input, name: "" },
  ]) {
    expect((await send("POST", url, wrong)).statusCode).toBe(400);
  }
  const unreadable = await send("POST", url, { ...input, pattern: "(" });
  expect(unreadable.statusCode).toBe(400);
  expect(unreadable.json()).toEqual({
    error: campaignErrorCodes.search,
    message: "Unmatched (.",
  });
  // No Model to propose with here.
  expect(
    (await send("POST", `${url}/propose`, { words: "Rename it." })).json(),
  ).toMatchObject({ error: campaignErrorCodes.proposal });

  const created = await send("POST", url, input);
  expect(created.statusCode).toBe(201);
  expect(campaignSchema.parse(created.json())).toMatchObject({
    id: 1,
    status: "confirming",
    groupSize: 10,
    counts: { left: 2 },
  });
  const step = async (
    method: "POST" | "PATCH",
    action: string,
    payload: object = {},
  ) => {
    const answer = await send(method, `${url}/1${action}`, payload);
    expect(answer.statusCode, answer.body).toBe(200);
    return campaignSchema.parse(answer.json());
  };
  expect((await send("POST", `${url}/1/pause`, {})).statusCode).toBe(409);
  expect(await step("PATCH", "", { groupSize: 1 })).toMatchObject({
    groupSize: 1,
  });
  expect(await step("POST", "/confirm", { leaveOut: ["b.ts"] })).toMatchObject({
    status: "running",
    counts: { left_out: 1 },
  });
  expect((await step("POST", "/pause")).status).toBe("paused");
  expect((await step("POST", "/resume")).status).toBe("running");
  expect((await step("POST", "/end")).status).toBe("ended");
  expect((await send("GET", url)).json()).toMatchObject({
    campaigns: [{ id: 1, status: "ended" }],
  });
  for (const id of ["9", "one", "0"]) {
    expect((await send("GET", `${url}/${id}`)).statusCode).toBe(404);
  }
  await server.close();
});
