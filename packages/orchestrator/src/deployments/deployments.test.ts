import { readFileSync } from "node:fs";

import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, databaseEventStore } from "@ai-office/events";
import { GitHubError } from "@ai-office/github";
import { afterEach, describe, expect, it } from "vitest";

import { databaseStores } from "../stores.ts";
import { deployingFloor, type DeployingFloor } from "./deploying-floor.ts";
import { DeploymentError, isMigration } from "./deployments.ts";
import { workflowProblems } from "./workflows.ts";

let floor: DeployingFloor;
const open: DeployingFloor[] = [];
const set = async (options?: Parameters<typeof deployingFloor>[0]) => {
  floor = await deployingFloor(options);
  open.push(floor);
  return floor;
};
afterEach(async () => {
  await Promise.all(open.splice(0).map((each) => each.close()));
});

const minute = 60_000;
const titles = async () => (await floor.board()).map(({ title }) => title);
const environment = async (kind: "staging" | "production") =>
  (await floor.deployments.overview("web-shop")).environments.find(
    (each) => each.kind === kind,
  );

describe("staging (FR-438, FR-441)", () => {
  it("deploys the default branch's head once it is green, with its commit as an input", async () => {
    await set();
    expect(floor.runs()).toEqual([]);
    const { sha, number } = await floor.land("Add a basket", { ci: false });
    // Its checks have not finished.
    expect(floor.runs()).toEqual([]);

    floor.ci("success");
    await floor.lookAt();

    const [run, ...more] = floor.runs();
    expect(more).toEqual([]);
    const [record] = await floor.stores.deployments.recent("web-shop", 1);
    expect(run?.inputs).toEqual({
      commit: sha,
      environment: "staging",
      deployment_id: record?.id,
    });
    expect(record).toMatchObject({ commitSha: sha, state: "starting" });
    expect(record?.pullRequests).toMatchObject([{ number }]);

    await floor.finish();
    expect(await environment("staging")).toMatchObject({
      live: { commitSha: sha, state: "succeeded" },
      active: null,
      notLive: 0,
    });
    expect(
      (await floor.events("deployment.ended")).map(({ state }) => state),
    ).toEqual(["succeeded"]);
    expect(await floor.events("deployment.started")).toHaveLength(1);
  });

  it("deploys on the merge when there is no CI to see, or Merge Watch is off", async () => {
    await set();
    await floor.stores.floors.update("web-shop", { mergeWatch: false });
    await floor.land("Add a basket", { ci: false });
    expect(floor.runs()).toHaveLength(1);
  });

  it("does not deploy a broken default branch", async () => {
    await set();
    await floor.land("Break it", { ci: false });
    floor.ci("failure");
    await floor.look();
    floor.ci("failure");
    await floor.lookAt();
    expect(await floor.broken()).toBeDefined();
    expect(floor.runs()).toEqual([]);

    // Fixed: what is deployed is the fix, with the one that broke it.
    await floor.land("Fix it");
    expect(floor.runs()).toHaveLength(1);
    expect(
      (await floor.stores.deployments.recent("web-shop", 1))[0]?.pullRequests,
    ).toHaveLength(2);
  });

  it("is not stopped by its own runs, which GitHub lists as checks on the newest commit", async () => {
    await set();
    await floor.land("One");
    await floor.finish();
    const { sha } = await floor.land("Two");
    await floor.finish();
    await floor.deployments.deploy("web-shop", sha);
    await floor.finish("failure");
    await floor.look();
    await floor.look();

    // Only the Owner starts production again, and the branch is not broken.
    expect(await floor.events("merge_watch.check_rerun")).toEqual([]);
    expect(await floor.broken()).toBeUndefined();
    expect(floor.runs()).toHaveLength(3);

    const fix = await floor.land("Fix it");
    expect(floor.runs()[3]?.inputs).toMatchObject({
      commit: fix.sha,
      environment: "staging",
    });
  });

  it("keeps only the newest waiting while one runs", async () => {
    await set();
    await floor.land("One");
    await floor.land("Two");
    const { sha } = await floor.land("Three");
    expect(floor.runs()).toHaveLength(1);
    expect((await environment("staging"))?.waiting).toMatchObject({
      commitSha: sha,
    });

    await floor.finish();
    expect(floor.runs()).toHaveLength(2);
    expect(floor.runs()[1]?.inputs["commit"]).toBe(sha);
    expect((await environment("staging"))?.active?.pullRequests).toHaveLength(
      2,
    );
  });

  it("follows no push that merged nothing", async () => {
    await set();
    await floor.push({ "notes.md": "By hand.\n" });
    floor.ci("success");
    await floor.lookAt();
    expect(floor.runs()).toEqual([]);
  });

  it("passes over a head that starts no check once it has had time to", async () => {
    await set();
    const { sha } = await floor.land("One", { ci: false });
    floor.ci("success");
    await floor.push({ "CHANGELOG.md": "1\n" }, { message: "[skip ci]" });
    await floor.lookAt();
    expect(floor.runs()).toEqual([]);
    floor.pass(11 * minute);
    await floor.lookAt();
    expect(floor.runs()[0]?.inputs["commit"]).toBe(sha);
  });

  it("starts nothing, and says why, without the permission", async () => {
    await set({ actions: false });
    await floor.land("One");
    expect(floor.runs()).toEqual([]);
    expect(await floor.board()).toEqual([]);
    expect((await floor.deployments.overview("web-shop")).notReady).toContain(
      "Actions: Read and write",
    );
  });

  it("does nothing on a Floor that chose no workflow", async () => {
    await set({ settings: null });
    await floor.land("One");
    expect(floor.runs()).toEqual([]);
    expect(await floor.deployments.overview("web-shop")).toMatchObject({
      configured: false,
      environments: [],
    });
    await expect(
      floor.deployments.deploy("web-shop", "a".repeat(40)),
    ).rejects.toThrow("choose one in Floor Settings");
  });
});

