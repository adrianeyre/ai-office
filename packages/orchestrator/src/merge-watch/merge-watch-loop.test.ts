import { join } from "node:path";

import { mergeActions, mergeWatchActions } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  approve,
  ofType,
  repository,
  scenario,
  type Scenario,
  type ScenarioOptions,
} from "../work/scenario.ts";

// Merge Watch end to end (its PRD, §5): the coder works an issue, the
// Floor's reviewers and QA pass it, and the Merge Policy merges it. Then CI
// on the default branch says what that did.

let setup: Scenario | undefined;
afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const start = async (options: ScenarioOptions = {}): Promise<Scenario> => {
  const current = await scenario({
    mergePolicy: "auto_merge",
    ci: [{ name: "test", conclusion: "success" }],
    ...options,
  });
  setup = current;
  current.fake.grantPermissions(repository, { actions: "write" });
  // The branch is green, and watched, before anything merges.
  await current.github.repository(repository).getBranch("main");
  current.fake.finishCI(repository, "main", { name: "test" });
  await current.mergeWatch.look("web-shop");
  for (const { id } of [current.grace, current.quinta]) {
    current.model.answer(id, approve(), approve(), approve(), approve());
  }
  return current;
};

const fails = async (current: Scenario) => {
  for (let run = 0; run < 2; run += 1) {
    current.fake.finishCI(repository, "main", {
      name: "test",
      conclusion: "failure",
      output: { summary: "Expected 3, got 4" },
    });
    await current.mergeWatch.look("web-shop");
  }
};

const passes = async (current: Scenario) => {
  current.fake.finishCI(repository, "main", { name: "test" });
  await current.mergeWatch.look("web-shop");
};

const action = async (current: Scenario) =>
  (await current.notices.open()).filter(({ kind }) => kind === "action");

const pull = (current: Scenario, number: number) =>
  current.fake.repository(repository).getPullRequest(number);

/** The Owner files another issue, which the coder works like the first. */
const another = async (
  current: Scenario,
  options: { readonly labels?: readonly string[] } = {},
) => {
  const issue = current.fake.createIssue(repository, {
    title: "Add a banner",
    body: "Shoppers need a banner.",
    labels: ["ai-office"],
  });
  for (const label of options.labels ?? []) {
    current.fake.setLabel(repository, issue.number, label);
  }
  // CI passes on its branch too.
  current.onStep(async ({ stage }) => {
    if (stage === "ready-to-merge") {
      const head = `ai-office/${String(issue.number)}-add-a-banner`;
      await current.github.repository(repository).getBranch(head);
      current.fake.finishCI(repository, head, { name: "test" });
    }
  });
  await current.intake.poll();
  await current.queue.idle();
  return issue.number;
};

describe("Merge Watch, end to end", () => {
  it("scenario 1: one Suspect, whose revert the Owner merges; what was held then merges (FR-207, FR-211)", async () => {
    // Each piece of work adds a file of its own.
    const current = await start({
      written: ["export const basket = [];\n"],
      shell: { coder: "echo new > src/$(git rev-parse HEAD).txt" },
    });
    await current.run();
    expect((await pull(current, 2)).merged).toBe(true);
    await fails(current);

    const [notice, ...others] = await action(current);
    expect(others).toEqual([]);
    expect(notice?.title).toBe(
      "web-shop's default branch is broken: test fails since PR #2",
    );
    const [opened] = ofType(
      await current.events(),
      "merge_watch.revert_opened",
    );
    const revert = opened?.pullRequest ?? 0;
    expect(opened?.reverts).toBe(2);

    // Coding, review and QA carry on; only its merge waits.
    const issue = await another(current, { labels: ["ai-office:auto-merge"] });
    const [held] = ofType(await current.events(), "merge_watch.merge_held");
    expect(held).toMatchObject({ issue, checks: ["test"] });
    expect((await pull(current, held?.pullRequest ?? 0)).state).toBe("open");
    // Nor does the revert merge by itself, on a Floor that merges.
    expect((await pull(current, revert)).state).toBe("open");

    await current.notices.act(notice?.id ?? "", mergeWatchActions.mergeRevert);
    expect((await pull(current, revert)).merged).toBe(true);
    await passes(current);
    await current.queue.idle();
    expect((await pull(current, held?.pullRequest ?? 0)).merged).toBe(true);
    // Counted against issue #1's work, once (FR-214).
    expect(await current.stores.mergeWatch.blamedFor("web-shop", 1)).toBe(1);
  });

  it("scenario 3: the coder fixes it, through every Stage, and its pull request waits for the Owner (FR-213)", async () => {
    const current = await start();
    await current.run();
    await fails(current);
    const [notice] = await action(current);
    await current.notices.act(notice?.id ?? "", mergeWatchActions.fix);
    await current.queue.idle();

    const [chosen] = ofType(await current.events(), "merge_watch.chosen");
    const issue = chosen?.issue ?? 0;
    // Whatever its labels say.
    current.fake.setLabel(repository, issue, "ai-office:auto-merge");
    expect(
      current
        .work()
        .filter((work) => work.issue === issue)
        .map(({ stage, status }) => `${stage} ${status}`),
    ).toEqual([
      "needs-work finished",
      "needs-review finished",
      "needs-qa finished",
      "ready-to-merge finished",
    ]);
    expect(current.prompts.at(-1)).toContain("> Expected 3, got 4");
    const [asked] = await action(current);
    expect(asked?.title).toContain(
      "not merged automatically, as it fixes the broken default branch",
    );
    await current.notices.act(asked?.id ?? "", mergeActions.approveAndMerge);
    await passes(current);
    const [opened] = ofType(
      await current.events(),
      "merge_watch.revert_opened",
    );
    expect(await pull(current, opened?.pullRequest ?? 0)).toMatchObject({
      state: "closed",
      merged: false,
    });
    expect(ofType(await current.events(), "merge_watch.green")).toHaveLength(1);
  });

  it("scenario 5: the Owner's own push breaks it: told, and paused, with no revert; approving a merge still works (FR-208)", async () => {
    const current = await start({ mergePolicy: "send_to_me" });
    await current.run();
    const [asked] = await action(current);
    const own = join(current.root, "own");
    await gitIn(current.root, "clone", "--quiet", current.remote, own);
    await gitIn(own, "commit", "--quiet", "--allow-empty", "-m", "feat: mine");
    await gitIn(own, "push", "--quiet", "origin", "HEAD:main");
    await current.github.repository(repository).getBranch("main");
    await fails(current);
    expect((await action(current)).map(({ title }) => title)).toContainEqual(
      expect.stringContaining("is broken: test fails since the push"),
    );
    expect(ofType(await current.events(), "merge_watch.revert_opened")).toEqual(
      [],
    );
    await current.notices.act(asked?.id ?? "", mergeActions.approveAndMerge);
    expect((await pull(current, 2)).merged).toBe(true);
  });
});
