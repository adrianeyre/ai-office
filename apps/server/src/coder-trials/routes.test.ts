import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import { coderTrialErrorCodes, coderTrialsSchema } from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Coder Trials through the API (Coder Trials PRD): for a signed-in Owner
// with their CSRF token, and nobody else. What a trial does is the
// orchestrator's tests'.

const repository = "adrianeyre/web-shop";

it("shows a Floor's Coder Trials, and changes the live coder and puts it back, for the signed-in Owner only", async () => {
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
  const coder = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "coder",
  );
  const agentId = coder?.id ?? "";
  const setup = {
    aiProvider: "Claude",
    model: "claude-haiku-5-5",
    instructions: "Be brief.",
    skills: null,
  };

  const trials = "/web-shop/coder-trials";
  const start = {
    agentId,
    setups: [setup],
    issues: [1, 2, 3, 4, 5],
    tokenLimit: 2_000_000,
  };
  const mark = { issue: 1, setup: 1, unfair: true };
  const use = { setup: 1, sizes: ["small"] };
  for (const [method, path, payload] of [
    ["GET", trials, undefined],
    ["POST", `${trials}/check`, {}],
    ["POST", trials, start],
    ["POST", `${trials}/1/stop`, {}],
    ["GET", `${trials}/1/attempts/1/0`, undefined],
    ["POST", `${trials}/1/unfair`, mark],
    ["POST", `${trials}/1/use`, use],
    ["POST", `${trials}/1/put-back`, {}],
    ["DELETE", `${trials}/1`, undefined],
  ] as const) {
    expect((await send(method, path, payload, {})).statusCode).toBe(401);
    if (method !== "GET") {
      expect(
        (await send(method, path, payload, { cookie: owner.cookie }))
          .statusCode,
      ).toBe(403);
      if (path !== `${trials}/check` && path !== trials) {
        expect((await send(method, path, payload)).statusCode).toBe(404);
      }
    }
  }

  // This office has no sandboxes, and says so.
  const list = async () =>
    coderTrialsSchema.parse((await send("GET", trials)).json());
  expect(await list()).toMatchObject({
    trials: [],
    issues: [],
    coders: [{ id: agentId }],
  });
  expect((await list()).unavailable).toMatch(/sandboxes/);
  for (const [path, body] of [
    [`${trials}/check`, {}],
    [trials, start],
  ] as const) {
    const refused = await send("POST", path, body);
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({
      error: coderTrialErrorCodes.cannotStart,
    });
  }
  for (const wrong of [
    { ...start, issues: [1, 2, 3, 4] },
    { ...start, issues: [1, 1, 2, 3, 4] },
    { ...start, issues: Array.from({ length: 21 }, (_, at) => at + 1) },
    { ...start, setups: [] },
    { ...start, setups: [setup, setup, setup] },
    { ...start, tokenLimit: 99_999 },
  ]) {
    expect((await send("POST", trials, wrong)).json()).toMatchObject({
      error: "invalid_request",
    });
  }

  // One that has run: its Set-up is given for small issues, and put back.
  const trial = await stores.coderTrials.start({
    floorId: "web-shop",
    agentId,
    agentName: "Ada",
    setups: [{ ...setup, model: "claude-opus-5-6" }, setup],
    issues: [1, 2, 3, 4, 5],
    tokenLimit: 2_000_000,
    startedAt: new Date(),
  });
  const id = trial?.id ?? 0;
  await stores.coderTrials.end(id, {
    status: "finished",
    reason: "",
    tokensUsed: 1,
    endedAt: new Date(),
  });
  const setupsOf = async () =>
    (await stores.agents.list("web-shop")).find((each) => each.id === agentId)
      ?.setups ?? {};
  const own = `${trials}/${String(id)}`;
  expect((await send("POST", `${own}/use`, { setup: 1 })).statusCode).toBe(400);
  expect((await send("POST", `${own}/use`, use)).statusCode).toBe(200);
  expect(await setupsOf()).toEqual({ small: setup });
  expect((await send("POST", `${own}/put-back`, {})).statusCode).toBe(200);
  expect(await setupsOf()).toEqual({});
  expect((await send("DELETE", own)).statusCode).toBe(204);
  expect((await list()).trials).toEqual([]);
  await server.close();
});
