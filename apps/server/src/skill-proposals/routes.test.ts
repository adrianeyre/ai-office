import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  databaseStores,
  memoryStores,
  SkillProposalError,
  type OfficeStores,
  type SkillProposals,
} from "@ai-office/orchestrator";
import {
  apiErrorSchema,
  floorErrorCodes,
  openedSkillProposalSchema,
  skillProposalErrorCodes,
  skillProposalListSchema,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// The Skills the weekly run proposed, in the Floor's Skills card (Skill
// Proposals PRD, FR-762, FR-763): listed for the Owner, opened or rejected.
// The orchestrator's scenarios open them against a real Git remote; here
// the API is checked, in memory and in Postgres 18.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop/skill-proposals";
const content =
  "---\nname: seed-database\ndescription: Seeds it.\n---\n\nRun it.\n";

async function setUp(
  stores: OfficeStores,
  events: EventBus,
  skillProposals?: SkillProposals,
) {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github,
    ...(skillProposals === undefined ? {} : { skillProposals }),
  });
  const { headers } = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  return {
    server,
    send: (method: "GET" | "POST", url: string) =>
      server.inject({ method, url, headers }),
  };
}

async function listsAndRejects(
  stores: OfficeStores,
  events: EventBus,
): Promise<void> {
  const { server, send } = await setUp(stores, events);
  const kept = await stores.skillProposals.propose({
    floorId: "web-shop",
    name: "seed-database",
    description: "Seeds it.",
    content,
    before: null,
    issues: [27, 12, 19],
    createdAt: new Date("2027-01-04T09:00:00.000Z"),
  });
  const id = String(kept?.id);

  const listed = await send("GET", base);
  expect(listed.statusCode).toBe(200);
  expect(skillProposalListSchema.parse(listed.json()).proposals).toEqual([
    {
      id: kept?.id,
      name: "seed-database",
      description: "Seeds it.",
      path: ".agents/skills/seed-database/SKILL.md",
      content,
      before: null,
      proposedAt: "2027-01-04T09:00:00.000Z",
      issues: [12, 19, 27].map((number) => ({
        number,
        url: `https://github.com/adrianeyre/web-shop/issues/${String(number)}`,
      })),
    },
  ]);

  const rejected = await send("POST", `${base}/${id}/reject`);
  expect(rejected.statusCode).toBe(200);
  expect(rejected.json()).toEqual({ proposals: [] });

  for (const [url, status, code] of [
    [`${base}/${id}/open`, 409, skillProposalErrorCodes.settled],
    [`${base}/${id}/reject`, 409, skillProposalErrorCodes.settled],
    [`${base}/999/open`, 404, skillProposalErrorCodes.notFound],
    [`${base}/one/reject`, 404, skillProposalErrorCodes.notFound],
    [
      "/api/floors/no-such/skill-proposals/1/open",
      404,
      floorErrorCodes.floorNotFound,
    ],
  ] as const) {
    const refused = await send("POST", url);
    expect([url, refused.statusCode]).toEqual([url, status]);
    expect(apiErrorSchema.parse(refused.json()).error).toBe(code);
  }
  // Nobody who is not signed in.
  expect((await server.inject({ method: "GET", url: base })).statusCode).toBe(
    401,
  );
  await server.close();
}

describe("the proposed Skills' routes", () => {
  it("list those waiting, and reject one once, in memory", () =>
    listsAndRejects(
      memoryStores(),
      createEventBus({ store: memoryEventStore() }),
    ));

  postgresTest(
    "list those waiting, and reject one once, in Postgres 18",
    ({ database }) =>
      listsAndRejects(
        databaseStores(database.db),
        createEventBus({ store: databaseEventStore(database.db) }),
      ),
  );

  it("open one, or say that the default branch has it already", async () => {
    const answers = [
      () =>
        Promise.resolve({
          pullRequest: {
            number: 31,
            url: "https://github.com/adrianeyre/web-shop/pull/31",
          },
          proposals: [],
        }),
      () =>
        Promise.reject(
          new SkillProposalError("unchanged", "main has it already."),
        ),
    ];
    const opened: unknown[] = [];
    const { server, send } = await setUp(
      memoryStores(),
      createEventBus({ store: memoryEventStore() }),
      {
        list: () => Promise.resolve({ proposals: [] }),
        reject: () => Promise.resolve({ proposals: [] }),
        open: (floorId, id) => {
          opened.push([floorId, id]);
          return (answers.shift() ?? (() => Promise.reject(new Error())))();
        },
      },
    );
    const first = await send("POST", `${base}/3/open`);
    expect(first.statusCode).toBe(200);
    expect(
      openedSkillProposalSchema.parse(first.json()).pullRequest.number,
    ).toBe(31);
    const second = await send("POST", `${base}/3/open`);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({
      error: skillProposalErrorCodes.unchanged,
      message: "main has it already.",
    });
    expect(opened).toEqual([
      ["web-shop", 3],
      ["web-shop", 3],
    ]);
    await server.close();
  });
});