describe("following a run (FR-442)", () => {
  it("shows one that GitHub's protection rules hold as that", async () => {
    await set();
    await floor.land("One");
    const run = floor.runs()[0];
    floor.fake.moveWorkflowRun("adrianeyre/web-shop", run?.id ?? 0, {
      status: "waiting",
    });
    await floor.lookAt();
    expect((await environment("staging"))?.active).toMatchObject({
      state: "waiting_for_github",
      runUrl: run?.htmlUrl,
    });
    floor.fake.moveWorkflowRun("adrianeyre/web-shop", run?.id ?? 0, {
      status: "in_progress",
    });
    await floor.lookAt();
    expect((await environment("staging"))?.active?.state).toBe("running");
  });

  it.each([
    ["failure", "failed"],
    ["timed_out", "failed"],
    ["cancelled", "cancelled"],
  ])("ends with GitHub's “%s” as %s", async (conclusion, state) => {
    await set();
    await floor.land("One");
    await floor.finish(conclusion);
    expect((await environment("staging"))?.latest?.state).toBe(state);
    expect((await environment("staging"))?.live).toBeNull();
  });

  it("is unknown, never succeeded, when it has no end in 60 minutes", async () => {
    await set();
    await floor.land("One");
    await floor.lookAt();
    floor.pass(59 * minute);
    await floor.lookAt();
    expect((await environment("staging"))?.active?.state).toBe("running");
    floor.pass(2 * minute);
    await floor.lookAt();
    expect(await environment("staging")).toMatchObject({
      active: null,
      live: null,
      latest: { state: "unknown" },
    });
    // It ends well later: that is not taken for a success.
    await floor.finish("success");
    expect((await environment("staging"))?.live).toBeNull();
  });

  it("is unknown when no run has its id in the title", async () => {
    await set();
    await floor.push({
      ".github/workflows/deploy.yml":
        "on:\n  workflow_dispatch:\n    inputs:\n      commit:\n      environment:\n      deployment_id:\n",
    });
    await floor.land("One");
    await floor.finish("success");
    expect((await environment("staging"))?.active?.state).toBe("starting");
    floor.pass(61 * minute);
    await floor.lookAt();
    expect((await environment("staging"))?.latest).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("with its id in the title") as string,
    });
    // GitHub took it, so it was asked for once.
    expect(floor.runs()).toHaveLength(1);
  });

  it("fails with GitHub's reason when GitHub refuses it", async () => {
    await set();
    await floor.deploysTo({ workflow: "gone.yml" });
    await floor.land("One");
    expect((await environment("staging"))?.latest).toMatchObject({
      state: "failed",
      reason: "GitHub has no such workflow on the default branch.",
    });
    expect(await titles()).toEqual([
      expect.stringMatching(/Deployment of \w{7} to staging failed/),
    ]);
  });
});

