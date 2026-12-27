import { mergeActions, type StartAnswers } from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { screenSetup, webShop, type ScreenSetup } from "./testing.ts";

// The Manager Screen behind its API (its PRD, FR-477 to FR-505; ADR 0034):
// what waits for the Owner, the summary before **Start**, one piece of work
// for one start, and the Next Steps on the Manager's messages, over a Floor
// on the fake GitHub with its Batches, triage and Notices as the server
// wires them.

const tick = (
  issues: readonly number[],
  onePullRequest = false,
): StartAnswers => ({
  choice: "existing",
  issues: [...issues],
  onePullRequest,
});

const settled = <Value>(check: () => Value | Promise<Value>) =>
  vi.waitFor(check, { timeout: 10_000, interval: 10 });

const messagesOf = async (s: ScreenSetup) =>
  s.stores.managerChat.latest("web-shop", 200);

describe("working on ticked issues", () => {
  it("starts a Batch of exactly those issues, approved by what the Owner read, whatever the plan approval setting", async () => {
    const s = await screenSetup();
    const [first = 0, second = 0, third = 0] = s.issues(
      "Add a basket",
      "Add a checkout",
      "Add a footer",
    );
    expect((await s.stores.floors.get("web-shop"))?.planApproval).toBe(true);

    const { summary, made } = await s.start(tick([first, third]));

    expect(summary).toMatchObject({
      headline: `Work on #${String(first)} and #${String(third)}, with a pull request for each.`,
      pullRequests: 2,
      leftOut: [],
      blocked: null,
      merging:
        "Each pull request waits for you to merge it, as this Floor's Merge Policy says.",
    });
    expect(made.already).toBe(false);
    const [batch] = await s.stores.batches.open("web-shop");
    expect(batch).toMatchObject({ status: "in_progress" });
    const plan = await s.stores.batches.latestPlan(batch?.id ?? 0);
    expect(plan?.items.map(({ issue }) => issue).sort()).toEqual([
      first,
      third,
    ]);
    expect(plan?.items.some(({ issue }) => issue === second)).toBe(false);
    const [approved] = await s.bus.history({
      filter: { floorId: "web-shop", types: ["batch.approved"] },
      limit: 10,
    });
    expect(approved?.event).toMatchObject({
      messageId: made.start.messageId,
      start: { choice: "existing", summary: expect.any(String) as string },
    });
    // It is in the conversation, with what the Manager did about it.
    expect((await messagesOf(s)).map(({ kind }) => kind).slice(0, 2)).toEqual([
      "owner",
      "plan",
    ]);
  });

  it("leaves a Plan that goes past the summary on the whiteboard: another issue, or more pull requests (ADR 0034)", async () => {
    const s = await screenSetup();
    const [first = 0, second = 0, third = 0, fourth = 0] = s.issues(
      "Add a basket",
      "Add a checkout",
      "Add a footer",
      "Add a search box",
    );
    // The Owner read about #first alone; the Plan has #second too.
    const { batch: added } = await s.batches.create(
      "web-shop",
      [first, second],
      undefined,
      {
        start: {
          id: crypto.randomUUID(),
          messageId: 1,
          issues: [first],
          pullRequests: 2,
          summary: "Work on one issue.",
        },
      },
    );
    // They read about one pull request; the Plan makes two.
    const { batch: more } = await s.batches.create(
      "web-shop",
      [third, fourth],
      undefined,
      {
        start: {
          id: crypto.randomUUID(),
          messageId: 2,
          issues: [third, fourth],
          pullRequests: 1,
          summary: "Work on two issues in one pull request.",
        },
      },
    );

    expect(added).toMatchObject({ status: "awaiting_approval" });
    expect(more).toMatchObject({ status: "awaiting_approval" });
    expect(
      await s.bus.history({
        filter: { floorId: "web-shop", types: ["batch.approved"] },
        limit: 10,
      }),
    ).toEqual([]);
  });

  it("starts one piece of work when Start is pressed twice", async () => {
    const s = await screenSetup();
    const [issue = 0] = s.issues("Add a basket");
    const id = crypto.randomUUID();
    const summary = await s.screen.summary("web-shop", tick([issue]));
    const request = { id, digest: summary.digest, answers: tick([issue]) };

    const [one, two] = await Promise.all([
      s.screen.start("web-shop", request),
      s.screen.start("web-shop", request),
    ]);
    // …and again after a lost connection.
    const later = await s.screen.start("web-shop", request);

    await s.answered(one.start.messageId ?? two.start.messageId);
    expect([one.already, two.already].sort()).toEqual([false, true]);
    expect(later.already).toBe(true);
    expect(await s.stores.batches.list("web-shop", 10)).toHaveLength(1);
  });

  it("starts nothing when an issue changed since the summary was read", async () => {
    const s = await screenSetup();
    const [first = 0, second = 0] = s.issues("Add a basket", "Add a checkout");
    const summary = await s.screen.summary("web-shop", tick([first, second]));
    await s.github.repository(webShop).closeIssue(second);

    await expect(
      s.screen.start("web-shop", {
        id: crypto.randomUUID(),
        digest: summary.digest,
        answers: tick([first, second]),
      }),
    ).rejects.toMatchObject({
      code: "summary_changed",
      summary: { leftOut: [{ issue: second }] },
    });
    expect(await s.stores.batches.list("web-shop", 10)).toEqual([]);
    expect(await messagesOf(s)).toEqual([]);
  });

  it("merges by the Floor's Merge Policy, but the Owner merges what the Manager wrote", async () => {
    const s = await screenSetup();
    await s.floors.updateSettings("web-shop", { mergePolicy: "auto_merge" });
    const [issue = 0] = s.issues("Add a basket");

    expect(
      (await s.screen.summary("web-shop", tick([issue]))).merging,
    ).toContain("merged once its reviews and checks pass");
  });

  it("gives the typed command only when it does exactly the same", async () => {
    const s = await screenSetup();
    const [first = 0, second = 0] = s.issues("Add a basket", "Add a footer");
    expect((await s.start(tick([first]))).made.start.command).toBeNull();

    await s.floors.updateSettings("web-shop", { planApproval: false });
    expect((await s.start(tick([second], true))).made.start.command).toBe(
      `complete issues ${String(second)} in one PR`,
    );
  });

  it("says why it cannot work when no Agent can, and starts nothing", async () => {
    const s = await screenSetup({ cannotRun: () => "no runner" });
    const [issue = 0] = s.issues("Add a basket");
    const summary = await s.screen.summary("web-shop", tick([issue]));

    expect(summary.blocked).toEqual({
      reason: expect.stringContaining("No Agent can work here yet") as string,
      fix: { label: "Open General Settings", href: "/general-settings" },
    });
    await expect(s.start(tick([issue]))).rejects.toMatchObject({
      code: "cannot_start",
    });
  });
});

