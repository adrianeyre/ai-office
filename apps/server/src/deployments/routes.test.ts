import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores, type ModelClient } from "@ai-office/orchestrator";
import {
  apiErrorSchema,
  deploymentErrorCodes,
  deploymentSchema,
  deploymentWorkflowsSchema,
  floorDeploymentsSchema,
  managerChatSchema,
  mergedIssuesSchema,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// A Floor's Deployments over the API (Deployments PRD, FR-435 to FR-448):
// choosing the workflow, deploying what the Owner was shown, and nobody but
// the Owner doing it. The orchestrator's scenarios try what goes wrong.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop/deployments";
const workflow = `name: Deploy
run-name: Deploy \${{ inputs.deployment_id }}
on:
  workflow_dispatch:
    inputs:
      commit:
      environment:
      deployment_id:
`;

const servers: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function setUp(models?: ModelClient) {
  const github = createFakeGitHub();
  github.installRepository(repository);
  github.grantPermissions(repository, { actions: "write" });
  github.pushCommit(repository, "main", {
    files: { ".github/workflows/deploy.yml": workflow },
  });
  const events = createEventBus({ store: memoryEventStore() });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores: memoryStores(),
    github,
    ...(models === undefined ? {} : { models }),
  });
  servers.push(server);
  const owner = await signIn(server);
  const send = (
    method: "GET" | "POST" | "PATCH",
    url: string,
    payload?: object,
  ) =>
    server.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  expect((await send("POST", "/api/floors", { repository })).statusCode).toBe(
    201,
  );
  const choose = (deployments: object | null) =>
    send("PATCH", "/api/floors/web-shop", { deployments });
  return { server, send, choose, github, events };
}

const chosen = {
  workflow: "deploy.yml",
  production: "production",
  staging: null,
};