describe("a restart (FR-441, AC6)", () => {
  it("before GitHub is asked starts it once", async () => {
    await set();
    await floor.land("One");
    const [record] = await floor.stores.deployments.recent("web-shop", 1);
    await floor.finish();
    // As it is left when AI Office stops just before asking.
    const id = "11111111-1111-4111-8111-111111111111";
    if (record === undefined) {
      throw new Error("Nothing was deployed.");
    }
    await floor.stores.deployments.add({
      ...record,
      id,
      state: "starting",
      requestedAt: null,
      acceptedAt: null,
      endedAt: null,
      runId: null,
      startedAt: floor.now(),
    });
    await floor.restart();
    await floor.lookAt();
    await floor.lookAt();
    expect(floor.runs()).toHaveLength(2);
    expect(floor.runs()[1]?.inputs["deployment_id"]).toBe(id);
  });

  it("after GitHub was asked, with no answer kept, finds the run and starts no second", async () => {
    await set();
    await floor.land("One");
    const [record] = await floor.stores.deployments.recent("web-shop", 1);
    await floor.stores.deployments.update(record?.id ?? "", {
      acceptedAt: null,
      runId: null,
      state: "starting",
    });
    await floor.restart();
    floor.pass(6 * minute);
    await floor.lookAt();
    expect(floor.runs()).toHaveLength(1);
    expect((await environment("staging"))?.active?.state).toBe("running");
  });

  it("when GitHub was away as it was asked, asks again with the same id", async () => {
    await set();
    let away = true;
    const real = floor.github.repository.bind(floor.github);
    floor.github.repository = (name) => {
      const client = real(name);
      return {
        ...client,
        runWorkflow: (file, options) =>
          away
            ? Promise.reject(new GitHubError(502, "Bad gateway"))
            : client.runWorkflow(file, options),
      };
    };
    await floor.land("One");
    expect(floor.runs()).toEqual([]);
    away = false;
    await floor.lookAt();
    expect(floor.runs()).toEqual([]);
    floor.pass(6 * minute);
    await floor.lookAt();
    expect(floor.runs()).toHaveLength(1);
    await floor.finish();
    expect((await environment("staging"))?.live).not.toBeNull();
  });

  it("while one runs and another waits loses neither", async () => {
    await set();
    await floor.land("One");
    await floor.land("Two");
    await floor.restart();
    await floor.finish();
    expect(floor.runs()).toHaveLength(2);
    await floor.restart();
    await floor.finish();
    expect(await floor.events("deployment.ended")).toHaveLength(2);
    expect((await environment("staging"))?.notLive).toBe(0);
  });

  it("before the Owner was told tells them after it", async () => {
    await set();
    await floor.land("One");
    const [record] = await floor.stores.deployments.recent("web-shop", 1);
    await floor.stores.deployments.update(record?.id ?? "", {
      state: "failed",
      endedAt: floor.now(),
    });
    await floor.restart();
    await floor.lookAt();
    await floor.lookAt();
    expect(await titles()).toHaveLength(1);
  });
});

