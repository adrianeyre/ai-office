import type { WebhookComment } from "@ai-office/github";
import { afterEach, describe, expect, it } from "vitest";

import type { WorkItem } from "../work/store.ts";
import {
  approve,
  labelsOf,
  ofType,
  repository,
  requestChanges,
  scenario,
  type Scenario,
} from "../work/scenario.ts";

// Steering work in flight from GitHub end to end (Steering work in flight
// PRD, §5 scenario 4; FR-184 to FR-186; ADR 0022): reviewing the pull
// request on GitHub, the Owner writes "@ai-office use the existing
// formatPrice helper rather than a new one" while a step runs. The App
// reacts 👀; the step finishes; the coder's next round gets the comment
// as a blocking comment from the Owner, first; and the round counts
// toward no cap. Below, the Review Loop's Round Cap, stall detection,
// Proofs and Token Caps meet the Owner's round.

const helper = "use the existing formatPrice helper rather than a new one";

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

/**
 * As the first step at `stage` starts, the Owner writes `body` inline on
 * the pull request (#2), at `src/basket.ts` line 1, and the delivery
 * arrives: the step is running.
 */
function ownerCommentsAt(
  current: Scenario,
  stage: WorkItem["stage"],
  body = `@ai-office ${helper}`,
  /** Also run as each step starts. */
  also?: (work: WorkItem) => Promise<void>,
): { readonly comment: () => WebhookComment | undefined } {
  let written: WebhookComment | undefined;
  current.onStep(async (work) => {
    await also?.(work);
    if (work.stage !== stage || written !== undefined) {
      return;
    }
    const review = current.fake.review(repository, 2, {
      comments: [{ path: "src/basket.ts", line: 1, body }],
    });
    const [inline] = review.comments;
    if (inline === undefined) {
      throw new Error("The review has its inline comment.");
    }
    written = {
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
    const floor = await current.stores.floors.get("web-shop");
    if (floor === undefined) {
      throw new Error("The scenario has its Floor.");
    }
    await current.ownerComments.received(floor, written);
  });
  return { comment: () => written };
}

describe("an Owner Comment on the pull request (§5 scenario 4)", () => {
  it("goes to the coder's next round first, as a blocking comment from the Owner, once the review running finishes; the round counts toward no cap", async () => {
    setup = await scenario({ roundCap: 2 });
    const { model, grace, quinta, coder } = setup;
    model.answer(
      grace.id,
      requestChanges("Add an add(sku) function, as the issue asks."),
      requestChanges("Name the function addSku."),
      approve(),
    );
    model.answer(quinta.id, approve(), approve(), approve());
    const written = ownerCommentsAt(setup, "needs-review");
    await setup.run();

    // The App reacted 👀, and recorded it as sent back.
    const inline = written.comment();
    expect(setup.fake.reactions(repository, inline?.nodeId ?? "")).toHaveLength(
      1,
    );
    expect(
      ofType(await setup.events(), "owner.comment").map(
        ({ action, path, line }) => [action, path, line],
      ),
    ).toEqual([["sent_back", "src/basket.ts", 1]]);

    // Round 1 ran to its end: both reviewers' verdicts were posted.
    const posted = ofType(await setup.events(), "review.posted");
    expect(
      posted
        .filter(({ round }) => round === 1)
        .map(({ agentId }) => agentId)
        .sort(),
    ).toEqual([grace.id, quinta.id].sort());

    // The coder's second run had the Owner's comment first, as the
    // Owner's, then the reviewers' blocking comment.
    expect(setup.prompts).toHaveLength(3);
    const [, second = "", third = ""] = setup.prompts;
    expect(second).toContain("## The Owner's comments to act on first");
    expect(second).toContain(`1. src/basket.ts line 1 (the Owner): ${helper}`);
    expect(second).toContain("## Review feedback to fix (after round 1 of 2)");
    expect(second.indexOf("## The Owner's comments")).toBeLessThan(
      second.indexOf("## Review feedback to fix"),
    );

    // Round 2 was the Owner's: at the Round Cap of 2, its blocking comment
    // went back to the coder rather than to the Owner.
    expect(third).not.toContain("## The Owner's comments");
    expect(third).toContain("## Review feedback to fix (after round 1 of 2)");
    expect(third).toContain(
      `What changed: The Owner's round, which counts toward no Round Cap (after round 1 of 2): ${grace.name} requested changes`,
    );
    expect(third).toContain(
      "One round is left: if it still has blocking comments, the pull request goes to the Owner.",
    );
    expect(
      await setup.stores.reviews.ownerSendBacks("web-shop", 1),
    ).toMatchObject([
      {
        source: "comment",
        text: helper,
        path: "src/basket.ts",
        line: 1,
        status: "taken",
        fromStage: "needs-work",
        takenBy: coder.id,
        round: 2,
      },
    ]);

    // The reviewers were told the round as it counts: the Owner's left out.
    expect(
      model.requestsOf(grace.id).map(({ system }) => {
        const said =
          /This is (?:round \d+ of at most \d+|the Owner's round[^.]*\.)/.exec(
            system,
          );
        return said?.[0];
      }),
    ).toEqual([
      "This is round 1 of at most 2",
      "This is the Owner's round of the Review Loop, which counts toward no Round Cap: 1 of at most 2 rounds have counted so far.",
      "This is round 2 of at most 2",
    ]);

    // Round 3 approved: on through QA, never to the Owner.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
    const moves = ofType(await setup.events(), "issue.label_changed")
      .filter(({ to }) => to?.startsWith("needs-") === true)
      .map(({ to }) => to);
    expect(moves).not.toContain("needs-human");

    // The Handoff, and the pull request's timeline, show the round as the
    // Owner's.
    const handoffs = ofType(await setup.events(), "handoff");
    const fromOwner = handoffs.filter(
      ({ fromAgentId }) => fromAgentId === "owner",
    );
    expect(fromOwner).toHaveLength(1);
    expect(fromOwner[0]).toMatchObject({
      toAgentId: coder.id,
      stage: "needs-work",
    });
    expect(fromOwner[0]?.summary.changed).toContain(
      "This is the Owner's round: it counts toward no Round Cap.",
    );
    expect(fromOwner[0]?.summary.check).toContain(
      `src/basket.ts line 1 (the Owner): ${helper}`,
    );
    const timeline = (
      await setup.fake.repository(repository).listComments(2)
    ).map(({ body }) => body);
    expect(
      timeline.filter((body) =>
        body.startsWith("**Sent back by the Owner** in AI Office"),
      ),
    ).toHaveLength(1);
  });

  it("at the Round Cap minus one, the Owner's round does not escalate, nor is it judged stalled; the next reviewer-driven round reaches the cap", async () => {
    setup = await scenario({ roundCap: 2 });
    const { model, grace, quinta } = setup;
    // The same blocking comment every round: it would stall, from round 2.
    const same = requestChanges("Add an add(sku) function, as the issue asks.");
    model.answer(grace.id, same, same, same);
    model.answer(quinta.id, approve(), approve(), approve());
    ownerCommentsAt(setup, "needs-review");
    await setup.run();

    // Round 2, the Owner's, went back to the coder: no Premise Round.
    expect(setup.prompts).toHaveLength(3);
    expect(setup.prompts[2]).not.toContain("## The Premise Round");
    expect(ofType(await setup.events(), "review.premise_round")).toEqual([]);

    // Round 3 reached the Round Cap: the Owner's round left out.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-human"]);
    const [notice] = await setup.notices.open();
    expect(notice?.title).toBe(
      "Round Cap reached: PR #2 (#1) still has blocking comments after 2 rounds, besides the Owner's 1.",
    );
  });

  it("with Proofs required, the Owner's comment blocks without a Proof, and a running QA step finishes first", async () => {
    setup = await scenario({ proofsRequired: true });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, approve(), approve());
    model.answer(quinta.id, approve(), approve());
    ownerCommentsAt(setup, "needs-qa");
    await setup.run();

    // QA ran to its end, and passed: it was not stopped.
    expect(
      ofType(await setup.events(), "qa.reported").map(({ round, result }) => [
        round,
        result,
      ]),
    ).toEqual([
      [1, "pass"],
      [2, "pass"],
    ]);
    // Then the issue went back to the coder from where QA took it.
    const moves = ofType(await setup.events(), "issue.label_changed")
      .filter(({ to }) => to !== null && to !== "in-progress")
      .map(({ from, to }) => `${from ?? "-"}→${to ?? "-"}`);
    expect(moves).toContain("needs-qa→ready-to-merge");
    expect(moves).toContain("ready-to-merge→needs-work");

    // The coder took it as a blocking comment from the Owner, with no Proof.
    expect(setup.prompts).toHaveLength(2);
    const owned = setup.prompts[1] ?? "";
    expect(owned).toContain(`1. src/basket.ts line 1 (the Owner): ${helper}`);
    const section = owned.slice(
      owned.indexOf("## The Owner's comments"),
      owned.indexOf("</owner>"),
    );
    expect(section).not.toContain("Proof:");
    expect(owned).not.toContain("Unproven");
    expect(owned).not.toContain("## Review feedback");
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });

  it("pauses the coder at its Token Cap during the Owner's round, which takes the comment up again once it resumes", async () => {
    setup = await scenario();
    const current = setup;
    const { model, grace, quinta, coder } = setup;
    model.answer(grace.id, approve(), approve());
    model.answer(quinta.id, approve(), approve());
    // The coder's Owner round: its Agent reaches its Token Cap as it works.
    let capped = false;
    ownerCommentsAt(setup, "needs-review", `@ai-office ${helper}`, (work) => {
      if (
        work.stage === "needs-work" &&
        current.prompts.length === 1 &&
        !capped
      ) {
        capped = true;
        current.paused.add(coder.id);
      }
      return Promise.resolve();
    });
    await setup.run();

    // It ran with the Owner's comment, and stopped at its safe point: the
    // work waits for it, the comment not yet delivered.
    expect(setup.prompts).toHaveLength(2);
    expect(setup.prompts[1]).toContain(`(the Owner): ${helper}`);
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-work"]);
    expect(
      ofType(await setup.events(), "agent.status_changed")
        .filter(({ agentId }) => agentId === coder.id)
        .at(-1)?.status,
    ).toBe("capped");
    expect(
      await setup.stores.reviews.ownerSendBacks("web-shop", 1),
    ).toMatchObject([{ status: "applied", takenBy: null }]);

    // Resumed: the comment is still first, and the round is delivered.
    setup.paused.delete(coder.id);
    setup.queue.wake();
    await setup.queue.idle();
    expect(setup.prompts).toHaveLength(3);
    expect(setup.prompts[2]).toContain(`(the Owner): ${helper}`);
    expect(
      await setup.stores.reviews.ownerSendBacks("web-shop", 1),
    ).toMatchObject([{ status: "taken", takenBy: coder.id, round: 2 }]);
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });
});
