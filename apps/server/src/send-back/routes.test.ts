import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createNotices,
  createOwnerSendBacks,
  createPipeline,
  memoryIntakeQueue,
  memoryStores,
  type Notices,
} from "@ai-office/orchestrator";
import {
  floorErrorCodes,
  maxOwnerNote,
  sendBackErrorCodes,
  type PipelineStage,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";

// "Send back to the coder" through the API (Steering work in flight PRD,
// FR-189): only the Owner may; the note is 1 to 2,000 characters; and only
// an issue at `needs-human` goes back. It does what an Owner Comment does
// there: the issue goes to `needs-work` with the note for the coder, the
// App posts the note on the pull request headed "From the Owner, via AI
// Office:", and the issue's action Notice is dismissed.

const webShop = "adrianeyre/web-shop";

interface Setup {
  readonly server: FastifyInstance;
  readonly owner: SignedIn;
  readonly github: FakeGitHub;
  readonly notices: Notices;
  readonly stores: ReturnType<typeof memoryStores>;
  readonly queue: ReturnType<typeof memoryIntakeQueue>;
}

async function setUp(
  options: { readonly withSendBacks?: boolean } = {},
): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(webShop);
  const stores = memoryStores();
  const bus = createEventBus({ store: memoryEventStore() });
  const notices = createNotices({ store: stores.notices, events: bus });
  const queue = memoryIntakeQueue();
  const sendBacks = createOwnerSendBacks({
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events: bus }),
    notices,
    events: bus,
    reviews: stores.reviews,
    queue,
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    stores,
    github,
    notices,
    ...(options.withSendBacks === false ? {} : { sendBacks }),
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: webShop },
  });
  expect(added.statusCode).toBe(201);
  return { server, owner, github, notices, stores, queue };
}

/** Issue #1 at `stage`, with its pull request #2, and the action Notice. */
async function atStage(setup: Setup, stage: PipelineStage) {
  const { github } = setup;
  const issue = github.createIssue(webShop, {
    title: "An empty basket says so",
    labels: ["ai-office", stage],
  });
  github.pushCommit(webShop, "ai-office/1-an-empty-basket-says-so", {
    files: { "src/basket.ts": "export const basket = [];\n" },
  });
  const pull = await github.repository(webShop).createPullRequest({
    title: "An empty basket says so",
    body: "Closes #1",
    head: "ai-office/1-an-empty-basket-says-so",
    base: "main",
  });
  if (stage === "needs-human") {
    github.setLabel(webShop, pull.number, "needs-human", {
      actor: github.botLogin,
    });
  }
  const notice = await setup.notices.raise({
    kind: "action",
    title:
      "Review Loop conflict between Roles: QA failed PR #2 (#1) in QA round 2 as in round 1",
    floorId: "web-shop",
    issue: { number: issue.number, url: issue.htmlUrl },
    pullRequest: { number: pull.number, url: pull.htmlUrl },
  });
  return { issue, pull, notice };
}

const sendBack = (setup: Setup, payload: unknown, issue = 1) =>
  setup.server.inject({
    method: "POST",
    url: `/api/floors/web-shop/issues/${String(issue)}/send-back`,
    headers: setup.owner.headers,
    payload: payload as Record<string, unknown>,
  });

const note = "QA is right, the empty-basket case must show the message";