describe("production (FR-439, FR-440)", () => {
  it("offers a commit staging succeeded on, lists its pull requests, and deploys exactly it", async () => {
    await set();
    const one = await floor.land("One");
    expect((await floor.deployments.overview("web-shop")).ready).toBeNull();
    await expect(floor.deployments.deploy("web-shop", one.sha)).rejects.toThrow(
      "has not been deployed to staging successfully",
    );
    await floor.finish();
    const { ready } = await floor.deployments.overview("web-shop");
    expect(ready).toMatchObject({
      commitSha: one.sha,
      pullRequests: [{ number: one.number, title: "One" }],
    });
    expect(await titles()).toEqual([
      expect.stringMatching(/ready for production: 1 pull request, at/),
    ]);
    // Nothing deploys to production by itself.
    await floor.lookAt();
    expect(floor.runs()).toHaveLength(1);

    // More merges, and reaches staging, before the Owner chooses.
    await floor.land("Two");
    await floor.finish();
    await floor.deployments.deploy("web-shop", one.sha);
    expect(floor.runs().at(-1)?.inputs).toMatchObject({
      commit: one.sha,
      environment: "production",
    });
    await floor.finish();
    expect(await environment("production")).toMatchObject({
      live: { commitSha: one.sha },
      notLive: 1,
    });
    expect(await floor.events("deployment.approved")).toMatchObject([
      { environment: "production", sha: one.sha, rollback: false },
    ]);
    expect(await titles()).toContainEqual(
      expect.stringMatching(/is live in production at/),
    );
    // Since the last successful one, and no more.
    expect(
      (await floor.deployments.overview("web-shop")).ready?.pullRequests,
    ).toMatchObject([{ title: "Two" }]);
  });

  it("starts one when it is chosen twice at once", async () => {
    await set();
    const { sha } = await floor.land("One");
    await floor.finish();
    const [a, b] = await Promise.all([
      floor.deployments.deploy("web-shop", sha),
      floor.deployments.deploy("web-shop", sha),
    ]);
    expect(a.id).toBe(b.id);
    expect(floor.runs()).toHaveLength(2);
    expect(await floor.events("deployment.approved")).toHaveLength(1);
  });

  it("is deployed from its Notice, at the commit it named", async () => {
    await set();
    const { sha } = await floor.land("One");
    await floor.finish();
    const [notice] = await floor.board();
    expect(notice?.actions).toEqual([
      { id: "deployment_deploy", label: "Deploy", sha },
    ]);
    await floor.notices.act(notice?.id ?? "", "deployment_deploy");
    expect(floor.runs().at(-1)?.inputs["environment"]).toBe("production");
  });

  it("without staging needs the commit's own checks to have passed", async () => {
    await set({ staging: null });
    const { sha } = await floor.land("One", { ci: false });
    expect(floor.runs()).toEqual([]);
    await expect(floor.deployments.deploy("web-shop", sha)).rejects.toThrow(
      "whose checks have passed",
    );
    floor.ci("success");
    await floor.lookAt();
    expect(
      (await floor.deployments.overview("web-shop")).ready?.commitSha,
    ).toBe(sha);
    await floor.deployments.deploy("web-shop", sha);
    await floor.finish();
    expect((await environment("production"))?.live?.commitSha).toBe(sha);
  });

  it("never deploys a commit that is not on the default branch", async () => {
    await set({ staging: null });
    const number = await floor.open("Topic", { "src/x.ts": "1\n" });
    const headSha = (
      await floor.github
        .repository("adrianeyre/web-shop")
        .getPullRequest(number)
    ).head.sha;
    floor.ci("success", { sha: headSha });
    await expect(
      floor.deployments.deploy("web-shop", headSha),
    ).rejects.toBeInstanceOf(DeploymentError);
    expect(floor.runs()).toEqual([]);
  });
});

/** Two in production: the second, with a migration, fails there. */
const failedInProduction = async (options?: Parameters<typeof set>[0]) => {
  await set(options);
  const one = await floor.land("One");
  await floor.finish();
  await floor.deployments.deploy("web-shop", one.sha);
  await floor.finish();
  const two = await floor.land("Two", {
    files: { "db/migrations/2.sql": "ALTER TABLE x;\n" },
    issue: 7,
  });
  await floor.finish();
  await floor.deployments.deploy("web-shop", two.sha);
  await floor.finish("failure");
  return { one, two };
};

