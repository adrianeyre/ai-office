import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import type { WebhookComment } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { defaultIntakeSettings, type PipelineStage } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { coderPrompt, type CoderPromptInput } from "../coder/prompt.ts";
import { createCorrections } from "../corrections/corrections.ts";
import { createFloors } from "../floors/floors.ts";
import type { FloorRecord } from "../floors/store.ts";
import { memoryIntakeQueue } from "../intake/intake.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { builtIn } from "../roles/testing.ts";
import { memoryStores } from "../stores.ts";
import type { WorkItem } from "../work/store.ts";
import { routeOwnerComments } from "./handler.ts";
import { ownerComment, sendBacksToTake } from "./instructions.ts";
import { createOwnerComments, type OwnerComments } from "./owner-comments.ts";
import { createOwnerSendBacks, type OwnerSendBacks } from "./send-back.ts";

// Sending work in flight back to the coder (Steering work in flight PRD,
// FR-184 to FR-186; ADR 0022), on the fake GitHub: an Owner Comment at
// each of the five labels in flight returns the issue to `needs-work`
// with the comment for the coder first, as the Owner's; at
// `ready-to-merge`, merged or closed the App replies and nothing moves;
// and a step running on the issue finishes first, never stopped.

const webShop = "adrianeyre/web-shop";
const minute = 60_000;

interface Setup {
  readonly github: FakeGitHub;
  readonly floor: FloorRecord;
  readonly bus: EventBus;
  readonly stores: ReturnType<typeof memoryStores>;
  readonly notices: Notices;
  readonly queue: ReturnType<typeof memoryIntakeQueue>;
  readonly sendBacks: OwnerSendBacks;
  readonly ownerComments: OwnerComments;
  readonly wait: (ms: number) => void;
}

async function setUp(): Promise<Setup> {
  const clock = { now: new Date("2026-12-15T09:00:00.000Z") };
  const now = () => clock.now;
  const github = createFakeGitHub({ now });
  github.installRepository(webShop);
  const stores = memoryStores();
  const bus = createEventBus({ store: memoryEventStore(), now });
  const floor = await createFloors({
    store: stores.floors,
    github,
    events: bus,
  }).add(webShop);
  const notices = createNotices({ store: stores.notices, events: bus });
  const queue = memoryIntakeQueue();
  const sendBacks = createOwnerSendBacks({
    corrections: createCorrections({ store: stores.corrections }),
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events: bus }),
    notices,
    events: bus,
    reviews: stores.reviews,
    queue,
    onError: (error) => {
      throw error;
    },
    now,
  });
  const ownerComments = createOwnerComments({
    github,
    events: bus,
    store: stores.ownerComments,
    settings: () => Promise.resolve(defaultIntakeSettings),
    handler: routeOwnerComments({
      inFlight: sendBacks.inFlight,
      settled: sendBacks.settled,
    }),
    onError: (error) => {
      throw error;
    },
    now,
  });
  return {
    github,
    floor,
    bus,
    stores,
    notices,
    queue,
    sendBacks,
    ownerComments,
    wait(ms) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
}

/** Issue #1, taken into the pipeline at `stage`, with its pull request #2. */
const inPipeline = (setup: Setup, stage: PipelineStage) => {
  const { github, wait } = setup;
  const issue = github.createIssue(webShop, {
    title: "Guest checkout",
    labels: ["ai-office"],
  });
  wait(minute);
  github.setLabel(webShop, issue.number, "needs-work", {
    actor: github.botLogin,
  });
  github.pushCommit(webShop, "ai-office/1-guest-checkout", {
    files: {
      "src/price.ts": "export const price = 1;\nexport const tax = 2;\n",
    },
  });
  if (stage !== "needs-work") {
    github.setLabel(webShop, issue.number, stage, { actor: github.botLogin });
    github.removeLabel(webShop, issue.number, "needs-work", {
      actor: github.botLogin,
    });
  }
  wait(minute);
  return issue;
};

const pullRequest = (setup: Setup) =>
  setup.github.repository(webShop).createPullRequest({
    title: "Guest checkout",
    body: "Closes #1",
    head: "ai-office/1-guest-checkout",
    base: "main",
  });

