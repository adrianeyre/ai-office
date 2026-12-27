import { afterEach, describe, expect, it } from "vitest";

import {
  approve,
  labelsOf,
  ofType,
  repository,
  scenario,
  takes,
  type Scenario,
} from "../work/scenario.ts";

// Back to the coder from AI Office, end to end (Steering work in flight
// PRD, §5 scenario 7; FR-189): a pull request reaches `needs-human` after
// a QA conflict. From the Notice the Owner chooses "Send back to the
// coder" with "QA is right, the empty-basket case must show the message".
// The note is posted on the pull request as the Owner's, and the coder
// takes it up at `needs-work`. Its round is the Owner's: it counts toward
// no Round Cap, as an Owner Comment's does.

const note = "QA is right, the empty-basket case must show the message";

/** A verdict with one blocking comment, on the test QA added. */
const blockOnTest = (body: string): string =>
  JSON.stringify({
    verdict: "changes_requested",
    summary: "The test needs a word.",
    comments: [
      { severity: "blocking", path: "test/basket-1.test.ts", line: 1, body },
    ],
  });

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

describe("Send back to the coder from AI Office (§5 scenario 7)", () => {
  it("takes a needs-human pull request back to the coder with the Owner's note, posted on it, in a round that counts toward no cap", async () => {
    // QA fails the same way twice what both reviewers approved twice: a
    // conflict between Roles, for the Owner. Then QA passes.
    setup = await scenario({
      // The coder's fourth run writes the empty basket's message.
      written: [
        ...takes,
        `${takes.at(-1) ?? ""}\nexport const emptyMessage = "Your basket is empty.";\n`,
      ],
      qa: [
        { result: "fail", addsTest: true },
        { result: "fail" },
        { result: "pass" },
      ],
    });
    const { model, grace, quinta, coder } = setup;
    model.answer(
      grace.id,
      approve(),
      approve(),
      // The Owner's round, at the Round Cap of 3: its blocking comment
      // (on QA's test, not on the coder's fix) goes back to the coder, not
      // to the Owner.
      blockOnTest("Name the test after the empty basket."),
      approve(),
    );
    model.answer(quinta.id, approve(), approve(), approve(), approve());
    await setup.run();

    // At needs-human, with the conflict's action Notice.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-human"]);
    expect(await labelsOf(setup, 2)).toContain("needs-human");
    const [conflict, ...others] = (await setup.notices.open()).filter(
      ({ kind }) => kind === "action",
    );
    expect(others).toEqual([]);
    expect(conflict?.title).toMatch(/^Review Loop conflict between Roles/);
    expect(setup.prompts).toHaveLength(2);

    // From the Notice: "Send back to the coder", with the note, as the
    // route asks it.
    expect(
      await setup.sendBacks.sendBack({
        floorId: "web-shop",
        issue: conflict?.issue?.number ?? 0,
        instruction: { text: note },
        source: "ai-office",
        onlyFrom: ["needs-human"],
      }),
    ).toEqual({ status: "sent_back", from: "needs-human", when: "now" });

    // The Notice is resolved, and the label is off the pull request.
    expect(
      (await setup.notices.get(conflict?.id ?? "")).dismissedAt,
    ).not.toBeNull();
    expect(await labelsOf(setup, 2)).not.toContain("needs-human");

    // The note is on the pull request as the Owner's, so GitHub keeps it.
    const timeline = (
      await setup.fake.repository(repository).listComments(2)
    ).map(({ body }) => body);
    const posted = timeline.filter((body) =>
      body.startsWith("From the Owner, via AI Office:"),
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain(`> ${note}`);
    expect(posted[0]).toContain(
      "It is the Owner's round: it counts toward no Round Cap.",
    );

    // Read again by intake's poll, it is not an Owner Comment.
    const floor = await setup.stores.floors.get("web-shop");
    if (floor === undefined) {
      throw new Error("The scenario has its Floor.");
    }
    expect((await setup.ownerComments.poll(floor)).acted).toEqual([]);

    await setup.queue.idle();

    // The coder took it up at needs-work: the note first, as the Owner's.
    expect(setup.prompts.length).toBeGreaterThanOrEqual(3);
    const third = setup.prompts[2] ?? "";
    expect(third).toContain("## The Owner's comments to act on first");
    expect(third).toContain(`1. From the Owner: ${note}`);
    const handoff = ofType(await setup.events(), "handoff").find(
      ({ fromAgentId }) => fromAgentId === "owner",
    );
    expect(handoff).toMatchObject({ toAgentId: coder.id, stage: "needs-work" });
    expect(handoff?.summary.changed).toContain(
      "The Owner sent it back from `needs-human`, from AI Office.",
    );
    expect(
      await setup.stores.reviews.ownerSendBacks("web-shop", 1),
    ).toMatchObject([
      {
        source: "ai-office",
        text: note,
        fromStage: "needs-human",
        status: "taken",
        takenBy: coder.id,
        round: 3,
      },
    ]);

    // Round 3, the Owner's, asked for changes at the Round Cap of 3: it
    // went back to the coder, not to the Owner. Round 4 approved, QA
    // passed, and the pull request is ready to merge.
    expect(setup.prompts).toHaveLength(4);
    expect(setup.prompts[3]).toContain(
      "What changed: The Owner's round, which counts toward no Round Cap",
    );
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "ready-to-merge"]);
    expect(
      ofType(await setup.events(), "issue.label_changed").filter(
        ({ to }) => to === "needs-human",
      ),
    ).toHaveLength(1);
    // Its only action Notice is the Merge Policy's, for the Owner's
    // approval: no cap was reached.
    expect(
      (await setup.notices.open())
        .filter(({ kind }) => kind === "action")
        .map(({ title }) => title),
    ).toEqual(["PR #2 awaiting your approval"]);
  });
});