describe("when one fails (FR-444 to FR-446)", () => {
  it("raises one Notice that links the run, for staging without a rollback", async () => {
    await set();
    const { number } = await floor.land("One");
    await floor.finish("failure");
    await floor.lookAt();
    const board = await floor.board();
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({
      kind: "action",
      ciRunUrl: floor.runs()[0]?.htmlUrl,
      actions: [],
      details: expect.stringContaining(`#${String(number)} One`) as string,
    });
    expect((await floor.deployments.overview("web-shop")).ready).toBeNull();
  });

  it("offers no rollback when nothing succeeded in production before", async () => {
    await set();
    const { sha } = await floor.land("One");
    await floor.finish();
    await floor.deployments.deploy("web-shop", sha);
    await floor.finish("failure");
    const failed = (await floor.board()).find(({ title }) =>
      title.includes("to production failed"),
    );
    expect(failed?.actions).toEqual([]);
    expect(failed?.details).toContain("nothing to roll back to");
    expect((await floor.deployments.overview("web-shop")).rollback).toBeNull();
  });

  it("offers the last that worked, what it takes out, and warns of a migration", async () => {
    const { one, two } = await failedInProduction();
    const [notice, ...more] = (await floor.board()).filter(
      ({ kind }) => kind === "action",
    );
    expect(more).toEqual([]);
    expect(notice?.actions).toEqual([
      {
        id: "deployment_roll_back",
        label: `Roll back to ${one.sha.slice(0, 7)}`,
        sha: one.sha,
      },
    ]);
    expect(notice?.details).toContain("Database changes are not undone");
    expect(notice?.details).toContain(
      `#${String(two.number)} changed a database migration`,
    );
    expect(
      (await floor.deployments.overview("web-shop")).rollback,
    ).toMatchObject({
      commitSha: one.sha,
      pullRequests: [{ number: two.number, migration: true }],
    });
    // Nothing rolls back by itself.
    floor.pass(24 * 60 * minute);
    await floor.lookAt();
    expect(floor.runs()).toHaveLength(4);
  });

  it("rolls back as an ordinary Deployment, then holds production until the Owner has seen it", async () => {
    const { one, two } = await failedInProduction();
    const [notice] = (await floor.board()).filter(
      ({ kind }) => kind === "action",
    );
    await floor.notices.act(notice?.id ?? "", "deployment_roll_back");
    expect(floor.runs().at(-1)?.inputs).toMatchObject({
      commit: one.sha,
      environment: "production",
    });
    await floor.finish();
    expect((await floor.events("deployment.ended")).at(-1)).toMatchObject({
      rollback: true,
      state: "succeeded",
    });
    expect(await floor.deployments.merged("web-shop")).toEqual({
      issues: [
        {
          issue: 7,
          pullRequests: [two.number],
          environments: [
            { kind: "staging", name: "staging", live: true },
            { kind: "production", name: "production", live: false },
          ],
        },
      ],
    });

    // Staging carries on; production is not offered.
    const three = await floor.land("Three");
    await floor.finish();
    let overview = await floor.deployments.overview("web-shop");
    expect(overview).toMatchObject({
      ready: null,
      rolledBack: { commitSha: one.sha, rollback: true },
    });
    expect(overview.rolledBack?.reason).toContain(
      `The Deployment of ${two.sha.slice(0, 7)} failed.`,
    );
    await expect(
      floor.deployments.deploy("web-shop", three.sha),
    ).rejects.toThrow("Say that you have seen it");

    const seen = (await floor.board()).find(({ title }) =>
      title.includes("was rolled back"),
    );
    expect(seen?.details).toContain("Why: The Deployment of");
    await floor.notices.act(seen?.id ?? "", "deployment_rollback_seen");
    await floor.lookAt();
    overview = await floor.deployments.overview("web-shop");
    expect(overview.rolledBack).toBeNull();
    expect(overview.ready).toMatchObject({
      commitSha: three.sha,
      pullRequests: [{ title: "Two" }, { title: "Three" }],
    });
  });

  postgresTest(
    "keeps all of it in the database: staging, production, a failure and a rollback",
    async ({ database }) => {
      const { one } = await failedInProduction({
        stores: databaseStores(database.db),
        bus: createEventBus({ store: databaseEventStore(database.db) }),
      });
      await floor.land("Three");
      await floor.land("Four");
      expect(await environment("staging")).toMatchObject({
        active: { pullRequests: [{ title: "Three" }] },
        waiting: { pullRequests: [{ title: "Three" }, { title: "Four" }] },
      });
      const { rollback } = await floor.deployments.overview("web-shop");
      const [a, b] = await Promise.all([
        floor.deployments.rollBack(
          "web-shop",
          rollback?.deploymentId ?? "",
          one.sha,
        ),
        floor.deployments.rollBack(
          "web-shop",
          rollback?.deploymentId ?? "",
          one.sha,
        ),
      ]);
      expect(a.id).toBe(b.id);
      await floor.restart();
      await floor.finish();
      expect(await environment("production")).toMatchObject({
        live: { id: a.id, rollback: true, commitSha: one.sha },
        notLive: 3,
      });
      await floor.deployments.seen("web-shop", a.id);
      await floor.deploysTo(null);
      await floor.lookAt();
      expect(await floor.stores.deployments.watch("web-shop")).toBeUndefined();
      expect(
        await floor.stores.deployments.inState(
          "web-shop",
          "staging",
          "waiting",
        ),
      ).toEqual([]);
      // One under way is still followed to its end.
      expect(await floor.stores.deployments.floorsUnderWay()).toEqual([
        "web-shop",
      ]);
    },
  );

  it("starts one rollback when it is chosen twice, and refuses another commit", async () => {
    const { one, two } = await failedInProduction();
    const id =
      (await floor.deployments.overview("web-shop")).rollback?.deploymentId ??
      "";
    await expect(
      floor.deployments.rollBack("web-shop", id, two.sha),
    ).rejects.toThrow("not the last commit");
    const [a, b] = await Promise.all([
      floor.deployments.rollBack("web-shop", id, one.sha),
      floor.deployments.rollBack("web-shop", id, one.sha),
    ]);
    expect(a.id).toBe(b.id);
    expect(floor.runs()).toHaveLength(5);
  });

  it("offers it again when the rollback fails too", async () => {
    const { one } = await failedInProduction();
    const rollback = (await floor.deployments.overview("web-shop")).rollback;
    await floor.deployments.rollBack(
      "web-shop",
      rollback?.deploymentId ?? "",
      one.sha,
    );
    await floor.finish("failure");
    const again = await floor.deployments.overview("web-shop");
    expect(again.rollback).toMatchObject({ commitSha: one.sha });
    expect(again.rollback?.deploymentId).not.toBe(rollback?.deploymentId);
  });
});

