import type { ReviewVerdict } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  approve,
  labelsOf,
  ofType,
  repository,
  scenario,
  type Scenario,
} from "../work/scenario.ts";
import type { ProofRun, ProofRunner } from "./proofs.ts";

// Proofs in the Review Loop, end to end (Proofs, Plan Checks and Sweeps
// PRD, FR-152 to FR-159; §5 scenarios 1 to 3): a Floor with "Proofs
// required" on, whose reviewers (through a fake model) give blocking
// comments with and without Proofs, and whose Proofs a fake runner runs.

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

/** A reviewer's answer as JSON. */
const answer = (value: ReviewVerdict): string => JSON.stringify(value);

const blocking = (
  body: string,
  proof?: ReviewVerdict["comments"][number]["proof"],
): string =>
  answer({
    verdict: "changes_requested",
    summary: "One problem.",
    comments: [
      {
        severity: "blocking",
        path: "src/basket.ts",
        line: 1,
        body,
        ...(proof === undefined ? {} : { proof }),
      },
    ],
  });

/** A runner that answers each Proof with the next of `runs`, recording what it was asked. */
const runner = (
  ...runs: ProofRun[]
): ProofRunner & { readonly asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    run: ({ proof }) => {
      asked.push(proof.command);
      return Promise.resolve(
        runs.shift() ?? { status: "ran", exitCode: 0, output: "" },
      );
    },
  };
};

/** Every review posted on PR #2, its body and inline comments. */
const reviewBodies = async (current: Scenario): Promise<string> =>
  [
    ...(await current.fake.repository(repository).listReviews(2)).map(
      ({ body }) => body,
    ),
    ...current.fake.reviewComments(repository, 2).map(({ body }) => body),
  ].join("\n---\n");

describe("Proofs in the Review Loop", () => {
  it("scenario 1: a reviewer whose only blocking comment is Unproven counts as approving, and the pull request moves on", async () => {
    const proofs = runner();
    setup = await scenario({ proofsRequired: true, proofRunner: proofs });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, blocking("The total looks wrong to me."));
    model.answer(quinta.id, approve());
    await setup.run();

    // Each reviewer was told of Proofs.
    expect(model.requestsOf(grace.id)[0]?.system).toContain("## Proofs");
    // No Proof was run; the comment was posted as Unproven, as a nit.
    expect(proofs.asked).toEqual([]);
    const reviews = await reviewBodies(setup);
    expect(reviews).toContain(`**Approve** by ${grace.name}`);
    expect(reviews).toContain("Unproven: 1");
    expect(reviews).toContain(
      "**Unproven (it gave no Proof):** The total looks wrong to me.",
    );
    // Round 1 approved: on to QA and beyond, the coder never asked again.
    expect(setup.prompts).toHaveLength(1);
    expect(await labelsOf(setup, 1)).toContain("ready-to-merge");
  });

  it("scenario 2: a Test Proof that holds blocks, and the coder is given its output and offered its test", async () => {
    const proofs = runner({
      status: "ran",
      exitCode: 1,
      output: "FAIL basket.proof.test.ts\nExpected 2, received 3",
    });
    setup = await scenario({ proofsRequired: true, proofRunner: proofs });
    const { model, grace, quinta } = setup;
    model.answer(
      grace.id,
      blocking("add() adds the sku twice.", {
        kind: "test",
        path: "src/basket.proof.test.ts",
        content:
          'import { add, size } from "./basket";\nadd("a");\nexpect(size()).toBe(2);\n',
        command: "pnpm vitest run src/basket.proof.test.ts",
        expected: "Expected 2, received 3",
      }),
      approve(),
    );
    model.answer(quinta.id, approve(), approve());
    await setup.run();

    expect(proofs.asked).toEqual(["pnpm vitest run src/basket.proof.test.ts"]);
    const events = await setup.events();
    expect(ofType(events, "review.proof_held")).toEqual([
      expect.objectContaining({
        agentId: grace.id,
        kind: "test",
        round: 1,
        output: "FAIL basket.proof.test.ts\nExpected 2, received 3",
      }),
    ]);
    // The coder's next run has the Proof, its output and the test.
    const [, second = ""] = setup.prompts;
    expect(second).toContain("Proof: the test src/basket.proof.test.ts");
    expect(second).toContain("Expected 2, received 3");
    expect(second).toContain(
      "you may add it to the branch as src/basket.proof.test.ts",
    );
    expect(await reviewBodies(setup)).toContain("Blocking, proven");
  });

  it("scenario 3: when every Proof of a round couldn't run, one action Notice says to check the sandbox", async () => {
    const proofs = runner(
      {
        status: "could_not_run",
        reason: "timed_out",
        output: "It ran for longer than 300 seconds.",
      },
      { status: "ran", exitCode: 127, output: "sh: vitset: not found" },
    );
    setup = await scenario({ proofsRequired: true, proofRunner: proofs });
    const { model, grace, quinta } = setup;
    model.answer(
      grace.id,
      blocking("It hangs.", {
        kind: "command",
        command: "pnpm test",
        expected: "Timeout",
      }),
    );
    model.answer(
      quinta.id,
      blocking("Wrong size.", {
        kind: "command",
        command: "vitset run",
        expected: "Expected 2",
      }),
    );
    await setup.run();

    const titles = (await setup.notices.open()).map(({ kind, title }) => [
      kind,
      title,
    ]);
    expect(
      titles.filter(([, title]) => title?.startsWith("Proofs couldn't run")),
    ).toEqual([
      ["action", "Proofs couldn't run on web-shop PR #2: check the sandbox"],
    ]);
    const events = await setup.events();
    expect(
      ofType(events, "review.proof_could_not_run").map(({ reason }) => reason),
    ).toEqual(expect.arrayContaining(["timed_out", "command_not_found"]));
  });

  it("a round of Citations only raises no such Notice, and a Citation naming no Guideline it was given is Unproven", async () => {
    const proofs = runner();
    setup = await scenario({ proofsRequired: true, proofRunner: proofs });
    const { model, grace, quinta } = setup;
    model.answer(
      grace.id,
      blocking("Money in floats.", {
        kind: "citation",
        guideline: "money",
        quote: "Money is kept in pence.",
        diff: "+ total = 1.5",
      }),
    );
    model.answer(quinta.id, approve());
    await setup.run();

    expect(proofs.asked).toEqual([]);
    expect(
      (await setup.notices.open()).filter(({ title }) =>
        title.startsWith("Proofs couldn't run"),
      ),
    ).toEqual([]);
    expect(await reviewBodies(setup)).toContain(
      "The review was given no Guideline called",
    );
    expect(setup.prompts).toHaveLength(1);
  });
});
