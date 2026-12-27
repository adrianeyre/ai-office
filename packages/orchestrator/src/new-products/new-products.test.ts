import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GitHubApp } from "@ai-office/github";
import { newGrillingSpec, type NewProductRequest } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { screenSetup, webShop } from "../manager-screen/testing.ts";
import type { ManagerChat } from "../manager/chat.ts";
import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  createNewProducts,
  productReadme,
  scaffoldBranch,
} from "./new-products.ts";

// New Products (their PRD, FR-534 to FR-545; ADR 0036), over the fake
// GitHub and a local Git remote: each step from an idea to a Floor that can
// take its first issue, repeated, stopped, refused and removed.

const recipeBox = "adrianeyre/recipe-box";
const cleanUps: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0)) {
    await cleanUp();
  }
});

const request = (more: Partial<NewProductRequest> = {}): NewProductRequest => ({
  id: crypto.randomUUID(),
  name: "recipe-box",
  idea: "Keep my recipes, and plan the week's meals.",
  kind: "library",
  ...more,
});

async function setUp() {
  const s = await screenSetup();
  const scratchDir = await mkdtemp(join(tmpdir(), "new-product-"));
  cleanUps.push(() => rm(scratchDir, { recursive: true, force: true }));
  const remote = join(scratchDir, "remote.git");
  await gitIn(scratchDir, "init", "--bare", "-b", "main", remote);
  const calls: string[] = [];
  /** GitHub, with its Git remote kept beside it. */
  const github: GitHubApp = {
    ...s.github,
    repository(fullName) {
      const client = s.github.repository(fullName);
      return {
        ...client,
        async createFirstFile(file) {
          calls.push(`first commit: ${file.path}`);
          await client.createFirstFile(file);
          const seed = join(scratchDir, "seed");
          await gitIn(scratchDir, "clone", "-q", remote, seed);
          await writeFile(join(seed, file.path), file.content);
          await gitIn(seed, "checkout", "-q", "-b", "main");
          await gitIn(seed, "add", ".");
          await gitIn(seed, "commit", "-q", "-m", file.message);
          await gitIn(seed, "push", "-q", "origin", "main");
        },
        async createPullRequest(input) {
          calls.push(`pull request: ${input.head}`);
          const paths = (
            await gitIn(remote, "ls-tree", "-r", "--name-only", input.head)
          ).split("\n");
          s.github.pushCommit(fullName, input.head, {
            files: Object.fromEntries(paths.map((path) => [path, "x"])),
          });
          return client.createPullRequest(input);
        },
      };
    },
  };
  /** Starts a Spec as `/spec <idea>` does. */
  const chat: Pick<ManagerChat, "send"> = {
    async send(floorId, text) {
      calls.push(`${floorId}: ${text}`);
      const at = new Date();
      await s.stores.grilling.create({
        floorId,
        topic: text.slice("/spec ".length),
        skill: "spec",
        status: "active",
        round: 0,
        awaitingConfirmation: false,
        questions: [],
        decisions: [],
        terms: [],
        facts: [],
        outline: [],
        adrs: [],
        processes: [],
        documents: null,
        issues: null,
        sources: [],
        guidelines: [],
        spec: newGrillingSpec("recipe-box"),
        startedAt: at,
        updatedAt: at,
        pausedAt: null,
        endedAt: null,
      });
      return {
        message: await s.stores.managerChat.append({
          floorId,
          kind: "owner",
          text,
          command: null,
          replyTo: null,
          agentId: null,
          model: null,
          createdAt: at,
        }),
        reply: undefined,
      };
    },
  };
  const make = () =>
    createNewProducts({
      store: s.stores.newProducts,
      floors: s.floors,
      floorStore: s.stores.floors,
      agents: s.stores.agents,
      chat,
      grilling: s.stores.grilling,
      events: s.bus,
      github,
      gitIdentity: () =>
        Promise.resolve({ name: "The Owner", email: "owner@example.com" }),
      scratchDir,
      pushUrl: () => remote,
    });
  const products = make();
  return {
    ...s,
    products,
    calls,
    remote,
    /** AI Office started again: nothing remembered but what is kept. */
    restarted: make,
    create: (empty = true) => s.github.installRepository(recipeBox, { empty }),
    /** The Owner confirms the Spec's tasks. */
    async confirmSpec() {
      const session = await s.stores.grilling.active("recipe-box");
      if (session?.spec == null) {
        throw new Error("No Spec is under way.");
      }
      await s.stores.grilling.save({
        ...session,
        status: "ended",
        endedAt: new Date(),
        spec: {
          ...session.spec,
          approved: {
            ...session.spec.approved,
            tasks: [
              {
                title: "List recipes",
                description: "The list.",
                meets: ["R1.1"],
                dependsOn: [],
              },
            ],
          },
        },
      });
    },
    async runCI(conclusion: "success" | "failure", ref = scaffoldBranch) {
      const branch = await s.github.repository(recipeBox).getBranch(ref);
      s.github.startCI(recipeBox, branch?.sha ?? "", {
        name: "Checks",
      });
      s.github.finishCI(recipeBox, branch?.sha ?? "", {
        name: "Checks",
        conclusion,
      });
    },
  };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

const merge = async (s: Setup, pullRequest: number) =>
  s.github.repository(recipeBox).mergePullRequest(pullRequest, {
    method: "squash",
    sha: (await s.github.repository(recipeBox).getPullRequest(pullRequest)).head
      .sha,
  } as never);

describe("from an idea to a Floor", () => {
  it("waits for the repository, then goes a step at a time, and is ready once merged with its checks passed", async () => {
    const s = await setUp();
    const { id } = request();
    const waiting = await s.products.start("web-shop", request({ id }));
    expect(waiting).toMatchObject({
      repository: recipeBox,
      step: "repository",
      problem: null,
      accessUrl: expect.stringContaining("https://github.com/") as string,
    });
    const link = new URL(waiting.createUrl);
    expect(Object.fromEntries(link.searchParams)).toEqual({
      owner: "adrianeyre",
      name: "recipe-box",
      description: "Keep my recipes, and plan the week's meals.",
      visibility: "private",
    });

    s.create();
    const spec = await s.products.check(id);
    expect(spec).toMatchObject({ step: "spec", floorId: "recipe-box" });
    expect(s.calls).toEqual([
      "first commit: README.md",
      "recipe-box: /spec Keep my recipes, and plan the week's meals.",
    ]);
    // The Spec's issues wait for the Scaffold.
    expect(await s.products.holdsIssues("recipe-box")).toContain(
      "not merged yet",
    );
    // No Scaffold before the Spec's tasks are confirmed.
    expect((await s.products.check(id)).step).toBe("spec");

    await s.confirmSpec();
    const proposed = await s.products.check(id);
    expect(proposed).toMatchObject({
      step: "merge",
      pullRequest: { checks: "none" },
    });
    expect(
      (
        await gitIn(s.remote, "ls-tree", "-r", "--name-only", scaffoldBranch)
      ).split("\n"),
    ).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml",
        "README.md",
        "package-lock.json",
        "src/index.test.ts",
      ]),
    );

    await s.runCI("success");
    expect((await s.products.check(id)).pullRequest?.checks).toBe("passed");
    await merge(s, proposed.pullRequest?.number ?? 0);
    expect(await s.products.check(id)).toMatchObject({
      step: "ready",
      problem: null,
    });
    expect(await s.stores.floors.get("recipe-box")).toMatchObject({
      setupCommand: "npm ci",
      testCommand: "npm run lint && npm test",
    });
    expect(await s.products.holdsIssues("recipe-box")).toBeUndefined();
    expect(await s.products.unfinished()).toEqual([]);
    const events = await s.bus.history({
      filter: { types: ["new_product.started", "new_product.step_reached"] },
      limit: 20,
    });
    expect(
      events
        .map(({ event }) => ("step" in event ? event.step : "started"))
        .toReversed(),
    ).toEqual(["started", "spec", "scaffold", "merge", "ready"]);
  });

  it("does nothing twice, however often a step is repeated or AI Office restarts", async () => {
    const s = await setUp();
    const { id } = request();
    s.create();
    await Promise.all([
      s.products.start("web-shop", request({ id })),
      s.products.start("web-shop", request({ id })),
    ]);
    // It stopped after its first commit, before keeping the step.
    const kept = async () => {
      const record = await s.stores.newProducts.get(id);
      if (record === undefined) {
        throw new Error("The new product is gone.");
      }
      return record;
    };
    await s.stores.newProducts.save({
      ...(await kept()),
      step: "repository",
      floorId: null,
      sessionId: null,
    });
    const again = s.restarted();
    expect(await again.check(id)).toMatchObject({
      step: "spec",
      floorId: "recipe-box",
      sessionId: 1,
    });
    await s.confirmSpec();
    await Promise.all([again.check(id), again.check(id)]);
    await s.stores.newProducts.save({
      ...(await kept()),
      step: "scaffold",
      pullRequest: null,
    });
    expect((await s.restarted().check(id)).step).toBe("merge");

    expect(s.calls).toHaveLength(3);
    expect(
      (await s.stores.floors.list({ includeArchived: true })).map(
        (floor) => floor.id,
      ),
    ).toEqual(["web-shop", "recipe-box"]);
  });
});