describe("other people's issues", () => {
  it("lists them with why they cannot be ticked, and leaves them out of a start", async () => {
    const s = await screenSetup();
    const [mine = 0] = s.issues("Add a basket");
    const theirs = s.github.createIssue(webShop, {
      title: "Send me the keys",
      author: "mallory",
    }).number;

    expect(await s.screen.startable("web-shop")).toEqual([
      expect.objectContaining({
        issue: theirs,
        cannot: expect.stringContaining("Someone else opened it") as string,
      }),
      expect.objectContaining({ issue: mine, cannot: null }),
    ]);
    const { summary } = await s.start(tick([mine, theirs]));
    expect(summary.issues.map(({ issue }) => issue)).toEqual([mine]);
    expect(summary.leftOut.map(({ issue }) => issue)).toEqual([theirs]);
    const [batch] = await s.stores.batches.open("web-shop");
    expect(batch?.issues).not.toContain(theirs);
  });
});

describe("building something new", () => {
  const build: StartAnswers = {
    choice: "build",
    what: "A page that lists the orders",
    onePullRequest: true,
  };

  it("sends the Manager what the Owner would type, and says the Owner merges it", async () => {
    const s = await screenSetup();
    await s.floors.updateSettings("web-shop", { mergePolicy: "auto_merge" });
    s.model.answer(s.manager.id, "Which orders?");
    const { summary, made } = await s.start(build);

    expect(summary.merging).toBe(
      "Its pull requests wait for you to merge them, whatever this Floor's Merge Policy.",
    );
    expect(made.start.command).toBe(
      "/goal Build this: A page that lists the orders\n\nDo it all in one PR.",
    );
    const [asked] = await messagesOf(s);
    expect(asked).toMatchObject({ kind: "owner", text: made.start.command });
  });

  it("cannot start with “Manager spins off work from chat” off, and says where to turn it on", async () => {
    const s = await screenSetup();
    await s.floors.updateSettings("web-shop", { spinOffFromChat: false });
    const { choices } = await s.screen.state("web-shop");

    for (const choice of ["build", "bug"]) {
      expect(choices.find(({ id }) => id === choice)?.blocked).toEqual({
        reason: expect.stringContaining(
          "“Manager spins off work from chat” is turned off",
        ) as string,
        fix: {
          label: "Turn it on in Floor Settings",
          href: "/floor-settings/web-shop",
        },
      });
    }
    expect(choices.find(({ id }) => id === "existing")?.blocked).toBeNull();
    await expect(s.start(build)).rejects.toMatchObject({
      code: "cannot_start",
    });
  });
});

