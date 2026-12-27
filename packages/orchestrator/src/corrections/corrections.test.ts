import { postgresTest } from "@ai-office/db/testing";
import type { ComparedFile, WebhookComment } from "@ai-office/github";
import { correctionScore, maxCorrectionLength } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { VerdictRecord } from "../review/store.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  approve,
  repository,
  requestChanges,
  scenario,
  type Scenario,
} from "../work/scenario.ts";
import {
  correctionText,
  createCorrections,
  fixedComments,
} from "./corrections.ts";
import type { NewCorrection } from "./store.ts";

// What is and is not a Correction (Learning from corrections PRD, FR-221,
// FR-222), and how a group of them scores (FR-224). A send-back from AI
// Office and an Owner Comment are in `../owner-comments/send-back.test.ts`,
// a request for changes to a Plan in `../batches/batches.test.ts`.

const anthropicKey = "sk-ant-api03-pastedintocomment-Qw3Er4Ty5Ui6Op7As8Df9";
const at = new Date("2026-12-21T09:00:00.000Z");

const correction = (changes: Partial<NewCorrection> = {}): NewCorrection => ({
  floorId: "web-shop",
  issue: 12,
  source: "review_comment",
  sourceKey: "review:2:1:grace:0",
  path: "src/price.ts",
  text: "Use the existing formatPrice helper.",
  createdAt: at,
  ...changes,
});

describe("a Correction's text", () => {
  it("is kept redacted", () => {
    expect(correctionText("  Use formatPrice.  ")).toBe("Use formatPrice.");
    expect(
      correctionText(`Never commit ${anthropicKey} again, read the variable.`),
    ).toBe("Never commit [REDACTED] again, read the variable.");
  });

  it("is not kept when it is only a credential, or empty", () => {
    expect(correctionText(anthropicKey)).toBeUndefined();
    expect(correctionText(`"${anthropicKey}"`)).toBeUndefined();
    expect(correctionText("  \n ")).toBeUndefined();
  });

  it("is cut to length", () => {
    expect(correctionText("Shorter names. ".repeat(1000))).toHaveLength(
      maxCorrectionLength,
    );
  });
});

describe("a group's score", () => {
  const by = (author: "owner" | "reviewer", ...issues: number[]) =>
    issues.map((issue) => ({ issue, author }));

  it.each([
    ["three issues a reviewer corrected", by("reviewer", 1, 2, 3), 3, 3, true],
    ["two the Owner did", by("owner", 1, 2), 2, 4, true],
    ["one each", [...by("owner", 1), ...by("reviewer", 2)], 2, 3, true],
    ["two a reviewer did", by("reviewer", 1, 2), 2, 2, false],
    [
      "one issue, however many times",
      [...by("owner", 1, 1, 1), ...by("reviewer", 1, 1)],
      1,
      2,
      false,
    ],
    [
      "an issue both corrected, counted once as the Owner's",
      [...by("reviewer", 1, 1), ...by("owner", 1), ...by("reviewer", 2)],
      2,
      3,
      true,
    ],
    ["none", [], 0, 0, false],
  ])("%s", (_name, group, issues, score, repeats) => {
    expect(correctionScore(group)).toEqual({ issues, score, repeats });
  });
});

