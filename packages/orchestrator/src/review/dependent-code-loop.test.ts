import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import type { ReviewVerdict } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitBackedGitHub, gitIn } from "../sandbox/git-backed-github.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { builtIn } from "../roles/testing.ts";
import {
  approve,
  labelsOf,
  ofType,
  repository,
  scenario,
  type Scenario,
} from "../work/scenario.ts";
import {
  createDependentCodeFinder,
  type DependentCode,
  type DependentCodeFinder,
  type DependentCodeRequest,
} from "./dependent-code.ts";
import { createReviewFlow } from "./reviewer.ts";

// Dependent Code in the Review Loop (PRD FR-196 to FR-201): the issue
// pipeline end to end on a repository on disk, whose reviewers (through a
// fake model) are shown the lines elsewhere that use what the coder
// changed.

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const blocking = (body: string, line = 1): string => {
  const verdict: ReviewVerdict = {
    verdict: "changes_requested",
    summary: "It breaks the checkout.",
    comments: [{ severity: "blocking", path: "src/basket.ts", line, body }],
  };
  return JSON.stringify(verdict);
};

/** A finder that answers `result`, recording what it was asked. */
const finder = (
  result: DependentCode | Error,
): DependentCodeFinder & { readonly asked: DependentCodeRequest[] } => {
  const asked: DependentCodeRequest[] = [];
  return {
    asked,
    find: (request) => {
      asked.push(request);
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result);
    },
  };
};

const promptOf = (current: Scenario, agentId: string, round = 0): string =>
  current.model.requestsOf(agentId)[round]?.messages[0]?.content ?? "";

const basket = "export const add = (sku: string) => [sku];\n";
const checkout =
  'import { add } from "./basket";\n\nexport function checkout() {\n  return add("tea");\n}\n';

/** What a search that found something came to. */
const found = (matches: number): DependentCode => ({
  status: "searched",
  names: Array.from({ length: matches / 10 }, (_, index) => ({
    name: `name${String(index)}`,
    removed: false,
    matches: 10,
    lines: Array.from({ length: 10 }, (_line, line) => ({
      path: `src/uses-${String(line)}.ts`,
      line: 1,
      text: `secretLine(${"x".repeat(150)});`,
    })),
  })),
});