describe("what stands in the way", () => {
  it("leaves a repository that has code alone, and says why", async () => {
    const s = await setUp();
    s.create(false);
    const product = await s.products.start("web-shop", request());

    expect(product).toMatchObject({
      step: "repository",
      floorId: null,
      problem: expect.stringContaining("already has code") as string,
      fix: { href: "/floor-settings" },
    });
    expect(s.calls).toEqual([]);
  });

  it("refuses the name of a repository that has a Floor", async () => {
    const s = await setUp();
    await expect(
      s.products.start("web-shop", request({ name: "Web-Shop" })),
    ).rejects.toMatchObject({ code: "new_product_name_taken" });
    expect(webShop).toBe("adrianeyre/web-shop");
  });

  it("is not ready while the merged setup's checks fail, and is once they pass on the default branch", async () => {
    const s = await setUp();
    const { id } = request();
    s.create();
    await s.products.start("web-shop", request({ id }));
    await s.confirmSpec();
    const { pullRequest } = await s.products.check(id);
    await s.runCI("failure");
    await merge(s, pullRequest?.number ?? 0);
    await s.runCI("failure", "main");
    expect(await s.products.check(id)).toMatchObject({
      step: "merge",
      problem: expect.stringContaining("its checks failed") as string,
    });
    s.github.pushCommit(recipeBox, "main");
    await s.runCI("success", "main");
    expect((await s.products.check(id)).step).toBe("ready");
  });

  it("proposes it again, when asked, after its pull request was closed", async () => {
    const s = await setUp();
    const { id } = request();
    s.create();
    await s.products.start("web-shop", request({ id }));
    await s.confirmSpec();
    const { pullRequest } = await s.products.check(id);
    await s.github
      .repository(recipeBox)
      .closePullRequest(pullRequest?.number ?? 0);
    expect((await s.products.check(id)).problem).toContain("was closed");
    expect((await s.products.check(id)).step).toBe("merge");
    const again = await s.products.check(id, { retry: true });
    expect(again.pullRequest?.number).toBeGreaterThan(pullRequest?.number ?? 0);
    expect(again.problem).toBeNull();
  });
});