/** The Owner's inline review comment on `src/price.ts` line 2, as delivered. */
const inlineComment = (
  setup: Setup,
  pull: number,
  body = "@ai-office use the existing formatPrice helper",
): WebhookComment => {
  const review = setup.github.review(webShop, pull, {
    comments: [{ path: "src/price.ts", line: 2, body }],
  });
  const [inline] = review.comments;
  if (inline === undefined) {
    throw new Error("The review has its inline comment.");
  }
  return {
    kind: "review-comment",
    id: inline.id,
    nodeId: inline.nodeId,
    issue: pull,
    onPullRequest: true,
    author: inline.author,
    body: inline.body,
    createdAt: inline.createdAt,
    htmlUrl: inline.htmlUrl,
    path: "src/price.ts",
    line: 2,
  };
};

/** The Owner's comment on issue #1, as delivered. */
const issueComment = (setup: Setup, body: string): WebhookComment => {
  const comment = setup.github.comment(webShop, 1, body);
  return {
    kind: "comment",
    id: comment.id,
    nodeId: comment.nodeId,
    issue: 1,
    onPullRequest: false,
    author: comment.author,
    body: comment.body,
    createdAt: comment.createdAt,
    htmlUrl: comment.htmlUrl,
  };
};

const labelsOf = async (setup: Setup, number: number) =>
  [...(await setup.github.repository(webShop).getIssue(number)).labels].sort();

const commentsOn = async (setup: Setup, number: number) =>
  (await setup.github.repository(webShop).listComments(number))
    .filter(({ author }) => author === setup.github.botLogin)
    .map(({ body }) => body);

const promptInput: CoderPromptInput = {
  floor: {
    name: "Web shop",
    repository: webShop,
    defaultBranch: "main",
    setupCommand: "",
    testCommand: "pnpm test",
  },
  agent: {
    name: "Ada",
    role: "coder",
    aiProvider: "Claude",
    model: "claude-opus-5-5",
    extraInstructions: "",
  },
  role: builtIn("coder"),
  issue: { number: 1, title: "Guest checkout", body: "Guests check out." },
  branch: "ai-office/1-guest-checkout",
};