describe("Dependent Code in the Review Loop", () => {
  it("shows each reviewer the unchanged line that uses a changed function, whose blocking comment sends the work back to the coder", async () => {
    setup = await scenario({
      startingFiles: { "src/basket.ts": basket, "src/checkout.ts": checkout },
      written: [
        "export const add = (sku: string, size: number) => [sku, size];\n",
        basket.replace("[sku]", "[sku, sku]"),
      ],
      dependentCode: "real",
    });
    const { model, grace, quinta } = setup;
    model.answer(
      grace.id,
      blocking("src/checkout.ts line 4 calls add() without its size."),
      approve(),
    );
    model.answer(quinta.id, approve(), approve());
    await setup.run();

    for (const { id } of [grace, quinta]) {
      expect(promptOf(setup, id)).toContain(
        '`add`: 2 matches\n- src/checkout.ts:4 (in `export function checkout() {`): return add("tea");\n- src/checkout.ts:1: import { add } from "./basket";\n</dependent-code>',
      );
    }
    // The comment went on the changed line, and back to the coder.
    expect(setup.fake.reviewComments(repository, 2)).toEqual([
      expect.objectContaining({
        path: "src/basket.ts",
        line: 1,
        body: expect.stringContaining("src/checkout.ts line 4") as string,
      }),
    ]);
    expect(setup.prompts).toHaveLength(2);
    expect(setup.prompts[1]).toContain("src/checkout.ts line 4");
    // No other Stage's prompt has it.
    for (const prompt of [...setup.prompts, ...setup.qaPrompts]) {
      expect(prompt).not.toContain("Dependent Code");
    }
    // One search a round, for both reviewers.
    expect(ofType(await setup.events(), "review.dependent_code")).toEqual([
      expect.objectContaining({
        issue: 1,
        pullRequest: 2,
        round: 1,
        outcome: "searched",
        names: ["add"],
        namesTotal: 1,
        matches: 2,
        shown: 2,
      }),
      expect.objectContaining({ round: 2, matches: 2 }),
    ]);
  });

  it("searches once a round for several reviewers, records one event without the matched lines, and records the most any was shown", async () => {
    const search = finder(found(400));
    setup = await scenario({
      dependentCode: search,
      // Quinta's window is small, so it is shown less.
      contextWindow: (aiProvider) =>
        Promise.resolve(aiProvider === "ChatGPT" ? 20_000 : null),
    });
    const current = setup;
    const { model, grace, quinta } = current;
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    expect(search.asked).toHaveLength(1);
    const shownTo = (id: string) =>
      (promptOf(current, id).match(/^- src\/uses/gm) ?? []).length;
    expect(shownTo(quinta.id)).toBeLessThan(shownTo(grace.id));
    const events = ofType(await setup.events(), "review.dependent_code");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      matches: 400,
      shown: shownTo(grace.id),
    });
    expect(JSON.stringify(events)).not.toContain("secretLine");
  });

  it("gives it to a reviewer of any Role, and asks for a Proof as for any blocking comment", async () => {
    setup = await scenario({
      dependentCode: finder(found(10)),
      proofsRequired: true,
    });
    const { model, stores, grace, quinta } = setup;
    // A second Role that works the review Stage.
    await stores.roles.create(
      { ...builtIn("reviewer"), id: "breakage", name: "Breakage reviewer" },
      new Date(),
    );
    const agent = stores.agents.agents.get(quinta.id);
    if (agent !== undefined) {
      stores.agents.agents.set(quinta.id, { ...agent, role: "breakage" });
    }
    model.answer(grace.id, blocking("It breaks src/uses-1.ts line 1."));
    model.answer(quinta.id, approve());
    await setup.run();

    expect(model.requestsOf(quinta.id)[0]?.system).toContain(
      "a Breakage reviewer Agent",
    );
    for (const { id } of [grace, quinta]) {
      expect(promptOf(setup, id)).toContain("<dependent-code>");
      expect(model.requestsOf(id)[0]?.system).toContain(
        "You may block the pull request for breaking Dependent Code.",
      );
    }
    // With no Proof, it is Unproven: the round approved.
    expect(setup.fake.reviewComments(repository, 2)[0]?.body).toContain(
      "**Unproven (it gave no Proof):** It breaks src/uses-1.ts line 1.",
    );
    expect(setup.prompts).toHaveLength(1);
  });

  it("searches the changed files past the 20 whose text is sent", async () => {
    setup = await scenario({
      startingFiles: { "src/basket.ts": basket },
      written: ["export const add = (sku: string) => [sku, sku];\n"],
      coderFiles: Object.fromEntries(
        Array.from({ length: 24 }, (_, index) => [
          `src/page-${String(index + 10)}.ts`,
          `import { add } from "./basket";\nadd("page ${String(index + 10)}");\n`,
        ]),
      ),
      dependentCode: "real",
    });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    const prompt = promptOf(setup, grace.id);
    const given = [...prompt.matchAll(/<file path="([^"]+)">/g)].map(
      ([, path]) => path,
    );
    expect(given).toHaveLength(20);
    const matched = [...prompt.matchAll(/^- (src\/page-\d+\.ts):2: add/gm)].map(
      ([, path]) => path,
    );
    expect(matched).toHaveLength(5);
    expect(matched.filter((path) => given.includes(path))).toEqual([]);
  });

  it.each([
    [
      "failed",
      "Git could not clone it with ghp_0123456789abcdefghijklmnopqrstuvwxyzAB",
      "the search failed",
    ],
    [
      "timed_out",
      "It took longer than 60 seconds",
      "the search ran out of time",
    ],
  ] as const)(
    "finishes the round when the search %s, saying so in the prompt and the event, with no Notice and no extra round",
    async (status, reason, said) => {
      setup = await scenario({
        dependentCode: finder({
          status,
          names: [{ name: "add", removed: false }],
          reason,
        }),
      });
      const { model, grace, quinta } = setup;
      model.answer(grace.id, approve());
      model.answer(quinta.id, approve());
      await setup.run();

      expect(promptOf(setup, grace.id)).toContain(
        `Dependent Code could not be searched for: ${said}`,
      );
      expect(await labelsOf(setup, 1)).toContain("ready-to-merge");
      const events = await setup.events();
      expect(ofType(events, "review.posted").map(({ round }) => round)).toEqual(
        [1, 1],
      );
      expect(
        (await setup.notices.open()).filter(({ title }) =>
          /Dependent Code|blocked/.test(title),
        ),
      ).toEqual([]);
      const [event, ...more] = ofType(events, "review.dependent_code");
      expect(more).toEqual([]);
      expect(event).toMatchObject({
        outcome: status,
        names: ["add"],
        matches: 0,
        shown: 0,
      });
      expect(event?.reason).toBe(reason.replace(/ghp_\w+/, "[REDACTED]"));
    },
  );

  it("records a search that found nothing, and cuts and redacts a long list of names, keeping the total", async () => {
    const key = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
    setup = await scenario({
      dependentCode: finder({
        status: "searched",
        names: Array.from({ length: 80 }, (_, index) => ({
          name: index === 0 ? key : `name${String(index)}`,
          removed: false,
          matches: 0,
          lines: [],
        })),
      }),
    });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    expect(promptOf(setup, grace.id)).toContain(
      "(None: nothing else in the repository uses the names the pull request changes or removes.)",
    );
    const [event] = ofType(await setup.events(), "review.dependent_code");
    expect(event).toMatchObject({ namesTotal: 80, matches: 0, shown: 0 });
    expect(event?.names).toHaveLength(50);
    expect(event?.names[0]).toBe("[REDACTED]");
    expect(event?.reason).toBeUndefined();
  });
});

