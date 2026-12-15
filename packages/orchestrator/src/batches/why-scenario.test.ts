import { afterEach, describe, expect, it } from "vitest";

import {
  approve,
  labelsOf,
  scenario,
  type Scenario,
} from "../work/scenario.ts";

// Steering work in flight PRD, §5 scenario 1, "The why", end to end with
// fake GitHub and a fake sandbox. The Owner asks the Manager "make
// checkout work for guests"; its Plan gives #2 (the guest session) and #1
// (the guest checkout form), and the Owner annotates #1 "reuse the address
// form". The coder on #1 is told the Goal, that #2 is in the same Batch,
// and the annotation; so is every Agent after it, at review, QA, the
// designer's look and docs; and the reviewers are told not to block as out
// of scope what the Goal asks for (FR-173). The same issue picked up by its
// label alone, outside any Batch, has no such section (FR-174).

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const issue = {
  title: "Guest checkout form",
  body: "Guests give their address and pay without an account.",
};

/** The Batch the Owner's chat request made, its Plan approved, #1 started. */
async function guestCheckoutBatch(current: Scenario): Promise<void> {
  const at = new Date();
  const { batch } = await current.stores.batches.create(
    {
      floorId: "web-shop",
      issues: [2, 1],
      status: "in_progress",
      agentId: current.manager.id,
      createdAt: at,
      goal: { kind: "chat", text: "make checkout work for guests" },
    },
    {
      draftedBy: "model",
      summary: "The guest session first, then the guest checkout form.",
      items: [
        {
          issue: 2,
          title: "Guest session",
          dependsOn: [],
          files: ["src/session.ts"],
          agentId: current.coder.id,
          note: "First: checkout needs a session for guests.",
        },
        {
          issue: 1,
          title: issue.title,
          dependsOn: [],
          files: ["src/basket.ts"],
          agentId: current.coder.id,
          note: "Builds on the guest session.",
          annotation: "reuse the address form",
        },
      ],
      overlaps: [],
      parallel: [[2, 1]],
      leftOut: [],
    },
  );
  await current.stores.batches.markStarted(batch.id, 1, at);
}

const goalQuote =
  "The Owner asked for it in the Manager chat, in their own words:\n\n> make checkout work for guests";

describe("why the work exists (FR-173, FR-174; scenario 1)", () => {
  it("tells the coder, the reviewers, QA, the designer and the docs Agent the Goal, the Batch's other issue and the Plan's notes", async () => {
    setup = await scenario({
      issue,
      withDocs: true,
      design: [{ result: "pass" }],
    });
    const { model, grace, quinta } = setup;
    await guestCheckoutBatch(setup);
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    const told = (prompt: string | undefined, who: string) => {
      expect(prompt, who).toContain("## Why this work exists");
      expect(prompt, who).toContain("one of a Batch of 2 issues");
      expect(prompt, who).toContain(goalQuote);
      expect(prompt, who).toContain(
        "The Batch's other issues:\n- #2 Guest session",
      );
      expect(prompt, who).toContain(
        "The Manager's note on it in the Plan: Builds on the guest session.",
      );
      expect(prompt, who).toContain(
        "The Owner's annotation on it in the Plan: reuse the address form",
      );
    };

    // The coder is told, and to do it the way the Owner's annotation says.
    expect(setup.prompts).toHaveLength(1);
    told(setup.prompts[0], "the coder");
    expect(setup.prompts[0]).toContain(
      "Where the Owner's words or annotation say how this issue should be done, do it that way.",
    );

    // Each required reviewer is told, and not to block what the Goal asks
    // for as out of scope: the guest session's change stands.
    for (const reviewer of [grace, quinta]) {
      const [request] = model.requestsOf(reviewer.id);
      told(request?.system, reviewer.name);
      expect(request?.system).toContain(
        "Do not block as out of scope a change the Goal or the Owner's annotation asks for",
      );
    }

    // QA, the designer and the docs Agent are told too.
    told(setup.qaPrompts[0], "QA");
    told(setup.designPrompts[0], "the designer");
    told(setup.docsPrompts[0], "the docs Agent");

    // And the work went through to the Owner, unblocked.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });

  it("tells no Agent anything of a Batch for an issue picked up by its label alone", async () => {
    setup = await scenario({ issue, withDocs: true });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    const prompts = [
      ...setup.prompts,
      ...model.requestsOf(grace.id).map(({ system }) => system),
      ...model.requestsOf(quinta.id).map(({ system }) => system),
      ...setup.qaPrompts,
      ...setup.docsPrompts,
    ];
    expect(prompts).toHaveLength(5);
    for (const prompt of prompts) {
      expect(prompt).not.toContain("Why this work exists");
      expect(prompt).not.toContain("<why>");
    }
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });
});