describe("an Owner Comment on work in flight (FR-184)", () => {
  const stages: PipelineStage[] = [
    "needs-work",
    "needs-review",
    "needs-qa",
    "needs-docs",
    "needs-human",
  ];

  it.each(stages)(
    "at %s, sends the issue back to needs-work, with the comment for the coder first, as the Owner's",
    async (stage) => {
      const setup = await setUp();
      inPipeline(setup, stage);
      const pull = await pullRequest(setup);
      setup.wait(minute);

      expect(
        await setup.ownerComments.received(
          setup.floor,
          inlineComment(setup, pull.number),
        ),
      ).toEqual({ status: "acted", issue: 1, action: "sent_back" });

      // Back at needs-work, the coder's work queued.
      expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
      expect(setup.queue.items).toEqual([
        { floorId: setup.floor.id, issue: 1, stage: "needs-work" },
      ]);
      const [sentBack, ...more] = await setup.stores.reviews.ownerSendBacks(
        setup.floor.id,
        1,
      );
      expect(more).toEqual([]);
      expect(sentBack).toMatchObject({
        source: "comment",
        text: "use the existing formatPrice helper",
        path: "src/price.ts",
        line: 2,
        status: "applied",
        fromStage: stage,
        round: null,
      });

      // The coder's prompt has it first, as a blocking comment from the
      // Owner, on its file and line, ahead of the reviewers' comments.
      const prompt = coderPrompt({
        ...promptInput,
        owner: sendBacksToTake(
          await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
        ).map(ownerComment),
        feedback: {
          round: 1,
          roundCap: 3,
          comments: [
            {
              reviewer: "Grace",
              path: "src/price.ts",
              line: 1,
              body: "Name it unitPrice.",
            },
          ],
          handoff: {
            changed: "Round 1 of 3: Grace requested changes.",
            check: "Fix it.",
            risks: "None.",
          },
        },
      });
      expect(prompt).toContain("## The Owner's comments to act on first");
      expect(prompt).toContain(
        "1. src/price.ts line 2 (the Owner): use the existing formatPrice helper",
      );
      expect(prompt).toContain("It needs no Proof.");
      expect(prompt.indexOf("## The Owner's comments")).toBeLessThan(
        prompt.indexOf("## Review feedback to fix"),
      );
      expect(prompt.indexOf("## The Owner's comments")).toBeGreaterThan(
        prompt.indexOf("</issue>"),
      );

      // The pull request's timeline says the round is the Owner's.
      const [said] = await commentsOn(setup, pull.number);
      expect(said).toContain("**Sent back by the Owner** in AI Office");
      expect(said).toContain(
        "It is the Owner's round: it counts toward no Round Cap.",
      );
      if (stage !== "needs-work") {
        expect(said).toContain(`from \`${stage}\``);
      }
    },
  );

  it("from needs-human, takes the label off the pull request and dismisses the issue's action Notice", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-human");
    const pull = await pullRequest(setup);
    setup.github.setLabel(webShop, pull.number, "needs-human", {
      actor: setup.github.botLogin,
    });
    const notice = await setup.notices.raise({
      kind: "action",
      title: "Round Cap reached: PR #2 (#1) still has blocking comments",
      floorId: setup.floor.id,
      issue: {
        number: 1,
        url: "https://github.com/adrianeyre/web-shop/issues/1",
      },
      pullRequest: {
        number: pull.number,
        url: pull.htmlUrl,
      },
    });
    setup.wait(minute);

    await setup.ownerComments.received(
      setup.floor,
      issueComment(setup, "@ai-office QA is right: show the message"),
    );

    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
    expect(await labelsOf(setup, pull.number)).toEqual([]);
    expect((await setup.notices.get(notice.id)).dismissedAt).not.toBeNull();
    const [sentBack] = await setup.stores.reviews.ownerSendBacks(
      setup.floor.id,
      1,
    );
    expect(sentBack).toMatchObject({
      text: "QA is right: show the message",
      fromStage: "needs-human",
      status: "applied",
    });
    expect(sentBack?.path).toBeUndefined();
    expect(
      coderPrompt({
        ...promptInput,
        owner: sendBacksToTake(sentBack === undefined ? [] : [sentBack]).map(
          ownerComment,
        ),
      }),
    ).toContain("1. From the Owner: QA is right: show the message");
  });

  it("from AI Office, does the same: the issue goes back and the coder has the note (#93's route)", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-human");
    await pullRequest(setup);

    expect(
      await setup.sendBacks.sendBack({
        floorId: setup.floor.id,
        issue: 1,
        instruction: { text: "The empty basket must show the message." },
        source: "ai-office",
      }),
    ).toEqual({ status: "sent_back", from: "needs-human", when: "now" });
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
    expect(
      await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
    ).toMatchObject([{ source: "ai-office", status: "applied" }]);
    // It is a Correction (Learning from corrections PRD, FR-221).
    expect(await setup.stores.corrections.list(setup.floor.id)).toMatchObject([
      {
        source: "send_back",
        author: "owner",
        issue: 1,
        path: null,
        text: "The empty basket must show the message.",
        createdAt: expect.any(Date) as Date,
      },
    ]);
  });

  it("from AI Office, posts the note on the pull request headed as the Owner's, which the Owner Comment reader never acts on (FR-189)", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-human");
    const pull = await pullRequest(setup);
    setup.github.setLabel(webShop, pull.number, "needs-human", {
      actor: setup.github.botLogin,
    });
    const notice = await setup.notices.raise({
      kind: "action",
      title: "Review Loop conflict between Roles: QA failed PR #2 (#1)",
      floorId: setup.floor.id,
      issue: {
        number: 1,
        url: "https://github.com/adrianeyre/web-shop/issues/1",
      },
      pullRequest: { number: pull.number, url: pull.htmlUrl },
    });
    setup.wait(minute);

    expect(
      await setup.sendBacks.sendBack({
        floorId: setup.floor.id,
        issue: 1,
        instruction: {
          text: "QA is right, the empty-basket case must show the message.\n@ai-office and keep the tests",
        },
        source: "ai-office",
        onlyFrom: ["needs-human"],
      }),
    ).toEqual({ status: "sent_back", from: "needs-human", when: "now" });

    // One comment: the note, headed, then what the send-back does.
    const said = await commentsOn(setup, pull.number);
    expect(said).toHaveLength(1);
    expect(said[0]).toBe(
      [
        "From the Owner, via AI Office:",
        "",
        "> QA is right, the empty-basket case must show the message.",
        "> @ai-office and keep the tests",
        "",
        "**Sent back by the Owner** in AI Office, from `needs-human`.",
        "",
        "The coder's next round takes the Owner's comment first, as blocking, ahead of the reviewers', needing no Proof. It is the Owner's round: it counts toward no Round Cap.",
      ].join("\n"),
    );
    expect(await labelsOf(setup, pull.number)).toEqual([]);
    expect((await setup.notices.get(notice.id)).dismissedAt).not.toBeNull();
    expect(setup.queue.items).toMatchObject([
      { floorId: setup.floor.id, issue: 1, stage: "needs-work" },
    ]);

    // Read by the Owner Comment reader, by delivery and by poll, it does
    // nothing more: the App wrote it, and it carries the heading.
    const [posted] = (
      await setup.github.repository(webShop).listComments(pull.number)
    ).filter(({ author }) => author === setup.github.botLogin);
    if (posted === undefined) {
      throw new Error("The App posted the note.");
    }
    expect(
      await setup.ownerComments.received(setup.floor, {
        kind: "comment",
        id: posted.id,
        nodeId: posted.nodeId,
        issue: pull.number,
        onPullRequest: true,
        author: posted.author,
        body: posted.body,
        createdAt: posted.createdAt,
        htmlUrl: posted.htmlUrl,
      }),
    ).toMatchObject({ status: "ignored" });
    setup.wait(minute);
    expect((await setup.ownerComments.poll(setup.floor)).acted).toEqual([]);
    expect(
      await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
    ).toHaveLength(1);
  });

  it.each<PipelineStage>([
    "needs-work",
    "needs-review",
    "needs-qa",
    "needs-docs",
  ])(
    "from AI Office, only from needs-human: at %s nothing is sent back",
    async (stage) => {
      const setup = await setUp();
      inPipeline(setup, stage);
      const pull = await pullRequest(setup);
      expect(
        await setup.sendBacks.sendBack({
          floorId: setup.floor.id,
          issue: 1,
          instruction: { text: "Show the message." },
          source: "ai-office",
          onlyFrom: ["needs-human"],
        }),
      ).toEqual({ status: "not_at_stage", stage });
      expect(await labelsOf(setup, 1)).toEqual(["ai-office", stage]);
      expect(await commentsOn(setup, pull.number)).toEqual([]);
      expect(
        await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
      ).toEqual([]);
    },
  );

  it("with nothing asked after @ai-office, sends nothing back", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-review");
    await setup.ownerComments.received(
      setup.floor,
      issueComment(setup, "@ai-office"),
    );
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-review"]);
    expect(setup.queue.items).toEqual([]);
  });
});

