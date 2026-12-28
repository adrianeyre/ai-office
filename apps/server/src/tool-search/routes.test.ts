import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";

// The office's switch for looking tools up (Tool search PRD, FR-774).

let server: FastifyInstance;
let owner: SignedIn;
beforeEach(async () => {
  server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores: memoryStores(),
    github: createFakeGitHub(),
  });
  owner = await signIn(server);
});
afterEach(() => server.close());

describe("the switch for looking tools up", () => {
  const url = "/api/office/tool-search";
  const send = (method: "GET" | "PUT", payload?: object) =>
    server.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });

  it("is on until the Owner turns it off, and off until turned on", async () => {
    expect((await send("GET")).json()).toEqual({ lookUpTools: true });
    for (const lookUpTools of [false, true]) {
      expect((await send("PUT", { lookUpTools })).statusCode).toBe(200);
      expect((await send("GET")).json()).toEqual({ lookUpTools });
    }
  });

  it("takes nothing else, and only from the Owner", async () => {
    for (const bad of [
      {},
      { lookUpTools: "no" },
      { lookUpTools: true, x: 1 },
    ]) {
      expect((await send("PUT", bad)).statusCode).toBe(400);
    }
    for (const method of ["GET", "PUT"] as const) {
      expect((await server.inject({ method, url })).statusCode).toBe(401);
    }
  });
});