describe("the workflow check (FR-436)", () => {
  it("finds nothing missing in the guide's example, which checks out the commit it is given", () => {
    const example = readFileSync(
      new URL("../../../../docs/guide/examples/deploy.yml", import.meta.url),
      "utf8",
    );
    expect(workflowProblems(example, ["staging", "production"])).toEqual([]);
    expect(example).toContain("ref: ${{ inputs.commit }}");
    // An input is never pasted into a script.
    for (const [, script = ""] of example.matchAll(/^ *run: (.*)$/gm)) {
      expect(script).not.toContain("${{");
    }
  });

  it("lists the workflows that can be started by hand and names what each lacks", async () => {
    await set();
    await floor.push({
      ".github/workflows/ci.yml": "name: CI\non: [push]\n",
      ".github/workflows/bare.yml":
        "name: Bare\non:\n  workflow_dispatch:\n    inputs:\n      commit:\n      region:\n        required: true\n",
      ".github/workflows/choice.yml":
        'name: Choice\nrun-name: ${{ inputs.deployment_id }}\non:\n  workflow_dispatch:\n    inputs:\n      commit:\n      deployment_id:\n      environment:\n        type: choice\n        options: ["staging", "live"]\n',
      ".github/workflows/broken.yml": "on: [\n",
    });
    const { permitted, workflows } =
      await floor.deployments.workflows("web-shop");
    expect(permitted).toBe(true);
    expect(workflows.map(({ file }) => file)).toEqual([
      "bare.yml",
      "choice.yml",
      "deploy.yml",
    ]);
    expect(workflows[0]?.problems).toEqual([
      expect.stringContaining("no input “environment”"),
      expect.stringContaining("no input “deployment_id”"),
      expect.stringContaining("run-name"),
      expect.stringContaining("needs the input “region”"),
    ]);
    expect(workflows[1]?.problems).toEqual([
      "Its input “environment” does not offer “production”.",
    ]);
    expect(workflows[2]?.problems).toEqual([]);
  });

  it("says when the App lacks Actions: write", async () => {
    await set({ actions: false });
    expect(await floor.deployments.workflows("web-shop")).toMatchObject({
      permitted: false,
    });
  });
});

it.each([
  ["packages/db/migrations/0001_x.sql", true],
  ["db/migrate/20260101_x.rb", true],
  ["app/alembic/versions/x.py", true],
  ["prisma/schema.prisma", true],
  ["src/immigration/form.ts", false],
  ["docs/migrations.md", false],
])("tells whether %s is a migration", (path, is) => {
  expect(isMigration(path)).toBe(is);
});