describe("an Owner Comment with nothing to send back (FR-186)", () => {
  it("at ready-to-merge, replies and moves nothing", async () => {
    const setup = await setUp();
    inPipeline(setup, "ready-to-merge");
    await setup.ownerComments.received(
      setup.floor,
      issueComment(setup, "@ai-office use GBP"),
    );
    expect(await commentsOn(setup, 1)).toEqual([
      "Nothing to send back: #1 is ready to merge",
    ]);
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
    expect(setup.queue.items).toEqual([]);
    expect(
      await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
    ).toEqual([]);
  });

  it("written on the pull request, replies there, naming the pull request (§5 scenario 4)", async () => {
    for (const inline of [false, true]) {
      const setup = await setUp();
      inPipeline(setup, "ready-to-merge");
      const pull = await pullRequest(setup);
      // The pull request's number is not its issue's.
      expect(pull.number).toBe(2);
      setup.wait(minute);
      // An inline review comment, or one in its conversation.
      const comment = (): WebhookComment => {
        if (inline) {
          return inlineComment(setup, pull.number, "@ai-office use GBP");
        }
        const written = setup.github.comment(
          webShop,
          pull.number,
          "@ai-office use GBP",
        );
        return {
          kind: "comment",
          id: written.id,
          nodeId: written.nodeId,
          issue: pull.number,
          onPullRequest: true,
          author: written.author,
          body: written.body,
          createdAt: written.createdAt,
          htmlUrl: written.htmlUrl,
        };
      };
      await setup.ownerComments.received(setup.floor, comment());
      expect(await commentsOn(setup, pull.number)).toEqual([
        "Nothing to send back: #2 is ready to merge",
      ]);
      expect(await commentsOn(setup, 1)).toEqual([]);
      expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
      expect(setup.queue.items).toEqual([]);
      expect(
        await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
      ).toEqual([]);
    }
  });

  it("merged, or closed, replies and moves nothing", async () => {
    for (const merged of [true, false]) {
      const setup = await setUp();
      inPipeline(setup, "ready-to-merge");
      await setup.github.repository(webShop).closeIssue(1);
      if (merged) {
        await setup.bus.publish({
          type: "pull_request.merged",
          version: 1,
          floorId: setup.floor.id,
          issue: 1,
          pullRequest: 2,
          url: "https://github.com/adrianeyre/web-shop/pull/2",
          sha: "a".repeat(40),
          by: "app",
        });
      }
      await setup.ownerComments.received(
        setup.floor,
        issueComment(setup, "@ai-office use GBP"),
      );
      expect(await commentsOn(setup, 1)).toEqual([
        `Nothing to send back: #1 is ${merged ? "merged" : "closed"}`,
      ]);
      expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
      expect(setup.queue.items).toEqual([]);
    }
  });
});

