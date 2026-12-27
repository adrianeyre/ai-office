import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  databaseStores,
  memoryStores,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  apiErrorSchema,
  floorErrorCodes,
  managerChatSchema,
  publishedReleaseSchema,
  releaseErrorCodes,
  releaseResponseSchema,
  type ReleaseProposal,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";

// A Floor's releases, end to end over the API (Releases PRD, FR-380 to
// FR-393): "release" typed in the Manager chat, the proposal the Owner
// edits and approves, and the chat told of it; and nobody but the Owner.
// The orchestrator's scenarios try what goes wrong; in memory and in
// Postgres 18.

const repository = "adrianeyre/web-shop";
const floorId = "web-shop";
const releaseUrl = `/api/floors/${floorId}/release`;
const chatUrl = `/api/floors/${floorId}/manager-chat`;

interface Setup {
  readonly server: FastifyInstance;
  readonly owner: SignedIn;
  readonly github: FakeGitHub;
  readonly bus: EventBus;
  readonly stores: OfficeStores;
}

async function setUp(stores: OfficeStores, bus: EventBus): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    stores,
    github,
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  return { server, owner, github, bus, stores };
}

const send = (
  { server, owner }: Setup,
  method: "GET" | "POST",
  url: string,
  payload?: object,
) =>
  server.inject({
    method,
    url,
    headers: owner.headers,
    ...(payload === undefined ? {} : { payload }),
  });

async function land({ github }: Setup, title: string): Promise<void> {
  const repo = github.repository(repository);
  const head = (await repo.getBranch("main"))?.sha ?? "";
  const branch = title.replaceAll(/\W+/g, "-");
  await repo.createBranch(branch, head);
  github.pushCommit(repository, branch);
  const { number } = await repo.createPullRequest({
    title,
    body: "",
    head: branch,
    base: "main",
  });
  github.mergePullRequest(repository, number);
}

const ask = (setup: Setup) =>
  send(setup, "POST", `${chatUrl}/messages`, { text: "release" });

async function proposed(setup: Setup): Promise<ReleaseProposal | null> {
  const response = await send(setup, "GET", releaseUrl);
  expect(response.statusCode).toBe(200);
  return releaseResponseSchema.parse(response.json()).proposal;
}

const errorOf = (body: string) => apiErrorSchema.parse(JSON.parse(body)).error;

async function run(setup: Setup): Promise<void> {
  const { github } = setup;
  expect(await proposed(setup)).toBeNull();
  await land(setup, "feat: guest checkout");

  // Asked for in the chat, and answered there.
  expect((await ask(setup)).statusCode).toBeLessThan(300);
  const proposal = await proposed(setup);
  expect(proposal).toMatchObject({ version: "v0.1.0", state: "open" });
  const approveUrl = `${releaseUrl}/${String(proposal?.id)}/approve`;
  const approval = {
    version: "v1.0.0",
    notes: "Our first.",
    releaseAnyway: false,
  };

  // Only the Owner, with their session's token.
  for (const [method, url] of [
    ["GET", releaseUrl],
    ["POST", approveUrl],
    ["POST", `${releaseUrl}/${String(proposal?.id)}/discard`],
  ] as const) {
    const response = await setup.server.inject({
      method,
      url,
      ...(method === "GET" ? {} : { payload: approval }),
    });
    expect(response.statusCode, url).toBe(401);
  }
  const forged = await setup.server.inject({
    method: "POST",
    url: approveUrl,
    headers: { cookie: setup.owner.headers["cookie"] },
    payload: approval,
  });
  expect(forged.statusCode).toBe(403);
  expect(github.tags(repository)).toEqual([]);

  // What is not an approval, or not of a proposal here.
  for (const payload of [
    { ...approval, version: "latest" },
    { ...approval, version: "v1.0.0-rc.1" },
    { version: "v1.0.0" },
    { ...approval, sha: "0".repeat(40) },
  ]) {
    const response = await send(setup, "POST", approveUrl, payload);
    expect(response.statusCode, JSON.stringify(payload)).toBe(400);
  }
  for (const id of ["999", "0", "x"]) {
    for (const action of ["approve", "discard"]) {
      const response = await send(
        setup,
        "POST",
        `${releaseUrl}/${id}/${action}`,
        approval,
      );
      expect(response.statusCode).toBe(404);
      expect(errorOf(response.body)).toBe(releaseErrorCodes.notFound);
    }
  }
  const nowhere = await send(setup, "GET", "/api/floors/nowhere/release");
  expect(nowhere.statusCode).toBe(404);
  expect(errorOf(nowhere.body)).toBe(floorErrorCodes.floorNotFound);

  // A failed check holds it, until the Owner releases it anyway.
  github.finishCI(repository, proposal?.commitSha ?? "", {
    name: "tests",
    conclusion: "failure",
  });
  const held = await send(setup, "POST", approveUrl, approval);
  expect(held.statusCode).toBe(409);
  expect(errorOf(held.body)).toBe(releaseErrorCodes.checksFailing);
  const approved = await send(setup, "POST", approveUrl, {
    ...approval,
    releaseAnyway: true,
  });
  expect(approved.statusCode).toBe(200);
  const published = publishedReleaseSchema.parse(approved.json());
  expect(published.version).toBe("v1.0.0");
  expect(github.releases(repository)).toMatchObject([
    { tag: "v1.0.0", body: "Our first." },
  ]);
  // Again: the same one.
  const again = await send(setup, "POST", approveUrl, approval);
  expect(again.json()).toEqual(published);
  expect(github.releases(repository)).toHaveLength(1);
  expect(await proposed(setup)).toBeNull();

  // The chat links to it.
  const chat = managerChatSchema.parse(
    (await send(setup, "GET", chatUrl)).json(),
  );
  expect(chat.messages.at(-1)).toMatchObject({ kind: "progress" });
  expect(chat.messages.at(-1)?.text).toContain(published.url);

  // Discarded: it cannot be approved.
  await land(setup, "fix: basket total");
  await ask(setup);
  const next = await proposed(setup);
  expect(next?.version).toBe("v1.0.1");
  const nextUrl = `${releaseUrl}/${String(next?.id)}`;
  const discarded = await send(setup, "POST", `${nextUrl}/discard`, {});
  expect(releaseResponseSchema.parse(discarded.json()).proposal).toBeNull();
  const late = await send(setup, "POST", `${nextUrl}/approve`, approval);
  expect(late.statusCode).toBe(409);
  expect(errorOf(late.body)).toBe(releaseErrorCodes.closed);

  // An archived Floor has none (FR-381).
  await ask(setup);
  expect(await proposed(setup)).not.toBeNull();
  const archived = await send(setup, "POST", `/api/floors/${floorId}/archive`);
  expect(archived.statusCode).toBe(200);
  await vi.waitFor(async () => {
    expect(await setup.stores.releases.current(floorId)).toBeUndefined();
  });
  expect(github.releases(repository)).toHaveLength(1);
}

describe("a Floor's releases", () => {
  it("are asked for, edited, approved and discarded by the Owner, in memory", async () => {
    await run(
      await setUp(
        memoryStores(),
        createEventBus({ store: memoryEventStore() }),
      ),
    );
  });

  postgresTest(
    "are asked for, edited, approved and discarded by the Owner, in Postgres 18",
    async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    },
  );
});