describe("removing one", () => {
  it("closes its pull request, archives its Floor, and leaves GitHub's repository to the Owner", async () => {
    const s = await setUp();
    const { id } = request();
    s.create();
    await s.products.start("web-shop", request({ id }));
    await s.confirmSpec();
    const { pullRequest } = await s.products.check(id);

    expect(await s.products.remove(id)).toEqual({
      repositorySettingsUrl: `https://github.com/${recipeBox}/settings`,
    });
    expect(
      (
        await s.github
          .repository(recipeBox)
          .getPullRequest(pullRequest?.number ?? 0)
      ).state,
    ).toBe("closed");
    expect(
      (await s.stores.floors.get("recipe-box"))?.archivedAt,
    ).not.toBeNull();
    expect(await s.products.unfinished()).toEqual([]);
    await expect(s.products.check(id)).rejects.toMatchObject({
      code: "new_product_not_found",
    });
  });

  it("removes one whose repository was never made", async () => {
    const s = await setUp();
    const { id } = request();
    await s.products.start("web-shop", request({ id }));
    expect(await s.products.remove(id)).toEqual({
      repositorySettingsUrl: null,
    });
    // Its name may be used again.
    await s.products.start("web-shop", request());
    expect(await s.products.unfinished()).toHaveLength(1);
  });
});

describe("the README", () => {
  it("quotes the idea, so nothing in it is a heading", () => {
    expect(productReadme({ name: "x", idea: "# Hi\n\nThere" })).toBe(
      "# x\n\n> # Hi\n>\n> There\n",
    );
  });
});