describe("work running on the issue (FR-184)", () => {
  const work = (stage: PipelineStage, id: number): WorkItem => ({
    id,
    floorId: "web-shop",
    issue: 1,
    stage,
    agentId: null,
    priority: "normal",
    status: "running",
    createdAt: new Date(),
    startedAt: new Date(),
    finishedAt: null,
  });

  it("finishes its current step first: never stopped, and the issue moves once it ends, after the step's own move", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-review");
    await pullRequest(setup);
    const pipeline = createPipeline({
      github: setup.github,
      events: setup.bus,
    });
    let finish: () => void = () => undefined;
    const ran: string[] = [];
    let signalOf: AbortSignal | undefined;
    const execute = setup.sendBacks.around(async (item, signal) => {
      ran.push(item.stage);
      if (item.stage === "needs-review") {
        signalOf = signal;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        // The review approves, moving it on to QA, and queues QA's work.
        await pipeline.move(setup.floor, 1, "needs-qa");
      }
      return "finished";
    });

    const review = execute(
      work("needs-review", 1),
      new AbortController().signal,
    );
    await new Promise((resolve) => setImmediate(resolve));
    setup.wait(minute);
    expect(
      await setup.ownerComments.received(
        setup.floor,
        issueComment(setup, "@ai-office keep the old price format"),
      ),
    ).toMatchObject({ action: "sent_back" });

    // The step runs on: the issue waits where it is, the send-back pending.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-review"]);
    expect(
      await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
    ).toMatchObject([{ status: "pending" }]);
    expect(setup.queue.items).toEqual([]);
    // QA's work, which the step queued, would only be undone: it ends at once.
    expect(
      await execute(work("needs-qa", 2), new AbortController().signal),
    ).toBe("finished");
    expect(ran).toEqual(["needs-review"]);

    finish();
    expect(await review).toBe("finished");
    expect(signalOf?.aborted).toBe(false);
    // Moved once the step ended, after its own move to QA.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
    expect(
      await setup.stores.reviews.ownerSendBacks(setup.floor.id, 1),
    ).toMatchObject([{ status: "applied", fromStage: "needs-qa" }]);
    expect(setup.queue.items).toEqual([
      { floorId: setup.floor.id, issue: 1, stage: "needs-work" },
    ]);
    const moves = (await setup.bus.eventsAfter(0)).flatMap(({ event }) =>
      event.type === "issue.label_changed" && event.to?.startsWith("needs-")
        ? [`${event.from ?? "-"}→${event.to}`]
        : [],
    );
    expect(moves.slice(-2)).toEqual([
      "needs-review→needs-qa",
      "needs-qa→needs-work",
    ]);
  });

  it("applies a send-back a restart left pending before the issue's next step", async () => {
    const setup = await setUp();
    inPipeline(setup, "needs-qa");
    await setup.stores.reviews.addOwnerSendBack({
      floorId: setup.floor.id,
      issue: 1,
      source: "comment",
      text: "keep the old price format",
      createdAt: new Date(),
    });
    const ran: PipelineStage[] = [];
    const execute = setup.sendBacks.around((item) => {
      ran.push(item.stage);
      return Promise.resolve("finished");
    });
    await execute(work("needs-qa", 3), new AbortController().signal);
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
    expect(ran).toEqual(["needs-qa"]);
    expect(setup.queue.items).toEqual([
      { floorId: setup.floor.id, issue: 1, stage: "needs-work" },
    ]);
  });
});