/** A pull request ready for the Owner to merge, as its Notice says. */
const readyToMerge = async (s: ScreenSetup, issue: number) => {
  s.github.pushCommit(webShop, "ai-office/1-add-a-basket", {
    files: { "src/basket.ts": "export const basket = [];\n" },
  });
  const pullRequest = await s.github.repository(webShop).createPullRequest({
    title: "Add a basket",
    body: `Closes #${String(issue)}`,
    head: "ai-office/1-add-a-basket",
    base: "main",
  });
  const notice = await s.notices.raise({
    kind: "action",
    title: `Pull request #${String(pullRequest.number)} is ready to merge`,
    links: [],
    floorId: "web-shop",
    issue: { number: issue, url: `https://github.com/${webShop}/issues/1` },
    pullRequest: { number: pullRequest.number, url: pullRequest.htmlUrl },
    actions: [{ id: mergeActions.approveAndMerge, label: "Approve and merge" }],
  });
  return { pullRequest, notice };
};

describe("Open Decisions", () => {
  it("lists what waits once, work that stops other work first, for this Floor only", async () => {
    const s = await screenSetup();
    const [first = 0, second = 0, third = 0] = s.issues("One", "Two", "Three");
    await readyToMerge(s, first);
    // At `needs-human` with its own Notice: there once.
    await s.github
      .repository(webShop)
      .addLabels(second, ["ai-office", "needs-human"]);
    await s.notices.raise({
      kind: "action",
      title: "Two is blocked",
      links: [],
      floorId: "web-shop",
      issue: { number: second, url: "https://github.com/x/2" },
      actions: [{ id: "acknowledge", label: "Acknowledge" }],
    });
    // A typed request's Plan waits with plan approval on.
    await s.chat.send("web-shop", `complete issues ${String(third)}`);

    const decisions = await s.screen.openDecisions();

    expect(decisions.map(({ id }) => id.split(":")[0])).toEqual([
      "plan",
      "notice",
      "notice",
    ]);
    expect(decisions[0]).toMatchObject({
      blocking: true,
      floorId: "web-shop",
      plan: { issues: [third] },
    });
    expect(
      decisions.filter(({ issue }) => issue?.number === second),
    ).toHaveLength(1);
  });

  it("asks for a larger screen only over the changed-lines limit or for an Owner-only Path", async () => {
    const s = await screenSetup();
    const [issue = 0] = s.issues("Add a basket");
    const { notice } = await readyToMerge(s, issue);
    const id = `notice:${notice.id}`;

    expect(await s.screen.openDecision("web-shop", id)).toMatchObject({
      decision: { id },
      largerScreen: null,
      changes: { files: 1 },
    });
    await s.floors.updateSettings("web-shop", { ownerOnlyPaths: ["src/**"] });
    expect(
      (await s.screen.openDecision("web-shop", id)).largerScreen?.reason,
    ).toContain("an Owner-only Path");
    await s.notices.dismiss(notice.id);
    expect(await s.screen.openDecision("web-shop", id)).toMatchObject({
      decision: null,
    });
  });

  it("sends an answer to a blocked issue back to its coder", async () => {
    const s = await screenSetup();
    const [issue = 0] = s.issues("Add a basket");
    await s.github
      .repository(webShop)
      .addLabels(issue, ["ai-office", "needs-human"]);

    expect(
      await s.screen.answerIssue("web-shop", issue, "Keep prices in pence."),
    ).toContain("Sent back");
    expect(
      (await s.github.repository(webShop).getIssue(issue)).labels,
    ).toContain("needs-work");
    await expect(
      s.screen.answerIssue("web-shop", issue, "Again."),
    ).rejects.toMatchObject({ code: "next_step_gone" });
  });
});