describe("Send back to the coder (FR-189)", () => {
  it("sends a needs-human issue back with the note, posts it on the pull request, and dismisses its Notice", async () => {
    const setup = await setUp();
    const { pull, notice } = await atStage(setup, "needs-human");

    const response = await sendBack(setup, { note: `  ${note}  ` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ from: "needs-human", when: "now" });

    const repository = setup.github.repository(webShop);
    expect([...(await repository.getIssue(1)).labels].sort()).toEqual([
      "ai-office",
      "needs-work",
    ]);
    expect((await repository.getIssue(pull.number)).labels).toEqual([]);
    const [posted, ...others] = await repository.listComments(pull.number);
    expect(others).toEqual([]);
    expect(posted?.author).toBe(setup.github.botLogin);
    expect(posted?.body).toMatch(
      new RegExp(`^From the Owner, via AI Office:\\n\\n> ${note}\\n`),
    );
    expect((await setup.notices.get(notice.id)).dismissedAt).not.toBeNull();
    expect(
      await setup.stores.reviews.ownerSendBacks("web-shop", 1),
    ).toMatchObject([
      {
        source: "ai-office",
        text: note,
        fromStage: "needs-human",
        status: "applied",
      },
    ]);
    expect(setup.queue.items).toMatchObject([
      { floorId: "web-shop", issue: 1, stage: "needs-work" },
    ]);
  });

  it.each<PipelineStage>([
    "needs-work",
    "needs-review",
    "needs-qa",
    "needs-docs",
    "ready-to-merge",
  ])("refuses an issue at %s, sending nothing back", async (stage) => {
    const setup = await setUp();
    const { pull, notice } = await atStage(setup, stage);

    const response = await sendBack(setup, { note });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: sendBackErrorCodes.notNeedsHuman,
    });
    expect(response.json<{ message: string }>().message).toContain(
      "not at needs-human: nothing was sent back.",
    );
    const repository = setup.github.repository(webShop);
    expect([...(await repository.getIssue(1)).labels].sort()).toEqual(
      ["ai-office", stage].sort(),
    );
    expect(await repository.listComments(pull.number)).toEqual([]);
    expect((await setup.notices.get(notice.id)).dismissedAt).toBeNull();
    expect(await setup.stores.reviews.ownerSendBacks("web-shop", 1)).toEqual(
      [],
    );
  });

  it("refuses an issue not in the pipeline, and an unknown Floor", async () => {
    const setup = await setUp();
    setup.github.createIssue(webShop, { title: "Not taken", labels: [] });
    expect((await sendBack(setup, { note })).json()).toMatchObject({
      error: sendBackErrorCodes.notNeedsHuman,
    });
    const unknown = await setup.server.inject({
      method: "POST",
      url: "/api/floors/nowhere/issues/1/send-back",
      headers: setup.owner.headers,
      payload: { note },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({
      error: floorErrorCodes.floorNotFound,
    });
  });

  it("validates the note: 1 to 2,000 characters", async () => {
    const setup = await setUp();
    await atStage(setup, "needs-human");
    for (const payload of [
      {},
      { note: "" },
      { note: "   " },
      { note: "x".repeat(maxOwnerNote + 1) },
      { note: 42 },
    ]) {
      const response = await sendBack(setup, payload);
      expect({ payload, status: response.statusCode }).toEqual({
        payload,
        status: 400,
      });
    }
    expect((await sendBack(setup, { note }, 0)).statusCode).toBe(400);
    expect(await setup.stores.reviews.ownerSendBacks("web-shop", 1)).toEqual(
      [],
    );
    // The longest note goes back whole.
    const longest = await sendBack(setup, { note: "x".repeat(maxOwnerNote) });
    expect(longest.statusCode).toBe(200);
    expect(
      (await setup.stores.reviews.ownerSendBacks("web-shop", 1))[0]?.text,
    ).toHaveLength(maxOwnerNote);
  });

  it("is the Owner's only: it needs a session and the CSRF token", async () => {
    const setup = await setUp();
    await atStage(setup, "needs-human");
    const signedOut = await setup.server.inject({
      method: "POST",
      url: "/api/floors/web-shop/issues/1/send-back",
      payload: { note },
    });
    expect(signedOut.statusCode).toBe(401);
    const withoutCsrf = await setup.server.inject({
      method: "POST",
      url: "/api/floors/web-shop/issues/1/send-back",
      headers: { cookie: setup.owner.cookie },
      payload: { note },
    });
    expect(withoutCsrf.statusCode).toBe(403);
    expect(await setup.stores.reviews.ownerSendBacks("web-shop", 1)).toEqual(
      [],
    );
    expect(
      [...(await setup.github.repository(webShop).getIssue(1)).labels].sort(),
    ).toEqual(["ai-office", "needs-human"]);
  });

  it("answers 503 without the GitHub App's send-backs", async () => {
    const setup = await setUp({ withSendBacks: false });
    await atStage(setup, "needs-human");
    const response = await sendBack(setup, { note });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: floorErrorCodes.githubNotConfigured,
    });
  });
});