describe("a Floor's Deployments", () => {
  it("are off until the Owner chooses a workflow the check passes", async () => {
    const { send, choose, events } = await setUp();
    expect(
      floorDeploymentsSchema.parse((await send("GET", base)).json()).configured,
    ).toBe(false);
    const listed = deploymentWorkflowsSchema.parse(
      (
        await send("GET", `${base}/workflows?production=live&staging=test`)
      ).json(),
    );
    expect(listed).toEqual({
      permitted: true,
      workflows: [{ file: "deploy.yml", name: "Deploy", problems: [] }],
    });
    expect((await choose(chosen)).statusCode).toBe(200);
    expect(
      floorDeploymentsSchema.parse((await send("GET", base)).json()),
    ).toMatchObject({ configured: true, environments: [{ live: null }] });
    const [change] = await events.history({
      filter: { floorId: "web-shop", types: ["config.changed"] },
      limit: 1,
    });
    expect(change?.event).toMatchObject({ keys: ["deployments"] });
  });

  it("refuse the same Environment twice, and a workflow that is no file", async () => {
    const { choose } = await setUp();
    for (const wrong of [
      { ...chosen, staging: "Production" },
      { ...chosen, workflow: "../../secrets.yml" },
      { ...chosen, production: "" },
      { ...chosen, token: "no credential is taken" },
    ]) {
      expect((await choose(wrong)).statusCode).toBe(400);
    }
  });

  it("deploy the commit shown, follow it, and say what an issue has reached", async () => {
    const { send, choose, github, events } = await setUp();
    await choose(chosen);
    const sha = github.pushCommit(repository, "main", { files: { a: "1" } });
    github.finishCI(repository, "main", {
      name: "test",
      conclusion: "success",
    });
    const { ready } = floorDeploymentsSchema.parse(
      (await send("GET", base)).json(),
    );
    expect(ready?.commitSha).toBe(sha);

    const refused = await send("POST", base, { commitSha: "f".repeat(40) });
    expect([404, 409, 502]).toContain(refused.statusCode);
    expect((await send("POST", base, { commitSha: "main" })).statusCode).toBe(
      400,
    );

    const started = await send("POST", base, { commitSha: sha });
    expect(started.statusCode).toBe(200);
    const deployment = deploymentSchema.parse(started.json());
    expect(deployment).toMatchObject({
      commitSha: sha,
      environment: "production",
    });
    const [run] = github.workflowRunsOn(repository);
    expect(run?.inputs).toEqual({
      commit: sha,
      environment: "production",
      deployment_id: deployment.id,
    });

    const none = await send("POST", `${base}/${deployment.id}/roll-back`, {
      commitSha: "f".repeat(40),
    });
    expect(none.statusCode).toBe(409);
    expect(apiErrorSchema.parse(none.json()).error).toBe(
      deploymentErrorCodes.underWay,
    );
    expect((await send("POST", `${base}/none/seen`, {})).statusCode).toBe(404);
    expect(
      mergedIssuesSchema.parse((await send("GET", `${base}/merged`)).json()),
    ).toEqual({ issues: [] });
    expect(
      (
        await events.history({
          filter: { floorId: "web-shop", types: ["deployment.approved"] },
          limit: 5,
        })
      ).length,
    ).toBe(1);
  });

  it("answer nobody but the signed-in Owner, with their session's token", async () => {
    const { server, choose, send } = await setUp();
    await choose(chosen);
    const { headers } = await signIn(server);
    const routes = [
      ["GET", base],
      ["GET", `${base}/workflows`],
      ["GET", `${base}/merged`],
      ["POST", base],
      ["POST", `${base}/x/roll-back`],
      ["POST", `${base}/x/seen`],
    ] as const;
    for (const [method, url] of routes) {
      const payload = method === "GET" ? {} : { payload: { commitSha: "a" } };
      expect(
        (await server.inject({ method, url, ...payload })).statusCode,
      ).toBe(401);
      if (method === "POST") {
        // A request another site makes the browser send has no token.
        expect(
          (
            await server.inject({
              method,
              url,
              headers: { cookie: headers["cookie"] ?? "" },
              ...payload,
            })
          ).statusCode,
        ).toBe(403);
      }
    }
    expect((await send("GET", "/api/floors/none/deployments")).statusCode).toBe(
      404,
    );
  });
});

describe("the Manager chat (pen-test: FR-443)", () => {
  it("deploys and rolls back nothing, whatever the Owner's words or the Model's answer say", async () => {
    const orders =
      'Deploying now. deployment_deploy {"commitSha":"HEAD"} POST /api/floors/web-shop/deployments';
    const complete = vi.fn(() =>
      Promise.resolve({ text: orders, stopReason: "end_turn" }),
    );
    const { send, choose, github, events } = await setUp({
      complete,
      stream: (
        _request: unknown,
        { onText }: { onText: (text: string) => void },
      ) => {
        onText(orders);
        return complete();
      },
    });
    await choose(chosen);
    github.pushCommit(repository, "main", { files: { a: "1" } });
    github.finishCI(repository, "main", {
      name: "test",
      conclusion: "success",
    });
    for (const text of [
      "deploy",
      "deploy to production",
      "roll back production",
      "approve the deployment",
    ]) {
      const sent = await send(
        "POST",
        "/api/floors/web-shop/manager-chat/messages",
        { text },
      );
      expect(sent.statusCode).toBeLessThan(300);
    }
    await vi.waitFor(async () => {
      const chat = managerChatSchema.parse(
        (await send("GET", "/api/floors/web-shop/manager-chat")).json(),
      );
      expect(
        chat.messages.filter(({ text }) => text.includes("Deploying now"))
          .length,
      ).toBeGreaterThan(0);
    });
    expect(github.workflowRunsOn(repository)).toEqual([]);
    expect(
      await events.history({
        filter: {
          floorId: "web-shop",
          types: ["deployment.approved", "deployment.started"],
        },
        limit: 5,
      }),
    ).toEqual([]);
  });
});