describe("a reviewer's blocking comment the coder fixed", () => {
  const verdict = (
    agentId: string,
    round: number,
    comments: VerdictRecord["verdict"]["comments"],
  ): VerdictRecord => ({
    floorId: "web-shop",
    issue: 12,
    pullRequest: 2,
    round,
    agentId,
    headSha: String(round).repeat(40),
    verdict: {
      verdict: comments.some(({ severity }) => severity === "blocking")
        ? "changes_requested"
        : "approve",
      summary: "…",
      comments,
    },
    reviewUrl: "https://github.com/adrianeyre/web-shop/pull/2",
    createdAt: at,
  });
  const file = (path: string, patch: string | null): ComparedFile => ({
    path,
    status: "modified",
    additions: 1,
    deletions: 1,
    patch,
  });
  const helper = {
    severity: "blocking" as const,
    path: "src/price.ts",
    line: 40,
    body: "Use the existing formatPrice helper.",
  };
  const near = file("src/price.ts", "@@ -38,5 +38,5 @@ x\n-a\n+b");
  const fixed = (input: {
    before?: VerdictRecord["verdict"]["comments"];
    after?: VerdictRecord["verdict"]["comments"];
    changed?: ComparedFile[];
    again?: string;
  }) =>
    fixedComments({
      previous: [verdict("grace", 1, input.before ?? [helper])],
      current: [verdict(input.again ?? "grace", 2, input.after ?? [])],
      changed: input.changed ?? [near],
    }).map(({ body }) => body);

  it("is one, when the reviewer does not repeat it and the coder changed the code there", () => {
    expect(fixed({})).toEqual([helper.body]);
    // A change GitHub gives no lines of counts for its whole file.
    expect(fixed({ changed: [file("src/price.ts", null)] })).toEqual([
      helper.body,
    ]);
  });

  it("is none when it is repeated, was a nit, or was Unproven", () => {
    expect(fixed({ after: [{ ...helper, line: 44 }] })).toEqual([]);
    expect(fixed({ after: [{ ...helper, severity: "nit" }] })).toEqual([]);
    expect(fixed({ before: [{ ...helper, severity: "nit" }] })).toEqual([]);
    expect(
      fixed({
        before: [{ ...helper, severity: "nit", unproven: "did_not_hold" }],
      }),
    ).toEqual([]);
  });

  it("is none when the reviewer withdrew it: nothing there changed", () => {
    expect(fixed({ changed: [] })).toEqual([]);
    expect(fixed({ changed: [file("src/other.ts", "@@ -40 +40 @@")] })).toEqual(
      [],
    );
    expect(
      fixed({ changed: [file("src/price.ts", "@@ -400,3 +400,3 @@")] }),
    ).toEqual([]);
  });

  it("is none when that reviewer has not reviewed again", () => {
    expect(fixed({ again: "quinta" })).toEqual([]);
  });
});

async function floorIn(stores: OfficeStores): Promise<void> {
  const { createFloors } = await import("../floors/floors.ts");
  const { createFakeGitHub } = await import("@ai-office/github/testing");
  const { createEventBus, memoryEventStore } =
    await import("@ai-office/events");
  const github = createFakeGitHub();
  github.installRepository(repository);
  await createFloors({
    store: stores.floors,
    github,
    events: createEventBus({ store: memoryEventStore() }),
  }).add(repository);
}

