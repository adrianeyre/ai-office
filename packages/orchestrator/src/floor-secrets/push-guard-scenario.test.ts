import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  approve,
  branch,
  labelsOf,
  ofType,
  scenario,
  workDone,
  type Scenario,
} from "../work/scenario.ts";

// Steering work in flight PRD, §5 scenario 8, "Tests that need a
// database", end to end with fake GitHub and a fake sandbox. The Owner
// gives the Floor TEST_DATABASE_URL for the work and QA Stages. A coder
// that writes the value into a fixture has its push refused: nothing
// reaches GitHub, the issue is handed to the Owner at `needs-human`, and
// the one action Notice names the secret and the file, never the value;
// `push.refused_secret` records it (FR-193, FR-195). A coder that reads it
// from its environment, as it should, pushes exactly as before.

const exec = promisify(execFile);
const databaseUrl = "postgres://tester:s3cret-pass@db.example.test:5432/app";
const floorSecrets = [
  {
    name: "TEST_DATABASE_URL",
    value: databaseUrl,
    stages: ["work", "qa"] as const,
  },
];
const fixture = "test/fixtures/database.json";

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

/** Whether the Floor's repository on "GitHub" has the issue's branch. */
const pushed = async (current: Scenario): Promise<boolean> =>
  exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd: current.remote,
  }).then(
    () => true,
    () => false,
  );

describe("the push guard (FR-193; scenario 8)", () => {
  it("refuses a coder's push with the value in a fixture, and tells the Owner the secret's name and file, never its value", async () => {
    setup = await scenario({
      floorSecrets,
      // The coder copies the value it was given into a fixture.
      shell: {
        coder: `mkdir -p test/fixtures && printf '{"url": "%s"}\\n' "$TEST_DATABASE_URL" > ${fixture}`,
      },
    });
    await setup.run();

    // Nothing reached GitHub: no branch, no pull request.
    expect(await pushed(setup)).toBe(false);
    const events = await setup.events();
    expect(ofType(events, "branch.pushed")).toEqual([]);
    expect(ofType(events, "pull_request.opened")).toEqual([]);

    // The issue waits for the Owner.
    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-human"]);
    expect(workDone(setup)).toEqual(["needs-work failed"]);

    // One event, and one action Notice, each naming the secret and file.
    expect(ofType(events, "push.refused_secret")).toEqual([
      {
        type: "push.refused_secret",
        version: 1,
        floorId: "web-shop",
        agentId: setup.coder.id,
        issue: 1,
        branch,
        found: [{ name: "TEST_DATABASE_URL", file: fixture }],
      },
    ]);
    const notices = await setup.notices.open();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "action",
      floorId: "web-shop",
      issue: { number: 1 },
    });
    expect(notices[0]?.title).toContain(
      `Floor Secret TEST_DATABASE_URL is in ${fixture}`,
    );

    // The value is in none of it, though nothing here redacts.
    expect(JSON.stringify(events)).not.toContain(databaseUrl);
    expect(JSON.stringify(notices)).not.toContain(databaseUrl);
  }, 120_000);

  it("refuses QA's push of a test holding the value", async () => {
    setup = await scenario({
      floorSecrets,
      qa: [{ result: "pass", addsTest: true }],
      shell: {
        qa: `mkdir -p test && printf 'const url = "%s";\\n' "$TEST_DATABASE_URL" > test/db.test.ts`,
      },
    });
    const { model, grace, quinta } = setup;
    model.answer(grace.id, approve());
    model.answer(quinta.id, approve());
    await setup.run();

    expect(await labelsOf(setup, 1)).toEqual(["ai-office", "needs-human"]);
    const events = await setup.events();
    expect(ofType(events, "push.refused_secret")).toMatchObject([
      {
        agentId: setup.qa?.id,
        found: [{ name: "TEST_DATABASE_URL", file: "test/db.test.ts" }],
      },
    ]);
    // Only the coder's branch, as it was before QA, is on GitHub.
    expect(ofType(events, "branch.pushed")).toHaveLength(1);
    const notices = await setup.notices.open();
    expect(
      notices.filter(({ kind }) => kind === "action").map(({ title }) => title),
    ).toEqual([
      expect.stringContaining(
        "Floor Secret TEST_DATABASE_URL is in test/db.test.ts",
      ),
    ]);
    expect(JSON.stringify([events, notices])).not.toContain(databaseUrl);
  }, 120_000);

  it("pushes a coder's branch that reads the value from its environment exactly as without Floor Secrets", async () => {
    const outcome = async (
      secrets: typeof floorSecrets | undefined,
    ): Promise<unknown> => {
      setup = await scenario({
        ...(secrets === undefined ? {} : { floorSecrets: secrets }),
        coderFiles: {
          "test/setup.ts":
            "export const url = process.env.TEST_DATABASE_URL;\n",
        },
      });
      const { model, grace, quinta } = setup;
      model.answer(grace.id, approve());
      model.answer(quinta.id, approve());
      await setup.run();
      const events = await setup.events();
      const result = {
        labels: await labelsOf(setup, 1),
        work: workDone(setup),
        pushed: ofType(events, "branch.pushed").map(({ commits, rebase }) => ({
          commits,
          rebase: rebase?.outcome,
        })),
        refused: ofType(events, "push.refused_secret"),
        notices: (await setup.notices.open()).map(({ title }) => title),
      };
      await setup.close();
      setup = undefined;
      return result;
    };
    const without = await outcome(undefined);
    expect(await outcome(floorSecrets)).toEqual(without);
    expect(without).toMatchObject({
      labels: ["ai-office", "ready-to-merge"],
      refused: [],
    });
  }, 240_000);
});