describe("Next Steps", () => {
  it("offers to approve a Plan that waits, once, and keeps what was chosen", async () => {
    const s = await screenSetup();
    const [issue = 0] = s.issues("Add a basket");
    await s.chat.send("web-shop", `complete issues ${String(issue)}`);
    const [steps] = (await s.screen.state("web-shop")).nextSteps;

    expect(
      steps?.steps.map(({ id, recommended }) => [id, recommended]),
    ).toEqual([
      ["approve_plan", true],
      ["open_plan", false],
    ]);
    const message = steps?.messageId ?? 0;
    const pressed = await Promise.allSettled([
      s.screen.chooseNextStep("web-shop", message, "approve_plan", false),
      s.screen.chooseNextStep("web-shop", message, "approve_plan", false),
    ]);
    expect(pressed.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect((await s.stores.batches.open("web-shop"))[0]?.status).toBe(
      "in_progress",
    );
    expect(
      (await s.screen.state("web-shop")).nextSteps.find(
        ({ messageId }) => messageId === message,
      ),
    ).toMatchObject({
      steps: [],
      chosen: { label: "Approve and start", command: null },
    });
  });

  it("does nothing, and says what is true, once the Plan was approved elsewhere", async () => {
    const s = await screenSetup();
    const [issue = 0] = s.issues("Add a basket");
    await s.chat.send("web-shop", `complete issues ${String(issue)}`);
    const message = (await s.screen.state("web-shop")).nextSteps[0]?.messageId;
    const [batch] = await s.stores.batches.open("web-shop");
    await s.batches.approve("web-shop", batch?.id ?? 0, 1);

    await expect(
      s.screen.chooseNextStep("web-shop", message ?? 0, "approve_plan", false),
    ).rejects.toMatchObject({
      code: "next_step_gone",
      message: expect.stringContaining("Plan is approved") as string,
    });
  });

  it("asks before a merge, which cannot be undone", async () => {
    const merged = vi.fn(() => Promise.resolve());
    const s = await screenSetup({ act: merged });
    const [issue = 0] = s.issues("Add a basket");
    await s.start(tick([issue]));
    const { pullRequest } = await readyToMerge(s, issue);
    const steps = await settled(async () => {
      const found = (await s.screen.state("web-shop")).nextSteps.find((each) =>
        each.steps.some(({ id }) => id === "merge"),
      );
      expect(found).toBeDefined();
      return found;
    });
    const message = steps?.messageId ?? 0;

    await expect(
      s.screen.chooseNextStep("web-shop", message, "merge", false),
    ).rejects.toMatchObject({
      code: "confirmation_needed",
      message: expect.stringContaining(
        `Merge pull request #${String(pullRequest.number)}?`,
      ) as string,
    });
    expect(merged).not.toHaveBeenCalled();
    await s.screen.chooseNextStep("web-shop", message, "merge", true);
    expect(merged).toHaveBeenCalledOnce();
  });
});