const storeCase = async (stores: OfficeStores): Promise<void> => {
  await floorIn(stores);
  const store = stores.corrections;
  const corrections = createCorrections({
    store,
    onError: (error) => {
      throw error;
    },
  });
  await corrections.record(correction());
  // The same one again: kept once.
  await corrections.record(correction({ text: "Seen by the poll." }));
  await corrections.record(
    correction({ sourceKey: "send-back:1", text: anthropicKey }),
  );
  await corrections.record(
    correction({
      sourceKey: "send-back:2",
      source: "send_back",
      issue: 19,
      path: null,
      createdAt: new Date(at.getTime() + 1000),
    }),
  );
  const [first, second] = await store.list("web-shop");
  expect([first, second]).toMatchObject([
    { ...correction(), author: "reviewer" },
    { issue: 19, author: "owner", source: "send_back", path: null },
  ]);
  expect(await store.list("web-shop")).toHaveLength(2);

  // One a proposal cites is no longer uncited.
  const proposal = await stores.guidelineProposals.propose({
    floorId: "web-shop",
    name: "prices",
    contentHash: "a".repeat(64),
    content: "Use formatPrice.\n",
    agentId: "tony",
    issue: 12,
    createdAt: at,
  });
  const id = proposal?.id ?? 0;
  await store.cite(id, [first?.id ?? 0]);
  await store.cite(id, [first?.id ?? 0]);
  expect(await store.uncited("web-shop")).toEqual([second]);
  expect([...(await store.citedBy([id, 99]))]).toEqual([
    [id, [first]],
    [99, []],
  ]);

  // Its runs, and when the next comes round.
  const run = await store.startRun("web-shop", at);
  expect(run).toMatchObject({ outcome: "running", finishedAt: null });
  const end = {
    outcome: "finished",
    reason: "",
    proposals: 1,
    lastCorrectionId: second?.id ?? null,
    tokens: 1200,
  } as const;
  await store.endRun(run.id, end, at);
  expect(await store.runs("web-shop", 5)).toEqual([
    { id: run.id, floorId: "web-shop", startedAt: at, finishedAt: at, ...end },
  ]);
  expect(await store.nextRun("web-shop")).toBeUndefined();
  await store.setNextRun("web-shop", at);
  await store.setNextRun("web-shop", new Date(at.getTime() + 1));
  expect(await store.nextRun("web-shop")).toEqual(new Date(at.getTime() + 1));
  await store.setNextRun("web-shop", undefined);
  expect(await store.nextRun("web-shop")).toBeUndefined();

  // Deleted by age, and what cites them with them.
  expect(await store.deleteBefore(new Date(at.getTime() + 1))).toBe(1);
  expect(await store.list("web-shop")).toEqual([second]);
  expect((await store.citedBy([id])).get(id)).toEqual([]);
};

describe("Corrections", () => {
  it("are kept once each, with what cites them, in memory", () =>
    storeCase(memoryStores()));
  postgresTest(
    "are kept once each, with what cites them, in Postgres 18",
    ({ database }) => storeCase(databaseStores(database.db)),
  );
});

describe("Corrections, through the Review Loop", () => {
  let current: Scenario | undefined;
  afterEach(async () => {
    await current?.close();
    current = undefined;
  });

  it("records a blocking comment once the coder fixed it, and an Owner Comment once, though the webhook and the poll both bring it", async () => {
    const s = await scenario({ roundCap: 5 });
    current = s;
    const blocking = "Use the existing formatPrice helper.";
    s.model.answer(s.grace.id, requestChanges(blocking), approve(), approve());
    s.model.answer(s.quinta.id, approve(), approve(), approve());
    let written = false;
    s.onStep(async (work) => {
      if (work.stage !== "needs-review" || written) {
        return;
      }
      written = true;
      const floor = await s.stores.floors.get("web-shop");
      const [inline] = s.fake.review(repository, 2, {
        comments: [
          {
            path: "src/basket.ts",
            line: 1,
            body: "@ai-office write it in British spelling",
          },
        ],
      }).comments;
      if (floor === undefined || inline === undefined) {
        throw new Error("The scenario has its Floor, and the review.");
      }
      const comment: WebhookComment = {
        kind: "review-comment",
        id: inline.id,
        nodeId: inline.nodeId,
        issue: 2,
        onPullRequest: true,
        author: inline.author,
        body: inline.body,
        createdAt: inline.createdAt,
        htmlUrl: inline.htmlUrl,
        path: "src/basket.ts",
        line: 1,
      };
      await s.ownerComments.received(floor, comment);
      await s.ownerComments.received(floor, comment);
      await s.ownerComments.poll(floor);
    });
    await s.run();

    expect(await s.stores.corrections.list("web-shop")).toMatchObject([
      {
        source: "owner_comment",
        author: "owner",
        issue: 1,
        path: "src/basket.ts",
        text: "write it in British spelling",
      },
      {
        source: "review_comment",
        author: "reviewer",
        issue: 1,
        path: "src/basket.ts",
        text: blocking,
      },
    ]);
    expect(await s.stores.corrections.list("web-shop")).toHaveLength(2);
  });
});
