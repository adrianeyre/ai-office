import { postgresTest } from "@ai-office/db/testing";
import { exploratoryErrorCodes } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { ModelCallError } from "../models/client.ts";
import { fakePreviewHost } from "../previews/fake-host.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  exploredFloor,
  floorId,
  type ExploredFloor,
} from "./explored-floor.ts";
import { brokenShop, finish, minusOne, tinyJpeg } from "./fake-explorer.ts";
import { findingMarker } from "./words.ts";

// Exploratory QA on a Floor (its PRD, §5 and FR-522 to FR-531): when it
// runs, what it is given, how it ends, and what the Owner decides.

let floor: ExploredFloor | undefined;

afterEach(async () => {
  await floor?.close();
  floor = undefined;
});

const explored = async (
  options: Parameters<typeof exploredFloor>[0] = {},
): Promise<ExploredFloor> => {
  floor = await exploredFloor(options);
  return floor;
};

const latest = async (on: ExploredFloor) =>
  (await on.stores.explorations.latest(floorId, 2)) ??
  expect.fail("Nothing was explored.");

const typesOf = (on: ExploredFloor): string[] =>
  on.events
    .map(({ type }) => type)
    .filter((type) => type.startsWith("exploration."));

/** One finding waits for the Owner. */
const found = async (stores?: OfficeStores) => {
  const on = await explored({
    app: brokenShop,
    ...(stores === undefined ? {} : { stores }),
  });
  on.model.answer(on.qa.id, ...minusOne, finish);
  await on.passes();
  const { findings } = await latest(on);
  expect(findings).toHaveLength(1);
  return { on, finding: findings[0] ?? expect.fail("There is a finding.") };
};

describe("when it explores (FR-522, FR-523)", () => {
  it.each([
    ["it is off, as on every new Floor", { exploratoryQa: false }],
    ["the Floor has no Start command", { previewCommand: "" }],
    ["the Floor has no Port", { previewPort: null }],
  ])("not while %s", async (_name, settings) => {
    const on = await explored({ settings });
    await on.passes();
    expect(on.host.started).toEqual([]);
    expect(on.model.requests).toEqual([]);
    expect(await on.stores.explorations.latest(floorId, 2)).toBeUndefined();
  });

  it("once QA passes, once for each head, and never when QA fails", async () => {
    const on = await explored();
    on.model.answer(on.qa.id, finish, finish);
    await on.report("fail");
    await on.exploratoryQa.idle();
    expect(on.host.started).toHaveLength(0);

    await on.passes();
    await on.passes();
    expect(on.host.started).toHaveLength(1);
    const head = await on.push("total.ts");
    await on.passes();
    expect(on.host.started).toHaveLength(2);
    expect(await latest(on)).toMatchObject({
      headSha: head,
      outcome: "finished",
      issue: 1,
    });
    expect(typesOf(on)).toEqual([
      "exploration.started",
      "exploration.ended",
      "exploration.started",
      "exploration.ended",
    ]);
    expect(on.errors).toEqual([]);
  });

  it("leaves nothing running", async () => {
    const on = await explored();
    on.model.answer(on.qa.id, finish);
    await on.passes();
    expect(on.host.started.map(({ removed }) => removed)).toEqual([true]);
  });
});

describe("how it ends (FR-526)", () => {
  it("at the Floor's token limit, with the tokens its Model says it used", async () => {
    const on = await explored({ settings: { exploratoryTokens: 10_000 } });
    on.model.answer(
      on.qa.id,
      ...Array.from({ length: 200 }, () => '{"action": "reload"}'),
    );
    await on.passes();
    const { outcome, tokens } = await latest(on);
    expect(outcome).toBe("token_limit");
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThanOrEqual(10_000);
    expect(on.events.at(-1)).toMatchObject({
      type: "exploration.ended",
      outcome: "token_limit",
      findings: 0,
      tokens,
    });
  });

  it("at the Floor's time limit", async () => {
    const asked: number[] = [];
    const on = await explored({
      settings: { exploratoryMinutes: 7 },
      timeLimit: (minutes) => {
        asked.push(minutes);
        return AbortSignal.abort();
      },
    });
    await on.passes();
    expect(asked).toEqual([7]);
    expect((await latest(on)).outcome).toBe("time_limit");
  });

  it("while its Agent is paused at a Token Cap, without running the app", async () => {
    const on = await explored({ capped: () => true });
    await on.passes();
    expect(on.host.started).toEqual([]);
    expect(await latest(on)).toMatchObject({
      outcome: "token_limit",
      reason: "Its Agent is paused at a Token Cap.",
    });
  });

  it("when the Owner pauses its Agent or turns it off", async () => {
    const on = await explored();
    await on.stores.agents.update({ ...on.qa, enabled: false });
    await on.passes();
    expect(await latest(on)).toMatchObject({
      outcome: "failed",
      reason: "Its Agent is paused.",
    });
  });

  it("when the app does not start, saying why, and QA's pass stands", async () => {
    const on = await explored({
      host: fakePreviewHost({ answers: () => false }),
    });
    const passing = on.passes();
    await expect.poll(() => on.host.started.length).toBe(1);
    on.host.started[0]?.exit(3);
    await passing;
    expect(await latest(on)).toMatchObject({
      outcome: "failed",
      reason: "Its app ended with exit code 3 before it answered.",
    });
    expect(on.host.started[0]?.removed).toBe(true);
  });

  it("after a model call failed three times, and not one", async () => {
    const on = await explored();
    const down = new ModelCallError(503, "No AI Account can serve this.");
    on.model.answer(on.qa.id, down, finish);
    await on.passes();
    expect((await latest(on)).outcome).toBe("finished");
    await on.push("more.ts");
    on.model.answer(on.qa.id, down, down, down);
    await on.passes();
    expect(await latest(on)).toMatchObject({
      outcome: "failed",
      reason: "No AI Account can serve this.",
    });
  });

  it("as AI Office stops, and one a crash left is ended at the next start", async () => {
    const on = await explored({
      host: fakePreviewHost({ answers: () => false }),
    });
    await on.report();
    await expect.poll(() => on.host.started.length).toBe(1);
    await on.exploratoryQa.stop();
    expect(on.host.started[0]?.removed).toBe(true);
    expect(await latest(on)).toMatchObject({
      outcome: "failed",
      reason: "AI Office stopped while it explored.",
    });

    const head = "f".repeat(40);
    await on.stores.explorations.begin({
      floorId,
      issue: 1,
      pullRequest: 2,
      headSha: head,
      startedAt: new Date(),
    });
    await on.exploratoryQa.start();
    expect(await latest(on)).toMatchObject({
      headSha: head,
      outcome: "failed",
    });
  });
});