describe("a review round's search, by the reviewer flow alone", () => {
  /** Reviews the pull request from `head`, on `setup`'s Floor. */
  const reviewed = async (
    current: Scenario,
    options: {
      readonly head: string;
      readonly events?: EventBus;
      readonly shared?: { readonly base: string };
    },
  ) => {
    const { stores, notices, model, remote, fake, root } = current;
    const errors: unknown[] = [];
    const bus = options.events ?? createEventBus({ store: memoryEventStore() });
    const github = gitBackedGitHub(fake, remote);

    const pipeline = createPipeline({ github, events: bus });
    const issue = fake.createIssue(repository, {
      title: "Change add",
      body: "Change it.",
      labels: ["ai-office"],
    });
    const floor = { id: "web-shop", repository };
    await pipeline.move(floor, issue.number, "needs-work");
    await pipeline.move(floor, issue.number, "needs-review");
    await github.repository(repository).createPullRequest({
      title: "Change add",
      body: "",
      head: options.head,
      base: "main",
    });
    const { shared } = options;
    const outcome = await createReviewFlow({
      floors: stores.floors,
      agents: stores.agents,
      github,
      pipeline,
      notices,
      events: bus,
      models: model,
      reviews: stores.reviews,
      dependentCode: createDependentCodeFinder({
        github,
        workDir: join(root, "searches"),
        cloneUrl: () => remote,
      }),
      batchBranches: {
        of: () =>
          Promise.resolve({
            batchId: 7,
            branch: options.head,
            issues: [
              {
                issue: 99,
                title: "Earlier",
                started: true,
                base: null,
              },
              {
                issue: issue.number,
                title: issue.title,
                started: true,
                base: shared?.base ?? null,
              },
            ],
          }),
      },
      onError: (error) => {
        errors.push(error);
      },
    })(
      {
        floorId: "web-shop",
        issue: issue.number,
        stage: "needs-review",
      } as never,
      new AbortController().signal,
    );
    return { outcome, errors };
  };

  /** Commits `files` to `branch` on the remote, answering the commit. */
  const push = async (
    current: Scenario,
    branch: string,
    files: Readonly<Record<string, string>>,
  ): Promise<string> => {
    const seed = join(current.root, "seed");
    await gitIn(seed, "checkout", "--quiet", "-B", branch);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(seed, path)), { recursive: true });
      await writeFile(join(seed, path), text);
    }
    await gitIn(seed, "add", "-A");
    await gitIn(seed, "commit", "--quiet", "-m", "work");
    await gitIn(seed, "push", "--quiet", current.remote, branch);
    // The fake GitHub learns of a commit when the branch is read.
    await gitBackedGitHub(current.fake, current.remote)
      .repository(repository)
      .getBranch(branch);
    return gitIn(seed, "rev-parse", "HEAD");
  };

  it("on a Batch's shared branch, takes names only from this issue's changes, and finds matches in earlier issues' files", async () => {
    setup = await scenario({ startingFiles: { "src/basket.ts": basket } });
    const { model, grace, quinta } = setup;
    const base = await push(setup, "ai-office/batch-7", {
      "src/footer.ts": "export const footer = () => add('tea');\n",
    });
    await push(setup, "ai-office/batch-7", {
      "src/basket.ts": "export const add = (sku: string) => [sku, sku];\n",
      "src/uses-footer.ts": "footer();\n",
    });
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    const bus = createEventBus({ store: memoryEventStore() });
    expect(
      (
        await reviewed(setup, {
          head: "ai-office/batch-7",
          shared: { base },
          events: bus,
        })
      ).outcome,
    ).toBe("finished");

    expect(promptOf(setup, grace.id)).toContain(
      "`add`: 1 match\n- src/footer.ts:1: export const footer = () => add('tea');\n</dependent-code>",
    );
    // `footer` is the earlier issue's: it is not searched for.
    const [stored] = await bus.eventsAfter(0, {
      types: ["review.dependent_code"],
    });
    expect(stored?.event).toMatchObject({ names: ["add"], namesTotal: 1 });
  });

  it("goes on with the review when the event cannot be recorded", async () => {
    setup = await scenario({
      startingFiles: { "src/basket.ts": basket, "src/checkout.ts": checkout },
    });
    const { model, grace, quinta } = setup;
    const base = await gitIn(setup.remote, "rev-parse", "main");
    await push(setup, "ai-office/batch-8", {
      "src/basket.ts": "export const add = (sku: string) => [sku, sku];\n",
    });
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    const bus = createEventBus({ store: memoryEventStore() });
    const { outcome, errors } = await reviewed(setup, {
      head: "ai-office/batch-8",
      shared: { base },
      events: {
        ...bus,
        publish: (event) =>
          event.type === "review.dependent_code"
            ? Promise.reject(new Error("The events table is full."))
            : bus.publish(event),
      },
    });
    expect(outcome).toBe("finished");
    expect(errors).toEqual([new Error("The events table is full.")]);
    expect(promptOf(setup, quinta.id)).toContain("- src/checkout.ts:4");
  });
});