describe("what the Owner decides (FR-530, FR-531)", () => {
  it("is told by a Notice how many wait, and nothing of the pull request changes", async () => {
    const { on, finding } = await found();
    expect(finding).toMatchObject({
      title: "The server failed: 500 POST /cart",
      state: "waiting",
      issue: null,
    });
    const [notice, ...others] = await on.notices.open();
    expect(others).toEqual([]);
    expect(notice).toMatchObject({
      kind: "info",
      title:
        "Exploratory QA: 1 finding waits for you on PR #2. The pull request is not held up.",
      details: "- The server failed: 500 POST /cart",
      links: [{ url: "http://localhost:3045/floors/web-shop/pull-requests/2" }],
    });
    // Its recording, a screenshot for each step (FR-529).
    expect(finding.recording).toHaveLength(finding.steps.length);
    const [shot = ""] = finding.recording;
    expect(await on.stores.explorations.recording(floorId, shot)).toEqual({
      mediaType: "image/jpeg",
      content: tinyJpeg,
    });
    expect(
      await on.stores.explorations.recording("blog", shot),
    ).toBeUndefined();
    const client = on.fake.repository("adrianeyre/web-shop");
    expect((await client.getIssue(1)).labels).toEqual([]);
    expect(await client.listComments(2)).toEqual([]);
    expect(await client.listIssues({ state: "open" })).toHaveLength(1);
  });

  const accepts = async (stores: OfficeStores) => {
    const { on, finding } = await found(stores);
    const client = on.fake.repository("adrianeyre/web-shop");
    await on.exploratoryQa.accept(floorId, finding.id);
    const { findings } = await latest(on);
    expect(findings[0]).toMatchObject({
      state: "accepted",
      issue: { number: 3 },
    });
    const issue = await client.getIssue(3);
    expect(issue.title).toBe("The server failed: 500 POST /cart");
    expect(issue.body).toContain("`Click the button “Add”`");
    expect(issue.body).toContain("#2");
    // The Owner hands it over themselves, as any other issue.
    expect(issue.labels).toEqual([]);
    expect(on.events.at(-1)).toMatchObject({
      type: "exploration.finding_decided",
      pullRequest: 2,
      issue: 3,
    });
    for (const decision of ["accept", "dismiss"] as const) {
      await expect(
        on.exploratoryQa[decision](floorId, finding.id),
      ).rejects.toMatchObject({ code: exploratoryErrorCodes.decided });
    }
    await expect(
      on.exploratoryQa.accept(floorId, "none"),
    ).rejects.toMatchObject({ code: exploratoryErrorCodes.notFound });
  };

  it("makes one an issue with its steps, once (scenario 1), in memory", () =>
    accepts(memoryStores()));

  postgresTest(
    "makes one an issue with its steps, once (scenario 1), in Postgres 18",
    async ({ database }) => {
      await accepts(databaseStores(database.db));
    },
  );

  it("dismisses one, and files nothing", async () => {
    const { on, finding } = await found();
    await on.exploratoryQa.dismiss(floorId, finding.id);
    expect((await latest(on)).findings[0]).toMatchObject({
      state: "dismissed",
      issue: null,
    });
    const client = on.fake.repository("adrianeyre/web-shop");
    expect(await client.listIssues({ state: "all" })).toHaveLength(1);
    expect(on.events.at(-1)).not.toHaveProperty("issue");
  });

  it("finds the issue filed just before a crash, and files no second", async () => {
    const { on, finding } = await found();
    const client = on.fake.repository("adrianeyre/web-shop");
    // Accepted and filed, and AI Office stopped before it was kept.
    await on.stores.explorations.decide(finding.id, {
      state: "accepted",
      at: new Date(),
    });
    const filed = await client.createIssue({
      title: finding.title,
      body: findingMarker(finding.id),
      labels: [],
    });
    await on.exploratoryQa.start();
    expect((await latest(on)).findings[0]?.state).toBe("waiting");
    await on.exploratoryQa.accept(floorId, finding.id);
    expect((await latest(on)).findings[0]?.issue?.number).toBe(filed.number);
    expect(await client.listIssues({ state: "all" })).toHaveLength(2);
  });
});
